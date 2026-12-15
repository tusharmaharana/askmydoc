import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { truncateUserData } from '../test-support';
import {
  createPasswordUser,
  createSession,
  deleteExpiredSessions,
  deleteSession,
  ensureUser,
  getPasswordUserByEmail,
  getSessionUser,
  getUser,
  rotateSession,
  upsertGithubUser,
} from './auth';

async function usersWithId(id: string) {
  return ownerDb().execute<{ github_id: number | null; login: string; created_at: Date }>(
    sql`select github_id::int as github_id, login, created_at from users where id = ${id}`,
  );
}

afterAll(closeConnections);

describe('ensureUser', () => {
  beforeEach(truncateUserData);

  it('creates a fake-auth user row once; a second call is a no-op', async () => {
    const id = randomUUID();
    await ensureUser(id);
    const [first] = await usersWithId(id);
    expect(first).toMatchObject({ github_id: null, login: `fake-${id}` });

    await ensureUser(id);
    expect(await usersWithId(id)).toEqual([first]);
  });

  it('leaves an existing user untouched', async () => {
    const id = randomUUID();
    await ownerDb().execute(
      sql`insert into users (id, github_id, login) values (${id}, 42, 'octocat')`,
    );
    await ensureUser(id);
    expect(await usersWithId(id)).toEqual([
      expect.objectContaining({ github_id: 42, login: 'octocat' }),
    ]);
  });
});

function uniqueGithubId(): number {
  return randomInt(1, 2 ** 47);
}

function profile(githubId: number, login = `octo-${githubId}`) {
  return { githubId, login, name: 'Mona Lisa', avatarUrl: 'https://example.com/a.png' };
}

const inOneHour = () => new Date(Date.now() + 60 * 60 * 1000);

// Each test uses fresh random ids, so rows from other test files can't collide with these.
describe('upsertGithubUser', () => {
  it('creates a user for a new GitHub id', async () => {
    const githubId = uniqueGithubId();
    const user = await upsertGithubUser(profile(githubId));
    expect(user).toEqual({ id: expect.any(String), ...profile(githubId) });
  });

  it('updates the profile of an existing GitHub id and keeps its user id', async () => {
    const githubId = uniqueGithubId();
    const first = await upsertGithubUser(profile(githubId, 'old-login'));
    const updated = await upsertGithubUser({
      githubId,
      login: 'new-login',
      name: null,
      avatarUrl: null,
    });

    expect(updated).toEqual({
      id: first.id,
      githubId,
      login: 'new-login',
      name: null,
      avatarUrl: null,
    });
    const rows = await ownerDb().execute(
      sql`select login from users where github_id = ${githubId}`,
    );
    expect(rows).toEqual([{ login: 'new-login' }]);
  });
});

describe('password users', () => {
  const uniqueEmail = () => `user-${randomUUID()}@example.com`;
  const passwordHash = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA';

  it('creates a user with no GitHub id and the given login', async () => {
    const user = await createPasswordUser({ email: uniqueEmail(), login: 'ann', passwordHash });
    expect(user).toEqual({
      id: expect.any(String),
      githubId: null,
      login: 'ann',
      name: null,
      avatarUrl: null,
    });
  });

  it('returns null when the email is taken', async () => {
    const email = uniqueEmail();
    await createPasswordUser({ email, login: 'ann', passwordHash });
    expect(await createPasswordUser({ email, login: 'other', passwordHash: 'x' })).toBeNull();
  });

  it('finds the stored user and hash by email', async () => {
    const email = uniqueEmail();
    const user = await createPasswordUser({ email, login: 'ann', passwordHash });
    expect(await getPasswordUserByEmail(email)).toEqual({ user, passwordHash });
  });

  it('returns null for an unknown email', async () => {
    expect(await getPasswordUserByEmail(uniqueEmail())).toBeNull();
  });

  it('never returns a GitHub user', async () => {
    const githubUser = await upsertGithubUser(profile(uniqueGithubId(), 'ann'));
    expect(await getPasswordUserByEmail(githubUser.login)).toBeNull();
    expect(await getPasswordUserByEmail('ann@example.com')).toBeNull();
  });
});

describe('getUser', () => {
  it('returns a GitHub user by id', async () => {
    const user = await upsertGithubUser(profile(uniqueGithubId()));
    expect(await getUser(user.id)).toEqual(user);
  });

  it('returns a fake-auth user with null GitHub fields', async () => {
    const id = randomUUID();
    await ensureUser(id);
    expect(await getUser(id)).toEqual({
      id,
      githubId: null,
      login: `fake-${id}`,
      name: null,
      avatarUrl: null,
    });
  });

  it('returns null for an unknown id', async () => {
    expect(await getUser(randomUUID())).toBeNull();
  });
});

describe('sessions', () => {
  async function newUser() {
    return upsertGithubUser(profile(uniqueGithubId()));
  }

  it('stores only the token hash and returns the session user', async () => {
    const user = await newUser();
    const token = randomBytes(32).toString('base64url');
    const sessionId = createHash('sha256').update(token).digest('hex');
    const expiresAt = inOneHour();

    await createSession(sessionId, user.id, expiresAt);

    const rows = await ownerDb().execute(
      sql`select *, expires_at = ${expiresAt.toISOString()}::timestamptz as expiry_matches
          from sessions where user_id = ${user.id}`,
    );
    expect(rows).toEqual([
      { id: sessionId, user_id: user.id, expires_at: expect.anything(), expiry_matches: true },
    ]);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(await getSessionUser(sessionId)).toEqual(user);
  });

  it('returns null for an expired session', async () => {
    const user = await newUser();
    const sessionId = randomUUID();
    await createSession(sessionId, user.id, new Date(Date.now() - 1000));

    expect(await getSessionUser(sessionId)).toBeNull();
  });

  it('returns null for an unknown session', async () => {
    expect(await getSessionUser(randomUUID())).toBeNull();
  });

  it('deletes a session so it no longer resolves', async () => {
    const user = await newUser();
    const sessionId = randomUUID();
    await createSession(sessionId, user.id, inOneHour());

    await deleteSession(sessionId);

    expect(await getSessionUser(sessionId)).toBeNull();
  });

  it('treats deleting an unknown session as a no-op', async () => {
    const user = await newUser();
    const keptId = randomUUID();
    await createSession(keptId, user.id, inOneHour());

    await expect(deleteSession(randomUUID())).resolves.toBeUndefined();
    expect(await getSessionUser(keptId)).toEqual(user);
  });
});

describe('rotateSession', () => {
  it('replaces the previous session with the new one', async () => {
    const user = await upsertGithubUser(profile(uniqueGithubId()));
    const previousId = randomUUID();
    const newId = randomUUID();
    await createSession(previousId, user.id, inOneHour());

    await rotateSession(previousId, newId, user.id, inOneHour());

    expect(await getSessionUser(previousId)).toBeNull();
    expect(await getSessionUser(newId)).toEqual(user);
  });

  it('creates the new session when there is no previous one', async () => {
    const user = await upsertGithubUser(profile(uniqueGithubId()));
    const newId = randomUUID();

    await rotateSession(undefined, newId, user.id, inOneHour());

    expect(await getSessionUser(newId)).toEqual(user);
  });

  it('keeps the previous session when the insert fails', async () => {
    const user = await upsertGithubUser(profile(uniqueGithubId()));
    const previousId = randomUUID();
    const takenId = randomUUID();
    await createSession(previousId, user.id, inOneHour());
    await createSession(takenId, user.id, inOneHour());

    await expect(rotateSession(previousId, takenId, user.id, inOneHour())).rejects.toThrow();

    expect(await getSessionUser(previousId)).toEqual(user);
  });
});

describe('deleteExpiredSessions', () => {
  beforeEach(truncateUserData);

  // Hours, not seconds, so clock skew between this host and the database can't flake it.
  const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000);

  it('deletes only expired sessions and returns how many', async () => {
    const user = await upsertGithubUser(profile(uniqueGithubId()));
    const liveId = randomUUID();
    await createSession(randomUUID(), user.id, hoursFromNow(-1));
    await createSession(randomUUID(), user.id, hoursFromNow(-24));
    await createSession(liveId, user.id, hoursFromNow(24));

    expect(await deleteExpiredSessions()).toBe(2);

    expect(await getSessionUser(liveId)).toEqual(user);
    const rows = await ownerDb().execute(sql`select count(*)::int as count from sessions`);
    expect(rows).toEqual([{ count: 1 }]);
  });
});
