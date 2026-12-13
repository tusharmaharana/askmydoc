import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig, type Preset } from '@askmydoc/core';
import { sql } from 'drizzle-orm';
import { closeConnections, ownerDb, type Drizzle } from './connection';
import { getEmbeddingConfig, setEmbeddingConfig } from './repos/system';

const migrationsDir = new URL('../migrations/', import.meta.url);
const embedDimPlaceholder = '{{EMBED_DIM}}';

interface Migration {
  tag: string;
  statements: string[];
}

function readMigrations(): Migration[] {
  const journal = JSON.parse(
    readFileSync(new URL('meta/_journal.json', migrationsDir), 'utf8'),
  ) as { entries: { tag: string }[] };
  return journal.entries.map(({ tag }) => ({
    tag,
    statements: readFileSync(new URL(`${tag}.sql`, migrationsDir), 'utf8')
      .split('--> statement-breakpoint')
      .filter((statement) => statement.trim()),
  }));
}

/**
 * Applies pending migrations as the owner, sizing `chunks.embedding` from the preset.
 * When this run creates that column (a fresh database) it records the preset in
 * `embedding_config`; an existing row is never changed (only `reembed` does that).
 */
export async function migrate(
  db: Drizzle,
  preset: Pick<Preset, 'name' | 'embedModel' | 'embedDim'>,
): Promise<void> {
  if (!Number.isInteger(preset.embedDim) || preset.embedDim <= 0) {
    throw new Error(`invalid embedding size ${preset.embedDim}`);
  }
  // drizzle-orm's migrator can't substitute the vector size, so this applies the
  // drizzle-kit journal itself: all pending migrations in one transaction.
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('askmydoc_migrate'))`);
    await tx.execute(sql`
      create table if not exists schema_migrations (
        tag text primary key,
        applied_at timestamptz not null default now()
      )`);
    const applied = new Set(
      (await tx.execute<{ tag: string }>(sql`select tag from schema_migrations`)).map((r) => r.tag),
    );
    let sizedEmbeddingColumn = false;
    for (const { tag, statements } of readMigrations()) {
      if (applied.has(tag)) continue;
      for (const statement of statements) {
        sizedEmbeddingColumn ||= statement.includes(embedDimPlaceholder);
        await tx.execute(sql.raw(statement.replaceAll(embedDimPlaceholder, `${preset.embedDim}`)));
      }
      await tx.execute(sql`insert into schema_migrations (tag) values (${tag})`);
    }
    // Record the preset only when this run sized the column from it: a missing row on
    // an older database says nothing about which model its vectors came from.
    if (sizedEmbeddingColumn && !(await getEmbeddingConfig(tx))) {
      await setEmbeddingConfig(
        { provider: preset.name, model: preset.embedModel, dim: preset.embedDim },
        tx,
      );
    }
  });
}

async function main(): Promise<void> {
  const { preset } = loadConfig(process.env);
  try {
    await migrate(ownerDb(), preset);
    console.log(`Migrated (embeddings: ${preset.name}, ${preset.embedDim} dims).`);
  } finally {
    await closeConnections();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
