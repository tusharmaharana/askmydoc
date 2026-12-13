import { inArray, sql } from 'drizzle-orm';
import { ownerDb, type Drizzle } from '../connection';
import { documentVersions, embeddingConfig } from '../schema';
import type { Tx } from '../with-user';

// Cross-user maintenance on the owner connection (not subject to RLS). Nothing else
// may read user data without withUser; see the spec's Privacy section.

/** The embedding model the database's `chunks.embedding` column was built for. */
export interface EmbeddingConfig {
  provider: string;
  model: string;
  dim: number;
}

/**
 * Versions of every user still `pending` or `processing`, for resuming their jobs at boot
 * (a restart loses the in-memory queue). Owner connection: it must see all users.
 */
export async function findUnfinishedVersions(): Promise<{ userId: string; versionId: string }[]> {
  return ownerDb()
    .select({ userId: documentVersions.userId, versionId: documentVersions.id })
    .from(documentVersions)
    .where(inArray(documentVersions.status, ['pending', 'processing']))
    .orderBy(documentVersions.createdAt);
}

/** Reads the single `embedding_config` row, or null if there is none. */
export async function getEmbeddingConfig(
  db: Drizzle | Tx = ownerDb(),
): Promise<EmbeddingConfig | null> {
  const [row] = await db
    .select({
      provider: embeddingConfig.provider,
      model: embeddingConfig.model,
      dim: embeddingConfig.dim,
    })
    .from(embeddingConfig)
    .limit(1);
  return row ?? null;
}

/**
 * Whether `chunks.embedding` exists, i.e. migrate has sized it. With no `embedding_config`
 * row, this tells the startup check whether `migrate` (fresh database) or `reembed` (column
 * already built, model unknown) is the way out.
 */
export async function hasEmbeddingColumn(db: Drizzle | Tx = ownerDb()): Promise<boolean> {
  const rows = await db.execute(sql`
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = 'chunks' and column_name = 'embedding'`);
  return rows.length > 0;
}

/**
 * Whether migrate has created `embedding_config`; lets the startup check send the user to
 * `migrate` instead of failing with Postgres's raw error.
 */
export async function hasEmbeddingConfigTable(db: Drizzle | Tx = ownerDb()): Promise<boolean> {
  const rows = await db.execute(sql`
    select 1 from information_schema.tables
    where table_schema = current_schema() and table_name = 'embedding_config'`);
  return rows.length > 0;
}

/**
 * Writes the single `embedding_config` row, replacing any existing one. Only `migrate`
 * (fresh database) and `reembed` (after rebuilding the column) may call it; pass their
 * transaction as `db` so the row changes together with the column.
 */
export async function setEmbeddingConfig(
  cfg: EmbeddingConfig,
  db: Drizzle | Tx = ownerDb(),
): Promise<void> {
  // The conflict target is the expression of the embedding_config_single_row index.
  await db.execute(sql`
    insert into embedding_config (provider, model, dim)
    values (${cfg.provider}, ${cfg.model}, ${cfg.dim})
    on conflict ((true)) do update
      set provider = excluded.provider, model = excluded.model, dim = excluded.dim`);
}
