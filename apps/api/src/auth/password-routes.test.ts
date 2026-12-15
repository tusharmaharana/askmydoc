import { closeConnections } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { ApiError, Me } from '@askmydoc/shared';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { fakeGithub, fakeHasher, testDeps } from '../test-deps';

const WEB = 'http://localhost:3000';
const PASSWORD = 'correct horse';

afterAll(closeConnections);
beforeEach(truncateUserData);
afterEach(() => vi.restoreAllMocks());

function app(passwords = fakeHasher) {
  return createApp({ ...testDeps(), fakeAuth: false, passwords });
}

type App = ReturnType<typeof app>;

function post(a: App, path: 'signup' | 'login', body: object, origin = WEB, cookie?: string) {
  const req = request(a).post(`/api/auth/${path}`).set('Origin', origin).send(body);
  return cookie === undefined ? req : req.set('Cookie', cookie);
}

function sidOf(res: request.Response): string | undefined {
  const header = res.headers['set-cookie'] as string[] | string | undefined;
  const cookies = header === undefined ? [] : Array.isArray(header) ? header : [header];
  return cookies
    .find((c) => c.startsWith('sid='))
    ?.split(';')[0]!
    .slice('sid='.length);
}

const me = (a: App, sid: string) => request(a).get('/api/auth/me').set('Cookie', `sid=${sid}`);

async function userCount(): Promise<number> {
  const rows = await ownerDb().execute<{ n: number }>(sql`select count(*)::int as n from users`);
  return rows[0]!.n;
}

describe('POST /api/auth/signup', () => {
  it('creates the account, signs in and exposes the local part as login but no email', async () => {
    const a = app();
    const res = await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
    expect(res.status).toBe(204);
    const sid = sidOf(res)!;
    expect(sid).toBeTruthy();
    const body = (await me(a, sid)).body as Record<string, unknown>;
    expect(Me.parse(body).login).toBe('ann');
    expect(body).not.toHaveProperty('email');
  });

  it('treats emails differing only in case and spaces as the same account', async () => {
    const a = app();
    const first = await post(a, 'signup', { email: ' Ann@X.com ', password: PASSWORD });
    expect(first.status).toBe(204);
    const second = await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
    expect(second.status).toBe(409);
    expect(ApiError.parse(second.body).error).toEqual({
      code: 'conflict',
      message: "That email can't be used; try signing in",
    });
    expect(sidOf(second)).toBeUndefined();
    const login = await post(a, 'login', { email: 'ANN@x.com', password: PASSWORD });
    expect(login.status).toBe(204);
    expect(Me.parse((await me(a, sidOf(login)!)).body).id).toBe(
      Me.parse((await me(a, sidOf(first)!)).body).id,
    );
  });

  it.each([
    ['a 7-character password', { email: 'ann@x.com', password: '1234567' }],
    ['a 129-character password', { email: 'ann@x.com', password: 'p'.repeat(129) }],
    ['an invalid email', { email: 'not-an-email', password: PASSWORD }],
    ['a 255-character email', { email: `${'a'.repeat(249)}@x.com`, password: PASSWORD }],
    ['a missing body', {}],
  ])('answers 400 validation on %s and creates no user', async (_, body) => {
    const res = await post(app(), 'signup', body);
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
    expect(await userCount()).toBe(0);
  });
});

describe('POST /api/auth/login', () => {
  const unauthorized = { code: 'unauthorized', message: 'Email or password is incorrect' };

  it('signs back into the same account after logout', async () => {
    const a = app();
    const signup = await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
    const id = Me.parse((await me(a, sidOf(signup)!)).body).id;
    await request(a)
      .post('/api/auth/logout')
      .set('Cookie', `sid=${sidOf(signup)}`);
    const res = await post(a, 'login', { email: 'ann@x.com', password: PASSWORD });
    expect(res.status).toBe(204);
    expect(Me.parse((await me(a, sidOf(res)!)).body).id).toBe(id);
  });

  it('answers the same 401 for a wrong password and an unknown email, verifying once each', async () => {
    const passwords = { ...fakeHasher };
    const a = app(passwords);
    await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
    const verify = vi.spyOn(passwords, 'verify');

    const wrong = await post(a, 'login', { email: 'ann@x.com', password: 'wrong password' });
    expect(verify).toHaveBeenCalledTimes(1);
    const unknown = await post(a, 'login', { email: 'bob@x.com', password: PASSWORD });
    expect(verify).toHaveBeenCalledTimes(2);

    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(ApiError.parse(res.body).error).toEqual(unauthorized);
      expect(sidOf(res)).toBeUndefined();
    }
    expect(unknown.body).toEqual(wrong.body);
  });

  it("can't sign into a GitHub account by its matching email", async () => {
    const a = createApp({
      ...testDeps(),
      fakeAuth: false,
      github: fakeGithub({
        getUser: () => Promise.resolve({ githubId: 7, login: 'ann', name: 'Ann', avatarUrl: null }),
      }),
    });
    const start = await request(a).get('/api/auth/github');
    const state = /oauth_state=([^;]+)/.exec(String(start.headers['set-cookie']))![1]!;
    await request(a)
      .get(`/api/auth/github/callback?code=c&state=${state}`)
      .set('Cookie', `oauth_state=${state}`);
    expect(await userCount()).toBe(1);

    const res = await post(a, 'login', { email: 'ann@x.com', password: PASSWORD });
    expect(res.status).toBe(401);
    expect(ApiError.parse(res.body).error).toEqual(unauthorized);
  });

  it('answers 400 validation on a malformed body', async () => {
    const res = await post(app(), 'login', { email: 'ann@x.com', password: 'short' });
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
  });

  it('invalidates a session token planted before sign-in', async () => {
    const a = app();
    const signup = await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
    const planted = sidOf(signup)!;
    const res = await post(
      a,
      'login',
      { email: 'ann@x.com', password: PASSWORD },
      WEB,
      `sid=${planted}`,
    );
    expect(res.status).toBe(204);
    expect(sidOf(res)).not.toBe(planted);
    expect((await me(a, planted)).status).toBe(401);
    expect((await me(a, sidOf(res)!)).status).toBe(200);
  });
});

describe.each(['signup', 'login'] as const)('POST /api/auth/%s from a foreign Origin', (path) => {
  it.each(['https://evil.example', 'http://localhost:3001', 'null'])(
    'answers 403 from %s without creating a user or a session',
    async (origin) => {
      const a = app();
      if (path === 'login') {
        await post(a, 'signup', { email: 'ann@x.com', password: PASSWORD });
        await ownerDb().execute(sql`delete from sessions`);
      }
      const before = await userCount();
      const res = await post(a, path, { email: 'ann@x.com', password: PASSWORD }, origin);
      expect(res.status).toBe(403);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await userCount()).toBe(before);
      expect(await ownerDb().execute(sql`select id from sessions`)).toEqual([]);
    },
  );
});
