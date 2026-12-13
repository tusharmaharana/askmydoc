import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions, Request } from 'express';

export const SESSION_COOKIE = 'sid';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const STATE_COOKIE = 'oauth_state';
export const STATE_TTL_MS = 10 * 60 * 1000;

export function newToken(): string {
  return randomBytes(32).toString('base64url');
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
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of req.get('cookie')?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}
