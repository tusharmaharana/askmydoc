import { randomUUID } from 'node:crypto';
import { closeConnections } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { ApiError } from '@askmydoc/shared';
import { sql } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../middleware/error-handler';
import { requireUser } from './require-user';

function echoApp() {
  const app = express();
  app.get('/whoami', requireUser, (req, res) => {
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

  it('ignores the header in production without AUTH_MODE=fake', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AUTH_MODE', '');
    const req = request(echoApp()).get('/whoami').set('x-test-user-id', randomUUID());
    await expectUnauthorized(await req);
  });

  it('ignores the header in development without AUTH_MODE=fake', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AUTH_MODE', '');
    const req = request(echoApp()).get('/whoami').set('x-test-user-id', randomUUID());
    await expectUnauthorized(await req);
  });

  it('accepts the header in development with AUTH_MODE=fake', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AUTH_MODE', 'fake');
    const id = randomUUID();
    const res = await request(echoApp()).get('/whoami').set('x-test-user-id', id);
    expect(res.body).toEqual({ userId: id });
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
