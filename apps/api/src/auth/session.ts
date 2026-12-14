import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request } from 'express';

export const SESSION_COOKIE = 'sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const STATE_COOKIE = 'oauth_state';
export const STATE_TTL_MS = 10 * 60 * 1000;

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

// Constant time so response timing doesn't reveal how much of a guessed token matched.
export function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

// The database keeps only the hash, so a leaked sessions table can't be replayed as cookies.
export function sessionIdFor(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Secure only over https: on http://localhost the browser would drop a Secure cookie.
export function cookieOptions(webOrigin: string, path = '/'): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path,
    secure: new URL(webOrigin).protocol === 'https:',
  };
}

// Our cookie values are base64url, so no decoding is needed; avoids a cookie-parser dependency.
// Empty values are skipped so a blank duplicate (`sid=; sid=abc`) can't mask the real cookie.
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of req.get('cookie')?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    if (value) return value;
  }
  return undefined;
}
