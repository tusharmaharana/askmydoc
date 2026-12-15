import { deleteExpiredSessions, rotateSession } from '@askmydoc/db';
import type { Request, Response } from 'express';
import {
  cookieOptions,
  newToken,
  readCookie,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  sessionIdFor,
} from './session';

/** Signs `userId` in on this browser: rotates its session, sweeps expired ones, sets the cookie. */
export async function issueSession(
  req: Request,
  res: Response,
  userId: string,
  webOrigin: string,
): Promise<void> {
  // Rotate: a session token planted in this browser before sign-in must not stay valid.
  const previous = readCookie(req, SESSION_COOKIE);
  const token = newToken();
  await rotateSession(
    previous ? sessionIdFor(previous) : undefined,
    sessionIdFor(token),
    userId,
    new Date(Date.now() + SESSION_TTL_MS),
  );
  try {
    await deleteExpiredSessions();
  } catch (err) {
    // getSessionUser already rejects expired rows, so a failed sweep must not block sign-in.
    console.warn('Session cleanup failed:', err instanceof Error ? err.message : err);
  }
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(webOrigin), maxAge: SESSION_TTL_MS });
}
