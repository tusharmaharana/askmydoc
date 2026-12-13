import { sql } from 'drizzle-orm';
import { appDb, type Drizzle } from './connection';

/** A transaction on the app connection, scoped to one user by {@link withUser}. */
export type Tx = Parameters<Parameters<Drizzle['transaction']>[0]>[0];

/**
 * Runs `fn` in a transaction on the app connection (`app_user`, so row-level security
 * applies) with `app.user_id` set to `userId`. Every query inside sees and writes only
 * that user's rows; another user's rows are invisible, so callers return 404 for them.
 * The setting is transaction-local: it ends with the transaction (commit or rollback)
 * and never leaks to the next use of the pooled connection.
 */
export function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return appDb().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return fn(tx);
  });
}
