import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { closeConnections, createSession, upsertGithubUser } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { ApiError } from '@askmydoc/shared';
import { sql } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../middleware/error-handler';
import { requireUser } from './require-user';

function echoApp(fakeAuth = true) {
  const app = express();
  app.get('/whoami', requireUser({ fakeAuth }), (req, res) => {
    res.json({ userId: req.userId });
  });
  app.use(errorHandler);
  return app;
}

async function expectUnauthorized(res: request.Response) {
  expect(res.status).toBe(401);
  expect(ApiError.parse(res.body).error.code).toBe('unauthorized');
}

async function userRows(id: string) {
  return ownerDb().execute(sql`select login from users where id = ${id}`);
}

afterAll(closeConnections);
beforeEach(truncateUserData);
afterEach(() => vi.unstubAllEnvs());

describe('fake requireUser', () => {
  it('rejects a request without x-test-user-id', async () => {
    await expectUnauthorized(await request(echoApp()).get('/whoami'));
  });

  it('sets req.userId from the header in test mode', async () => {
    const id = randomUUID();
    const res = await request(echoApp()).get('/whoami').set('x-test-user-id', id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: id });
  });

  it.each(['not-a-uuid', '1', "' or 1=1 --", '00000000-0000-0000-0000-00000000000g'])(
    'rejects the non-uuid id %j with 401, not 500',
    async (id) => {
      await expectUnauthorized(await request(echoApp()).get('/whoami').set('x-test-user-id', id));
    },
  );

  it('ignores the header when fake auth is off, whatever the process environment', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('AUTH_MODE', 'fake');
    const req = request(echoApp(false)).get('/whoami').set('x-test-user-id', randomUUID());
    await expectUnauthorized(await req);
  });

  it('creates the users row for a new id once, however many requests', async () => {
    const id = randomUUID();
    for (let i = 0; i < 3; i++) {
      const res = await request(echoApp()).get('/whoami').set('x-test-user-id', id);
      expect(res.status).toBe(200);
    }
    expect(await userRows(id)).toEqual([{ login: `fake-${id}` }]);
  });

  it('does not create a users row for a rejected id', async () => {
    const before = await ownerDb().execute(sql`select count(*)::int as n from users`);
    await request(echoApp()).get('/whoami').set('x-test-user-id', 'nope');
    expect(await ownerDb().execute(sql`select count(*)::int as n from users`)).toEqual(before);
  });
});

async function signedInUser(expiresAt = new Date(Date.now() + 60_000)) {
  const user = await upsertGithubUser({
    githubId: randomInt(1, 2 ** 47),
    login: 'octocat',
    name: null,
    avatarUrl: null,
  });
  const token = randomBytes(32).toString('base64url');
  await createSession(createHash('sha256').update(token).digest('hex'), user.id, expiresAt);
  return { user, cookie: `sid=${token}` };
}

describe('session requireUser', () => {
  it.each([true, false])('sets req.userId from a valid sid cookie (fakeAuth %s)', async (fake) => {
    const { user, cookie } = await signedInUser();
    const res = await request(echoApp(fake)).get('/whoami').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ userId: user.id });
  });

  it('rejects an unknown sid cookie', async () => {
    const cookie = `sid=${randomBytes(32).toString('base64url')}`;
    await expectUnauthorized(await request(echoApp(false)).get('/whoami').set('Cookie', cookie));
  });

  it('rejects an expired session', async () => {
    const { cookie } = await signedInUser(new Date(Date.now() - 1000));
    await expectUnauthorized(await request(echoApp(false)).get('/whoami').set('Cookie', cookie));
  });

  it('rejects a cookie holding the token hash instead of the token', async () => {
    const { user } = await signedInUser();
    const token = randomBytes(32).toString('base64url');
    const sessionId = createHash('sha256').update(token).digest('hex');
    await createSession(sessionId, user.id, new Date(Date.now() + 60_000));
    const req = request(echoApp(false)).get('/whoami').set('Cookie', `sid=${sessionId}`);
    await expectUnauthorized(await req);
  });

  it('never falls back to the cookie when the fake header is invalid', async () => {
    const { cookie } = await signedInUser();
    const req = request(echoApp()).get('/whoami').set('Cookie', cookie).set('x-test-user-id', 'x');
    await expectUnauthorized(await req);
  });

  it('prefers a valid fake header over the cookie in fake mode', async () => {
    const { cookie } = await signedInUser();
    const id = randomUUID();
    const res = await request(echoApp())
      .get('/whoami')
      .set('Cookie', cookie)
      .set('x-test-user-id', id);
    expect(res.body).toEqual({ userId: id });
  });
});
