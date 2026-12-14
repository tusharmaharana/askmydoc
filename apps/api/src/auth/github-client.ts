import { z } from 'zod';

export interface GithubProfile {
  githubId: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

/** The GitHub OAuth calls, injected so tests never reach GitHub. */
export interface GithubClient {
  /** GitHub's authorize page for `state`, asking only for `read:user`. */
  authorizeUrl(state: string): string;
  /** Exchanges the callback `code` for an access token; rejects if GitHub refuses it. */
  exchangeCode(code: string): Promise<string>;
  /** The profile behind an access token; rejects on any non-2xx answer. */
  getUser(accessToken: string): Promise<GithubProfile>;
}

export interface GithubOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** Must match the OAuth app's callback URL, which is on the web origin (Next rewrite). */
  redirectUri: string;
  /** Per-call limit so a hung GitHub can't hold a sign-in request open; defaults to 10 s. */
  timeoutMs?: number;
}

const TokenResponse = z.object({ access_token: z.string().min(1) });
const UserResponse = z.object({
  id: z.number().int(),
  login: z.string().min(1),
  name: z.string().nullable(),
  avatar_url: z.url().nullable(),
});

export function createGithubClient(
  config: GithubOAuthConfig,
  fetchFn: typeof fetch = fetch,
): GithubClient {
  const timeoutMs = config.timeoutMs ?? 10_000;
  return {
    authorizeUrl(state) {
      const url = new URL('https://github.com/login/oauth/authorize');
      url.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        scope: 'read:user',
        state,
      }).toString();
      return url.href;
    },

    async exchangeCode(code) {
      const res = await fetchFn('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          redirect_uri: config.redirectUri,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`GitHub token exchange failed (${res.status})`);
      // GitHub reports a bad code as HTTP 200 with an `error` field instead of a token.
      const body = TokenResponse.safeParse(await res.json());
      if (!body.success) throw new Error('GitHub token exchange returned no access token');
      return body.data.access_token;
    },

    async getUser(accessToken) {
      const res = await fetchFn('https://api.github.com/user', {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${accessToken}`,
          'user-agent': 'askmydoc',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`GitHub user request failed (${res.status})`);
      const user = UserResponse.parse(await res.json());
      return {
        githubId: user.id,
        login: user.login,
        name: user.name,
        avatarUrl: user.avatar_url,
      };
    },
  };
}
