import { ownerDb } from '../connection';
import { notImplemented } from './not-implemented';
import { users } from '../schema';

// users and sessions have no RLS (they are read before a user is known), so this
// file uses the owner connection and is the only code that touches them.

/**
 * Makes sure a `users` row with id `userId` exists, for fake auth: user-data rows
 * reference `users(id)`. Inserts `login = fake-<userId>` with no GitHub id; an existing
 * row (fake or GitHub) is left unchanged.
 */
export async function ensureUser(userId: string): Promise<void> {
  await ownerDb()
    .insert(users)
    .values({ id: userId, login: `fake-${userId}` })
    .onConflictDoNothing({ target: users.id });
}

/** A signed-in user. */
export interface User {
  id: string;
  /** Null for fake-auth users. */
  githubId: number | null;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

/** Creates or updates the user for a GitHub profile, keyed by `githubId`. Track A implements it. */
export const upsertGithubUser =
  notImplemented<(profile: Omit<User, 'id'> & { githubId: number }) => Promise<User>>(
    'upsertGithubUser',
  );

/**
 * Stores a session. `sessionId` is the SHA-256 hex of the cookie's random token, never
 * the token itself, so a database leak can't open sessions. Track A implements it.
 */
export const createSession =
  notImplemented<(sessionId: string, userId: string, expiresAt: Date) => Promise<void>>(
    'createSession',
  );

/** The user of an unexpired session (by token hash), or null. Track A implements it. */
export const getSessionUser =
  notImplemented<(sessionId: string) => Promise<User | null>>('getSessionUser');

/** Removes a session (sign-out); an unknown id is a no-op. Track A implements it. */
export const deleteSession = notImplemented<(sessionId: string) => Promise<void>>('deleteSession');
