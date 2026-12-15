import { deleteSession, getUser, upsertGithubUser } from '@askmydoc/db';
import type { Me } from '@askmydoc/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';
import { issueSession } from './issue-session';
import { requireUser } from './require-user';
import {
  cookieOptions,
  newToken,
  readCookie,
  sameToken,
  SESSION_COOKIE,
  sessionIdFor,
  STATE_COOKIE,
  STATE_TTL_MS,
} from './session';

// Mounted at /api/auth without requireUser. Every redirect is absolute on the web origin: the
// browser reaches these routes through the Next rewrite, so a relative or API-port redirect
// would land on the wrong server.
export function createAuthRouter(deps: AppDeps): Router {
  const { github, webOrigin } = deps;
  const router = Router();
  const toWeb = (path: string) => new URL(path, webOrigin).href;
  const stateCookie = cookieOptions(webOrigin, '/api/auth/github');
  const sessionCookie = cookieOptions(webOrigin);

  router.get('/github', (_req, res) => {
    const state = newToken();
    res.cookie(STATE_COOKIE, state, { ...stateCookie, maxAge: STATE_TTL_MS });
    res.redirect(github.authorizeUrl(state));
  });

  router.get('/github/callback', async (req, res) => {
    const expected = readCookie(req, STATE_COOKIE);
    res.clearCookie(STATE_COOKIE, stateCookie);
    const { state, code, error } = req.query;
    // The browser drops the state cookie after 10 minutes, so an expired one arrives as missing.
    if (!expected || typeof state !== 'string' || !sameToken(state, expected)) {
      return sendError(res, 400, 'validation', 'Sign-in expired or was tampered with; try again');
    }
    if (error !== undefined || typeof code !== 'string') {
      return res.redirect(toWeb('/?signin=failed'));
    }

    let profile;
    try {
      profile = await github.getUser(await github.exchangeCode(code));
    } catch (err) {
      console.warn('GitHub sign-in failed:', err instanceof Error ? err.message : err);
      return res.redirect(toWeb('/?signin=failed'));
    }
    // The access token is dropped here: read:user is needed only to sign in.
    const user = await upsertGithubUser(profile);
    await issueSession(req, res, user.id, webOrigin);
    res.redirect(toWeb('/'));
  });

  router.get('/me', requireUser({ fakeAuth: deps.fakeAuth }), async (req, res) => {
    const user = await getUser(req.userId);
    if (!user) return sendError(res, 401, 'unauthorized', 'Sign in to continue');
    const me: Me = { id: user.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl };
    res.json(me);
  });

  router.post('/logout', async (req, res) => {
    // SameSite=Lax already stops cross-site posts; this also stops same-site pages on other
    // ports (another localhost app) from signing the user out.
    const origin = req.get('origin');
    if (origin !== undefined && origin !== webOrigin) {
      return sendError(res, 403, 'unauthorized', 'Sign-out must come from the app');
    }
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await deleteSession(sessionIdFor(token));
    res.clearCookie(SESSION_COOKIE, sessionCookie);
    res.status(204).end();
  });

  return router;
}
