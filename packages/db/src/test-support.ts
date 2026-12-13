// Refuses to load (and so to truncate) unless the URLs point at askmydoc_test.
import './test-database-guard';
import { sql } from 'drizzle-orm';
import { ownerDb } from './connection';

/**
 * Empties every user-data table plus `users` and `sessions` (user data references
 * `users(id)`); keeps `embedding_config`. Each DB test file calls it before its tests.
 */
export async function truncateUserData(): Promise<void> {
  await ownerDb().execute(
    sql`truncate chunks, version_pages, document_versions, documents, sessions, users`,
  );
}
