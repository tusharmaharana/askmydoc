import { createHash, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import * as db from '@askmydoc/db';
import { closeConnections, createSession } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { ApiError, Me } from '@askmydoc/shared';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { fakeGithub, testDeps } from '../test-deps';
import type { GithubClient, GithubProfile } from './github-client';
import * as session from './session';

const WEB = 'http://localhost:3000';

afterAll(closeConnections);
beforeEach(truncateUserData);
afterEach(() => vi.restoreAllMocks());

function profile(): GithubProfile {
  return {
    githubId: randomInt(1, 2 ** 47),
    login: 'octocat',
    name: 'Mona',
    avatarUrl: 'https://example.com/a.png',
  };
}

function app(github: Partial<GithubClient> = {}, fakeAuth = false) {
  return createApp({ ...testDeps(), github: fakeGithub(github), fakeAuth });
}

function setCookies(res: request.Response): string[] {
  const header = res.headers['set-cookie'] as string[] | string | undefined;
  return header === undefined ? [] : Array.isArray(header) ? header : [header];
}

function cookieNamed(res: request.Response, name: string): string | undefined {
  return setCookies(res).find((c) => c.startsWith(`${name}=`));
}

function cookieValue(res: request.Response, name: string): string {
  return cookieNamed(res, name)!
    .split(';')[0]!
    .slice(name.length + 1);
}

type Target = ReturnType<typeof app> | string;

async function startSignIn(a: Target) {
  const res = await request(a).get('/api/auth/github');
  return { res, state: cookieValue(res, 'oauth_state') };
}

async function callback(a: Target, query: string, state?: string) {
  const req = request(a).get(`/api/auth/github/callback?${query}`);
  return state === undefined ? req : req.set('Cookie', `oauth_state=${state}`);
}

async function signIn(a: Target) {
  const { state } = await startSignIn(a);
  const res = await callback(a, `code=c&state=${state}`, state);
  return { res, sid: cookieValue(res, 'sid') };
}

describe('GET /api/auth/github', () => {
  it('sets a 10-minute httpOnly state cookie and redirects to GitHub with that state', async () => {
    const { res, state } = await startSignIn(app());
    expect(res.status).toBe(302);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = cookieNamed(res, 'oauth_state')!;
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/auth\/github(;|$)/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).not.toMatch(/Secure/);
    expect(res.headers.location).toBe(`https://github.test/authorize?state=${state}`);
  });

  it('uses a fresh state each time', async () => {
    const a = app();
    expect((await startSignIn(a)).state).not.toBe((await startSignIn(a)).state);
  });
});

describe('GET /api/auth/github/callback', () => {
  it.each([
    ['missing (or expired) state cookie', 'code=c&state=abc', undefined],
    ['mismatched state', 'code=c&state=abc', 'abd'],
    ['missing state param', 'code=c', 'abc'],
    ['repeated state param', 'code=c&state=abc&state=abc', 'abc'],
    ['state of a different length', 'code=c&state=abcd', 'abc'],
  ])('answers 400 on a %s and clears the state cookie', async (_, query, cookie) => {
    const exchangeCode = vi.fn();
    const res = await callback(app({ exchangeCode }), query, cookie);
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
    expect(cookieNamed(res, 'oauth_state')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cookieNamed(res, 'sid')).toBeUndefined();
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it('redirects to /?signin=failed on a GitHub error param', async () => {
    const exchangeCode = vi.fn();
    const a = app({ exchangeCode });
    const { state } = await startSignIn(a);
    const res = await callback(a, `error=access_denied&state=${state}`, state);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/?signin=failed`);
    expect(cookieNamed(res, 'sid')).toBeUndefined();
    expect(exchangeCode).not.toHaveBeenCalled();
  });

  it.each([
    ['the code exchange fails', { exchangeCode: () => Promise.reject(new Error('bad code')) }],
    ['the profile fetch fails', { getUser: () => Promise.reject(new Error('401')) }],
    [
      'the code exchange times out',
      { exchangeCode: () => Promise.reject(new DOMException('t', 'TimeoutError')) },
    ],
  ])('redirects to /?signin=failed when %s', async (_, github) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = app(github);
    const { state } = await startSignIn(a);
    const res = await callback(a, `code=c&state=${state}`, state);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/?signin=failed`);
    expect(cookieNamed(res, 'oauth_state')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cookieNamed(res, 'sid')).toBeUndefined();
  });

  it('upserts the user, stores a hashed 30-day session, sets sid and redirects to the web origin', async () => {
    const github = profile();
    const exchangeCode = vi.fn(() => Promise.resolve('gh-access-token'));
    const getUser = vi.fn(() => Promise.resolve(github));
    const a = app({ exchangeCode, getUser });
    const { state } = await startSignIn(a);
    const res = await callback(a, `code=the-code&state=${state}`, state);

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(exchangeCode).toHaveBeenCalledWith('the-code');
    expect(getUser).toHaveBeenCalledWith('gh-access-token');
    expect(cookieNamed(res, 'oauth_state')).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cookieNamed(res, 'oauth_state')).toMatch(/Path=\/api\/auth\/github(;|$)/);

    const sidCookie = cookieNamed(res, 'sid')!;
    expect(sidCookie).toMatch(/HttpOnly/);
    expect(sidCookie).toMatch(/SameSite=Lax/);
    expect(sidCookie).toMatch(/Path=\/(;|$)/);
    expect(sidCookie).not.toMatch(/Domain=/i);
    expect(sidCookie).not.toMatch(/Secure/);
    const sid = cookieValue(res, 'sid');
    expect(Buffer.from(sid, 'base64url')).toHaveLength(32);

    const rows = await ownerDb().execute<{ id: string; days: number; login: string }>(sql`
      select s.id, extract(epoch from s.expires_at - now()) / 86400 as days, u.login
      from sessions s join users u on u.id = s.user_id`);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(createHash('sha256').update(sid).digest('hex'));
    expect(Number(rows[0]!.days)).toBeCloseTo(30, 1);
    expect(rows[0]!.login).toBe('octocat');

    const dump = await ownerDb().execute(sql`select * from users, sessions`);
    expect(JSON.stringify(dump)).not.toContain('gh-access-token');
    expect(JSON.stringify(dump)).not.toContain(sid);
  });

  it('signs a returning GitHub user into the same user row', async () => {
    const github = profile();
    const a = app({ getUser: () => Promise.resolve(github) });
    const first = await signIn(a);
    const second = await signIn(a);
    const me = (sid: string) => request(a).get('/api/auth/me').set('Cookie', `sid=${sid}`);
    expect(Me.parse((await me(first.sid)).body).id).toBe(Me.parse((await me(second.sid)).body).id);
  });

  it('never redirects to the API port, only to WEB_ORIGIN', async () => {
    const server = app().listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const api = `http://127.0.0.1:${port}`;
      const { state } = await startSignIn(api);
      const locations = [
        (await callback(api, `code=c&state=${state}`, state)).headers.location,
        (await callback(api, `error=x&state=${state}`, state)).headers.location,
      ];
      for (const location of locations) {
        expect(location).toMatch(new RegExp(`^${WEB}/`));
        expect(location).not.toContain(`:${port}`);
      }
    } finally {
      server.close();
    }
  });

  it('marks the cookies Secure when WEB_ORIGIN is https', async () => {
    const a = createApp({
      ...testDeps(),
      github: fakeGithub(),
      webOrigin: 'https://askmydoc.example',
    });
    const { res, state } = await startSignIn(a);
    const stateCookie = cookieNamed(res, 'oauth_state')!;
    expect(stateCookie).toMatch(/Secure/);
    expect(stateCookie).toMatch(/HttpOnly/);
    expect(stateCookie).toMatch(/SameSite=Lax/);
    expect(stateCookie).toMatch(/Path=\/api\/auth\/github(;|$)/);
    expect(stateCookie).not.toMatch(/Domain=/i);
    const done = await callback(a, `code=c&state=${state}`, state);
    expect(done.headers.location).toBe('https://askmydoc.example/');
    const sidCookie = cookieNamed(done, 'sid')!;
    expect(sidCookie).toMatch(/Secure/);
    expect(sidCookie).toMatch(/HttpOnly/);
    expect(sidCookie).toMatch(/SameSite=Lax/);
    expect(sidCookie).toMatch(/Path=\/(;|$)/);
    expect(sidCookie).not.toMatch(/Domain=/i);
  });
});

describe('callback hardening', () => {
  const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
  const sessionIds = async () =>
    (await ownerDb().execute<{ id: string }>(sql`select id from sessions`)).map((r) => r.id);
  const meId = async (a: Target, sid: string) =>
    Me.parse((await request(a).get('/api/auth/me').set('Cookie', `sid=${sid}`)).body).id;

  async function reLogin(a: Target, cookie: string) {
    const { state } = await startSignIn(a);
    return request(a)
      .get(`/api/auth/github/callback?code=c&state=${state}`)
      .set('Cookie', `oauth_state=${state}; ${cookie}`);
  }

  it('compares state with sameToken', async () => {
    const spy = vi.spyOn(session, 'sameToken');
    const a = app();
    const { state } = await startSignIn(a);
    await callback(a, `code=c&state=${state}`, state);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledWith(state, state);
  });

  it('re-login deletes the previous session', async () => {
    const github = profile();
    const a = app({ getUser: () => Promise.resolve(github) });
    const { sid: t1 } = await signIn(a);
    const res = await reLogin(a, `sid=${t1}`);
    expect(res.status).toBe(302);
    const t2 = cookieValue(res, 'sid');
    expect(t2).not.toBe(t1);
    expect(await sessionIds()).not.toContain(hashOf(t1));
    expect((await request(a).get('/api/auth/me').set('Cookie', `sid=${t1}`)).status).toBe(401);
  });

  it('re-login rotates the session in one repo call', async () => {
    const a = app();
    const { sid: t1 } = await signIn(a);
    const rotate = vi.spyOn(db, 'rotateSession');
    const res = await reLogin(a, `sid=${t1}`);
    const t2 = cookieValue(res, 'sid');
    expect(rotate).toHaveBeenCalledExactlyOnceWith(
      hashOf(t1),
      hashOf(t2),
      await meId(a, t2),
      expect.any(Date),
    );
  });

  it("re-login keeps other browsers' sessions", async () => {
    const github = profile();
    const a = app({ getUser: () => Promise.resolve(github) });
    const { sid: t1 } = await signIn(a);
    const other = session.newToken();
    await createSession(hashOf(other), await meId(a, t1), new Date(Date.now() + 60_000));
    await reLogin(a, `sid=${t1}`);
    expect(await sessionIds()).toContain(hashOf(other));
  });

  it('re-login with an unknown sid still signs in', async () => {
    const res = await reLogin(app(), 'sid=unknown-token');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(cookieValue(res, 'sid')).not.toBe('unknown-token');
  });

  it('re-login with an expired sid still signs in', async () => {
    const a = app();
    const { sid } = await signIn(a);
    const expired = session.newToken();
    const past = new Date(Date.now() - 86_400_000);
    await createSession(session.sessionIdFor(expired), await meId(a, sid), past);
    const res = await reLogin(a, `sid=${expired}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/`);
    expect(cookieValue(res, 'sid')).not.toBe(expired);
  });

  it('sign-in deletes expired sessions', async () => {
    const a = app();
    const { sid } = await signIn(a);
    const expired = session.newToken();
    await createSession(hashOf(expired), await meId(a, sid), new Date(Date.now() - 86_400_000));
    await signIn(a);
    expect(await sessionIds()).not.toContain(hashOf(expired));
  });

  it('sign-in succeeds when session cleanup fails', async () => {
    vi.spyOn(db, 'deleteExpiredSessions').mockRejectedValue(new Error('x'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = app();
    const { state } = await startSignIn(a);
    const res = await callback(a, `code=c&state=${state}`, state);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${WEB}/`);
    const sid = cookieValue(res, 'sid');
    expect(sid).toBeTruthy();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cleanup'), 'x');
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(sid);
    expect(logged).not.toContain(state);
  });

  it('a GitHub error param clears oauth_state', async () => {
    const a = app();
    const { state } = await startSignIn(a);
    const res = await callback(a, `error=access_denied&state=${state}`, state);
    expect(res.headers.location).toBe(`${WEB}/?signin=failed`);
    expect(cookieNamed(res, 'oauth_state')).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});

describe('GET /api/auth/me', () => {
  it('returns the session user as Me', async () => {
    const github = profile();
    const a = app({ getUser: () => Promise.resolve(github) });
    const { sid } = await signIn(a);
    const res = await request(a).get('/api/auth/me').set('Cookie', `sid=${sid}`);
    expect(res.status).toBe(200);
    expect(Me.strict().parse(res.body)).toEqual({
      id: expect.any(String),
      login: github.login,
      name: github.name,
      avatarUrl: github.avatarUrl,
    });
  });

  it('answers 401 without a session', async () => {
    const res = await request(app()).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(ApiError.parse(res.body).error.code).toBe('unauthorized');
  });

  it('returns the fake user in fake mode', async () => {
    const id = randomUUID();
    const res = await request(app({}, true)).get('/api/auth/me').set('x-test-user-id', id);
    expect(res.status).toBe(200);
    expect(Me.parse(res.body)).toEqual({ id, login: `fake-${id}`, name: null, avatarUrl: null });
  });
});

describe('POST /api/auth/logout', () => {
  it('deletes the session, clears the cookie and answers 204', async () => {
    const a = app();
    const { sid } = await signIn(a);
    const res = await request(a).post('/api/auth/logout').set('Cookie', `sid=${sid}`);
    expect(res.status).toBe(204);
    const cleared = cookieNamed(res, 'sid')!;
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cleared).toMatch(/Path=\/(;|$)/);
    expect(cleared).toMatch(/SameSite=Lax/);
    expect(cleared).toMatch(/HttpOnly/);
    expect(cleared).not.toMatch(/Domain=/i);
    expect(await ownerDb().execute(sql`select id from sessions`)).toEqual([]);
    const me = await request(a).get('/api/auth/me').set('Cookie', `sid=${sid}`);
    expect(me.status).toBe(401);
  });

  it('answers 204 without a session', async () => {
    expect((await request(app()).post('/api/auth/logout')).status).toBe(204);
  });

  async function logoutFrom(origin: string, a = app()) {
    const { sid } = await signIn(a);
    const res = await request(a)
      .post('/api/auth/logout')
      .set('Cookie', `sid=${sid}`)
      .set('Origin', origin);
    const sessions = await ownerDb().execute(sql`select id from sessions`);
    return { res, sessions };
  }

  it.each([
    ['another site', 'https://evil.example'],
    ['the same host on another port', 'http://localhost:3001'],
    ['Origin: null', 'null'],
  ])('rejects logout from %s and keeps the session', async (_, origin) => {
    const { res, sessions } = await logoutFrom(origin);
    expect(res.status).toBe(403);
    expect(ApiError.parse(res.body).error.code).toBe('unauthorized');
    expect(sessions).toHaveLength(1);
    expect(cookieNamed(res, 'sid')).toBeUndefined();
  });

  it('clears a Secure cookie when WEB_ORIGIN is https', async () => {
    const origin = 'https://askmydoc.example';
    const a = createApp({ ...testDeps(), github: fakeGithub(), webOrigin: origin });
    const { res, sessions } = await logoutFrom(origin, a);
    expect(res.status).toBe(204);
    expect(sessions).toEqual([]);
    const cleared = cookieNamed(res, 'sid')!;
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cleared).toMatch(/Secure/);
  });

  it('logs out from WEB_ORIGIN', async () => {
    const { res, sessions } = await logoutFrom(WEB);
    expect(res.status).toBe(204);
    expect(sessions).toEqual([]);
  });

  it('answers 204 from WEB_ORIGIN without a session', async () => {
    const res = await request(app()).post('/api/auth/logout').set('Origin', WEB);
    expect(res.status).toBe(204);
  });
});
