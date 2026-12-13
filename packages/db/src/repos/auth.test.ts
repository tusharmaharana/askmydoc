import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { truncateUserData } from '../test-support';
import { ensureUser } from './auth';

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
