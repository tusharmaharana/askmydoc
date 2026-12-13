import { ensureUser } from '@askmydoc/db';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../middleware/error-handler';

// Fake authentication for tests and local development. Track A adds the real session check
// (GitHub OAuth session cookie) here and keeps this fake x-test-user-id mode for NODE_ENV=test /
// AUTH_MODE=fake and its tests unchanged: tracks C, D and E authenticate their API tests with
// the header. The export and its contract (set req.userId or answer 401) stay.

const UserId = z.uuid();

/**
 * Middleware that sets `req.userId` for a signed-in user, or answers 401 `unauthorized`.
 * `fakeAuth` comes from `AppDeps`, decided once at boot by `resolveFakeAuth`, so the startup
 * guard and the middleware can't disagree.
 */
export function requireUser({ fakeAuth }: { fakeAuth: boolean }): RequestHandler {
  return async (req, res, next) => {
    const userId = fakeAuth ? UserId.safeParse(req.get('x-test-user-id')) : null;
    if (!userId?.success) return sendError(res, 401, 'unauthorized', 'Sign in to continue');
    // User-data rows reference users(id), so the fake user must exist before any is written.
    await ensureUser(userId.data);
    req.userId = userId.data;
    next();
  };
}
