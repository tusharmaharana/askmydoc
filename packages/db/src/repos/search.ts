import { and, eq, sql } from 'drizzle-orm';
import { chunks, documents, documentVersions } from '../schema';
import { withUser } from '../with-user';

/** A retrieved chunk with what a citation needs. */
export interface SearchHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  page: number;
  isTable: boolean;
  text: string;
  /** Higher is more relevant; comparable only within one search. */
  score: number;
}

/**
 * Searches the user's search scope only: the active version of every active document.
 * Spec 1 ships vector-only search: `score` is the cosine similarity (1 - cosine distance)
 * to `queryEmbedding`, and `queryText` is accepted but ignored. Track D adds keyword
 * search on `queryText` without changing this signature. Runs inside withUser(userId, …).
 * @returns at most `limit` hits, most relevant first.
 */
export async function searchChunks(
  userId: string,
  queryEmbedding: number[],
  _queryText: string,
  limit: number,
): Promise<SearchHit[]> {
  // Ordering by the bare distance expression (not by score) lets the HNSW index serve it.
  const distance = sql<number>`${chunks.embedding} <=> ${JSON.stringify(queryEmbedding)}::vector`;
  return withUser(userId, async (tx) => {
    const rows = await tx
      .select({
        chunkId: chunks.id,
        documentId: documents.id,
        documentTitle: documents.title,
        versionId: chunks.versionId,
        versionNo: documentVersions.versionNo,
        page: chunks.page,
        isTable: chunks.isTable,
        text: chunks.text,
        distance: distance.mapWith(Number),
      })
      .from(chunks)
      .innerJoin(
        documentVersions,
        and(eq(documentVersions.id, chunks.versionId), eq(documentVersions.userId, userId)),
      )
      .innerJoin(
        documents,
        and(
          eq(documents.activeVersionId, chunks.versionId),
          eq(documents.state, 'active'),
          eq(documents.userId, userId),
        ),
      )
      .where(eq(chunks.userId, userId))
      .orderBy(distance)
      .limit(limit);
    return rows.map(({ distance, ...hit }) => ({ ...hit, score: 1 - distance }));
  });
}
