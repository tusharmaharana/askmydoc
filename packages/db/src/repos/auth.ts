import { ownerDb } from '../connection';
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
