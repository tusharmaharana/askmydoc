import { describe, expect, it, vi } from 'vitest';
import { createGithubClient } from './github-client';

const config = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  redirectUri: 'http://localhost:3000/api/auth/github/callback',
};

function stubFetch(...responses: Response[]) {
  const fetchFn = vi.fn<typeof fetch>();
  for (const r of responses) fetchFn.mockResolvedValueOnce(r);
  return fetchFn;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

describe('createGithubClient', () => {
  it('builds the authorize URL with read:user scope, state and the web callback', () => {
    const url = new URL(createGithubClient(config, stubFetch()).authorizeUrl('st'));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-id',
      redirect_uri: config.redirectUri,
      scope: 'read:user',
      state: 'st',
    });
  });

  it('exchanges a code for an access token', async () => {
    const fetchFn = stubFetch(json({ access_token: 'tok', token_type: 'bearer' }));
    await expect(createGithubClient(config, fetchFn).exchangeCode('abc')).resolves.toBe('tok');
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://github.com/login/oauth/access_token');
    expect(JSON.parse(init!.body as string)).toEqual({
      client_id: 'client-id',
      client_secret: 'client-secret',
      code: 'abc',
      redirect_uri: config.redirectUri,
    });
  });

  it.each([
    ['an error body with HTTP 200', json({ error: 'bad_verification_code' })],
    ['an HTTP error', json({}, 500)],
  ])('rejects the exchange on %s', async (_, response) => {
    await expect(
      createGithubClient(config, stubFetch(response)).exchangeCode('abc'),
    ).rejects.toThrow();
  });

  it('maps the GitHub user to a profile', async () => {
    const fetchFn = stubFetch(
      json({ id: 42, login: 'octocat', name: null, avatar_url: 'https://a.test/x.png', x: 1 }),
    );
    await expect(createGithubClient(config, fetchFn).getUser('tok')).resolves.toEqual({
      githubId: 42,
      login: 'octocat',
      name: null,
      avatarUrl: 'https://a.test/x.png',
    });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.github.com/user');
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer tok');
  });

  it('rejects when the user request fails', async () => {
    const client = createGithubClient(config, stubFetch(json({}, 401)));
    await expect(client.getUser('tok')).rejects.toThrow();
  });
});

describe('GitHub call timeouts', () => {
  const hangsUntilAborted = vi.fn<typeof fetch>(
    (_, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      }),
  );
  const client = createGithubClient({ ...config, timeoutMs: 20 }, hangsUntilAborted);

  it('times out the code exchange', async () => {
    await expect(client.exchangeCode('abc')).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('times out the profile fetch', async () => {
    await expect(client.getUser('tok')).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
