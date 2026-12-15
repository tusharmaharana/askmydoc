import {
  createPasswordUser,
  deleteSession,
  getPasswordUserByEmail,
  getUser,
  upsertGithubUser,
} from '@askmydoc/db';
import { PasswordCredentials, type Me } from '@askmydoc/shared';
import { Router, type Request, type Response } from 'express';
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
  const { github, passwords, webOrigin } = deps;
  const router = Router();
  // An unknown email still costs one verify, so response time doesn't reveal which emails exist.
  const dummyHash = passwords.hash(newToken());
  // Marks the promise handled until first use; a failure still surfaces when login awaits it.
  dummyHash.catch(() => {});

  // SameSite=Lax already stops cross-site posts; this also stops same-site pages on other ports
  // (another localhost app) from signing the user in or out.
  const fromApp = (req: Request, res: Response): boolean => {
    const origin = req.get('origin');
    if (origin !== undefined && origin !== webOrigin) {
      sendError(res, 403, 'unauthorized', 'This request must come from the app');
      return false;
    }
    return true;
  };

  const credentials = (req: Request, res: Response): PasswordCredentials | null => {
    const parsed = PasswordCredentials.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(
        res,
        400,
        'validation',
        'Enter a valid email and a password of 8 to 128 characters',
      );
      return null;
    }
    return { email: parsed.data.email.toLowerCase(), password: parsed.data.password };
  };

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

  router.post('/signup', async (req, res) => {
    if (!fromApp(req, res)) return;
    const creds = credentials(req, res);
    if (!creds) return;
    const user = await createPasswordUser({
      email: creds.email,
      login: creds.email.split('@')[0]!,
      passwordHash: await passwords.hash(creds.password),
    });
    if (!user) return sendError(res, 409, 'conflict', "That email can't be used; try signing in");
    await issueSession(req, res, user.id, webOrigin);
    res.status(204).end();
  });

  router.post('/login', async (req, res) => {
    if (!fromApp(req, res)) return;
    const creds = credentials(req, res);
    if (!creds) return;
    const found = await getPasswordUserByEmail(creds.email);
    const valid = found
      ? await passwords.verify(found.passwordHash, creds.password)
      : await passwords.verify(await dummyHash, creds.password).then(() => false);
    if (!found || !valid) {
      return sendError(res, 401, 'unauthorized', 'Email or password is incorrect');
    }
    await issueSession(req, res, found.user.id, webOrigin);
    res.status(204).end();
  });

  router.post('/logout', async (req, res) => {
    if (!fromApp(req, res)) return;
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await deleteSession(sessionIdFor(token));
    res.clearCookie(SESSION_COOKIE, sessionCookie);
    res.status(204).end();
  });

  return router;
}
