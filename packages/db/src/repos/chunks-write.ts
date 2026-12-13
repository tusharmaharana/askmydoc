import type { ChunkDraft, ParsedPage } from '@askmydoc/core';
import { and, eq } from 'drizzle-orm';
import { chunks, documentVersions, versionPages } from '../schema';
import { withUser, type Tx } from '../with-user';
import { getEmbeddingConfig } from './system';

// Both run inside withUser(userId, …) and replace what the version already has, so a
// retried job doesn't duplicate rows. A missing or other user's version writes nothing
// and doesn't throw (404 semantics: its existence is never revealed); the pipeline then
// sees the version gone when it sets the status.

// Bounds each statement's size: a 1024-dim vector is sent as a ~10 KB string parameter.
const INSERT_BATCH = 500;

/** A chunk with its embedding, whose length must equal `embedding_config.dim`. */
export type EmbeddedChunk = ChunkDraft & { embedding: number[] };

/**
 * Stores a version's extracted pages, replacing any it had; re-embedding reads them back.
 * Does nothing if the version is not found for this user.
 */
export async function savePages(
  userId: string,
  versionId: string,
  pages: ParsedPage[],
): Promise<void> {
  await withUser(userId, async (tx) => {
    if (!(await lockVersion(tx, userId, versionId))) return;
    await tx.delete(versionPages).where(eq(versionPages.versionId, versionId));
    if (pages.length === 0) return;
    await tx
      .insert(versionPages)
      .values(pages.map(({ page, markdown }) => ({ versionId, userId, page, markdown })));
  });
}

/**
 * Stores a version's embedded chunks, replacing any it had. Does nothing if the version
 * is not found for this user.
 * @throws if an embedding's length differs from `embedding_config.dim`; nothing is written.
 */
export async function saveChunks(
  userId: string,
  versionId: string,
  embedded: EmbeddedChunk[],
): Promise<void> {
  await assertEmbeddingDims(embedded);
  await withUser(userId, async (tx) => {
    if (!(await lockVersion(tx, userId, versionId))) return;
    await tx.delete(chunks).where(eq(chunks.versionId, versionId));
    for (let start = 0; start < embedded.length; start += INSERT_BATCH) {
      await tx.insert(chunks).values(
        embedded
          .slice(start, start + INSERT_BATCH)
          .map(({ page, isTable, ordinal, text, embedding }) => ({
            versionId,
            userId,
            page,
            isTable,
            ordinal,
            text,
            embedding,
          })),
      );
    }
  });
}

// Checked up front rather than left to the vector column: Postgres's error would reach
// the caller wrapped with the query parameters, i.e. the document's text.
async function assertEmbeddingDims(embedded: EmbeddedChunk[]): Promise<void> {
  if (embedded.length === 0) return;
  const config = await getEmbeddingConfig();
  if (!config) throw new Error('embedding_config has no row; run npm run migrate');
  const wrong = embedded.find((chunk) => chunk.embedding.length !== config.dim);
  if (wrong) {
    throw new Error(
      `embedding has ${wrong.embedding.length} dimensions; embedding_config.dim is ${config.dim}`,
    );
  }
}

// The key-share lock makes a concurrent version delete wait until this transaction ends,
// so the inserts can't hit a foreign-key error for a version deleted in between.
async function lockVersion(tx: Tx, userId: string, versionId: string): Promise<boolean> {
  const [version] = await tx
    .select({ id: documentVersions.id })
    .from(documentVersions)
    .where(and(eq(documentVersions.id, versionId), eq(documentVersions.userId, userId)))
    .for('key share');
  return version !== undefined;
}
