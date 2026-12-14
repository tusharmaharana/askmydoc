import { sql } from 'drizzle-orm';
import { chunks, documents, documentVersions } from '../schema';
import { type Tx, withUser } from '../with-user';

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
 * @throws RangeError if `limit` is not an integer in 1–50 or `queryEmbedding` has a
 * non-finite element; a wrong-length `queryEmbedding` is rejected by Postgres.
 * @returns at most `limit` hits, most relevant first.
 */
export async function searchChunks(
  userId: string,
  queryEmbedding: number[],
  _queryText: string,
  limit: number,
): Promise<SearchHit[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError(`limit must be an integer from 1 to 50, got ${limit}`);
  }
  if (!queryEmbedding.every(Number.isFinite)) {
    throw new RangeError('queryEmbedding must contain only finite numbers');
  }
  return withUser(userId, async (tx) => {
    const candidates = await searchVectorCandidates(tx, userId, queryEmbedding, limit);
    return candidates.map(({ similarity, ...hit }) => ({ ...hit, score: similarity }));
  });
}

/** A vector candidate: a hit before fusion, with its cosine similarity to the query. */
export type CandidateRow = Omit<SearchHit, 'score'> & { similarity: number };

/**
 * The `count` chunks in the user's search scope closest to `queryEmbedding`, closest first
 * (ties by chunk id), `similarity` = 1 - cosine distance. Chunks with no embedding are
 * excluded. Runs in `tx`, which must come from withUser(userId, …).
 * Exported for tests; callers use searchChunks.
 */
export async function searchVectorCandidates(
  tx: Tx,
  userId: string,
  queryEmbedding: number[],
  count: number,
): Promise<CandidateRow[]> {
  // HNSW stops after ef_search neighbours and filters afterwards, so when the closest chunks
  // are out of scope (old versions, disabled documents) it would return too few or none.
  // Iterative scan keeps searching until `count` rows pass the filter (#63).
  await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
  const target = sql`${JSON.stringify(queryEmbedding)}::vector`;
  // relaxed_order may return rows slightly out of order, so pgvector's documented pattern
  // re-sorts a materialized CTE. Inside it, the bare distance expression lets HNSW serve it.
  const rows = await tx.execute<CandidateRow & { distance: number }>(sql`
    with nearest as materialized (
      select
        ${chunks.id} as "chunkId",
        ${documents.id} as "documentId",
        ${documents.title} as "documentTitle",
        ${chunks.versionId} as "versionId",
        ${documentVersions.versionNo} as "versionNo",
        ${chunks.page} as "page",
        ${chunks.isTable} as "isTable",
        ${chunks.text} as "text",
        ${chunks.embedding} <=> ${target} as "distance"
      from ${chunks}
      join ${documentVersions}
        on ${documentVersions.id} = ${chunks.versionId} and ${documentVersions.userId} = ${userId}
      join ${documents}
        on ${documents.activeVersionId} = ${chunks.versionId}
        and ${documents.state} = 'active'
        and ${documents.userId} = ${userId}
      where ${chunks.userId} = ${userId} and ${chunks.embedding} is not null
      order by ${chunks.embedding} <=> ${target}
      limit ${count}
    )
    select * from nearest order by "distance", "chunkId"
  `);
  return rows.map(({ distance, ...row }) => ({ ...row, similarity: 1 - Number(distance) }));
}
