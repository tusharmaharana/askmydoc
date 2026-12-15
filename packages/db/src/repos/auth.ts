import { and, eq, gt, isNotNull, lte, sql } from 'drizzle-orm';
import { ownerDb } from '../connection';
import { sessions, users } from '../schema';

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
  /** Null for password and fake-auth users. */
  githubId: number | null;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

const userColumns = {
  id: users.id,
  githubId: users.githubId,
  login: users.login,
  name: users.name,
  avatarUrl: users.avatarUrl,
};

/** Creates or updates the user for a GitHub profile, keyed by `githubId`. */
export async function upsertGithubUser(
  profile: Omit<User, 'id'> & { githubId: number },
): Promise<User> {
  const { githubId, login, name, avatarUrl } = profile;
  const [user] = await ownerDb()
    .insert(users)
    .values({ githubId, login, name, avatarUrl })
    .onConflictDoUpdate({ target: users.githubId, set: { login, name, avatarUrl } })
    .returning(userColumns);
  return user!;
}

/**
 * Creates an email-and-password user with no GitHub id. `email` must already be trimmed and
 * lowercased; `passwordHash` is the full PHC string. Returns null when the email is taken.
 */
export async function createPasswordUser(input: {
  email: string;
  login: string;
  passwordHash: string;
}): Promise<User | null> {
  const [user] = await ownerDb()
    .insert(users)
    .values(input)
    .onConflictDoNothing({ target: users.email })
    .returning(userColumns);
  return user ?? null;
}

/**
 * The email-and-password user with `email` (already trimmed and lowercased) and its stored
 * password hash, or null. GitHub and fake-auth users are never returned.
 */
export async function getPasswordUserByEmail(
  email: string,
): Promise<{ user: User; passwordHash: string } | null> {
  const [row] = await ownerDb()
    .select({ user: userColumns, passwordHash: users.passwordHash })
    .from(users)
    .where(and(eq(users.email, email), isNotNull(users.passwordHash)));
  if (!row?.passwordHash) return null;
  return { user: row.user, passwordHash: row.passwordHash };
}

/** The user with id `userId` (GitHub, password or fake-auth), or null. */
export async function getUser(userId: string): Promise<User | null> {
  const [user] = await ownerDb().select(userColumns).from(users).where(eq(users.id, userId));
  return user ?? null;
}

/**
 * Stores a session. `sessionId` is the SHA-256 hex of the cookie's random token, never
 * the token itself, so a database leak can't open sessions.
 */
export async function createSession(
  sessionId: string,
  userId: string,
  expiresAt: Date,
): Promise<void> {
  await ownerDb().insert(sessions).values({ id: sessionId, userId, expiresAt });
}

/** The user of an unexpired session (by token hash), or null. */
export async function getSessionUser(sessionId: string): Promise<User | null> {
  const [user] = await ownerDb()
    .select(userColumns)
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, sql`now()`)));
  return user ?? null;
}

/** Removes a session (sign-out); an unknown id is a no-op. */
export async function deleteSession(sessionId: string): Promise<void> {
  await ownerDb().delete(sessions).where(eq(sessions.id, sessionId));
}

/**
 * Deletes every session whose `expiresAt` has passed by the database clock, and returns
 * how many were deleted.
 */
export async function deleteExpiredSessions(): Promise<number> {
  const deleted = await ownerDb()
    .delete(sessions)
    .where(lte(sessions.expiresAt, sql`now()`))
    .returning({ id: sessions.id });
  return deleted.length;
}

/**
 * Replaces the browser's previous session (if any) with `newId` in one transaction, so a
 * failed insert leaves the previous session valid instead of signing the user out.
 */
export async function rotateSession(
  previousId: string | undefined,
  newId: string,
  userId: string,
  expiresAt: Date,
): Promise<void> {
  await ownerDb().transaction(async (tx) => {
    if (previousId !== undefined) await tx.delete(sessions).where(eq(sessions.id, previousId));
    await tx.insert(sessions).values({ id: newId, userId, expiresAt });
  });
}
