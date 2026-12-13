import { ensureUser } from '@askmydoc/db';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { sendError } from '../middleware/error-handler';

// Fake authentication for tests and local development. Track A replaces this file with
// GitHub OAuth sessions; the export and its contract (set req.userId or answer 401) stay.

const UserId = z.uuid();

function fakeAuthEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === 'test' || env.AUTH_MODE === 'fake';
}

/** Sets `req.userId` for a signed-in user, or answers 401 `unauthorized`. */
export const requireUser: RequestHandler = async (req, res, next) => {
  const userId = fakeAuthEnabled(process.env) ? UserId.safeParse(req.get('x-test-user-id')) : null;
  if (!userId?.success) return sendError(res, 401, 'unauthorized', 'Sign in to continue');
  // User-data rows reference users(id), so the fake user must exist before any is written.
  await ensureUser(userId.data);
  req.userId = userId.data;
  next();
};
