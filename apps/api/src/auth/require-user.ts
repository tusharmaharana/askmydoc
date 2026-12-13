import { ensureUser, getSessionUser } from '@askmydoc/db';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../middleware/error-handler';
import { readCookie, SESSION_COOKIE, sessionIdFor } from './session';

const UserId = z.uuid();

/**
 * Middleware that sets `req.userId` for a signed-in user, or answers 401 `unauthorized`.
 * With `fakeAuth` (decided once at boot by `resolveFakeAuth`) an `x-test-user-id` header wins
 * and an invalid one is a 401, never a fallback to the cookie, so tests can't be signed in by
 * accident. Otherwise the `sid` session cookie decides.
 */
export function requireUser({ fakeAuth }: { fakeAuth: boolean }): RequestHandler {
  return async (req, res, next) => {
    const header = fakeAuth ? req.get('x-test-user-id') : undefined;
    if (header !== undefined) {
      const userId = UserId.safeParse(header);
      if (!userId.success) return sendError(res, 401, 'unauthorized', 'Sign in to continue');
      // User-data rows reference users(id), so the fake user must exist before any is written.
      await ensureUser(userId.data);
      req.userId = userId.data;
      return next();
    }

    const token = readCookie(req, SESSION_COOKIE);
    const user = token ? await getSessionUser(sessionIdFor(token)) : null;
    if (!user) return sendError(res, 401, 'unauthorized', 'Sign in to continue');
    req.userId = user.id;
    next();
  };
}
