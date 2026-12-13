import type { Chunker, Embedder, PresetName } from '@askmydoc/core';
import { asc, count, eq, sql } from 'drizzle-orm';
import type { Drizzle } from './connection';
import { setEmbeddingConfig } from './repos/system';
import { chunks, documentVersions, versionPages } from './schema';

/** What {@link reembed} needs; the embedder and chunker come from `packages/core`. */
export interface ReembedDeps {
  /** The owner connection: re-embedding rebuilds every user's chunks, so RLS must not apply. */
  ownerDb: Drizzle;
  embedder: Embedder;
  chunker: Chunker;
  /** Preset name recorded in `embedding_config`, which the API's startup check compares. */
  provider: PresetName;
}

/**
 * Switches the database to `embedder`'s model: rebuilds `chunks.embedding` at
 * `embedder.dim` and re-chunks and re-embeds every `ready` version from its stored
 * pages (no re-parsing), then records the model in `embedding_config`. All in one
 * transaction, so a failure leaves the old column, index and embeddings intact.
 * Run with the API stopped; refuses while any version is `processing`.
 * @returns how many versions and chunks were re-embedded.
 */
export async function reembed({
  ownerDb: db,
  embedder,
  chunker,
  provider,
}: ReembedDeps): Promise<{ versions: number; chunks: number }> {
  const dim = embedder.dim;
  if (!Number.isInteger(dim) || dim <= 0) throw new Error(`invalid embedding size ${dim}`);

  return db.transaction(async (tx) => {
    // Blocks new uploads and status changes until commit, so the check below stays true.
    await tx.execute(sql`lock table document_versions in exclusive mode`);
    const [processing] = await tx
      .select({ n: count() })
      .from(documentVersions)
      .where(eq(documentVersions.status, 'processing'));
    if (processing!.n > 0) {
      throw new Error(
        `${processing!.n} version(s) still processing; stop the API and let them finish or fail before re-embedding`,
      );
    }

    await tx.execute(sql`drop index if exists chunks_embedding_idx`);
    // Old vectors can't be cast to another size, and every chunk is rebuilt below anyway.
    await tx.execute(
      sql.raw(`alter table chunks alter column embedding type vector(${dim}) using null`),
    );
    // Only ready versions are searchable; chunks of failed versions are partial leftovers,
    // and pending versions are chunked by their job when the API resumes it.
    await tx.delete(chunks);

    const versions = await tx
      .select({ id: documentVersions.id, userId: documentVersions.userId })
      .from(documentVersions)
      .where(eq(documentVersions.status, 'ready'))
      .orderBy(asc(documentVersions.createdAt));
    let chunkCount = 0;
    for (const version of versions) {
      const pages = await tx
        .select({ page: versionPages.page, markdown: versionPages.markdown })
        .from(versionPages)
        .where(eq(versionPages.versionId, version.id))
        .orderBy(asc(versionPages.page));
      const drafts = chunker.chunk(pages);
      if (drafts.length === 0) continue;
      const vectors = await embedder.embed(drafts.map((draft) => draft.text));
      await tx.insert(chunks).values(
        drafts.map((draft, i) => ({
          ...draft,
          versionId: version.id,
          userId: version.userId,
          embedding: vectors[i],
        })),
      );
      chunkCount += drafts.length;
    }

    await tx.execute(
      sql`create index chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops)`,
    );
    await setEmbeddingConfig({ provider, model: embedder.model, dim }, tx);
    return { versions: versions.length, chunks: chunkCount };
  });
}
