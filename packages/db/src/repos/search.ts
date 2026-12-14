import { type SQL, sql } from 'drizzle-orm';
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
  /** Cosine similarity (1 - cosine distance) of this chunk to the query embedding. */
  similarity: number;
  /** Fused reciprocal-rank score; higher is more relevant, comparable only within one search. */
  score: number;
}

/** What searchChunks returns. */
export interface SearchResult {
  /** At most `limit` hits, most relevant first. */
  hits: SearchHit[];
  /** Highest similarity over the vector candidates (not only the returned hits); null if none. */
  bestSimilarity: number | null;
}

/**
 * A search query failed. The message holds only the original error's class name and Postgres
 * code, and no `cause` is kept, because driver errors carry the query parameters: the user's
 * question and its embedding, which must never reach logs.
 */
export class SearchFailedError extends Error {
  override name = 'SearchFailedError';
}

function postgresCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    if ('code' in current && typeof current.code === 'string') return current.code;
    current = 'cause' in current ? current.cause : undefined;
  }
  return undefined;
}

function searchFailure(error: unknown): SearchFailedError {
  const className = error instanceof Error ? error.constructor.name : typeof error;
  const code = postgresCode(error);
  return new SearchFailedError(`search failed: ${className}${code ? ` (${code})` : ''}`);
}

const RRF_K = 60;
const MIN_CANDIDATES = 20;

/**
 * Hybrid search over the user's search scope only: the active version of every active document.
 * Takes the `max(20, limit)` chunks closest to `queryEmbedding` and as many matching any English
 * word of `queryText`, and fuses the two rankings by reciprocal rank (`score = Σ 1/(60 + rank)`),
 * ties broken by similarity, then chunk id. Chunks with no embedding are never returned.
 * Runs inside withUser(userId, …).
 * NUL characters in `queryText` are ignored.
 * @throws RangeError if `limit` is not an integer in 1–50 or `queryEmbedding` has a
 * non-finite element.
 * @throws SearchFailedError if a query fails, e.g. for a wrong-length `queryEmbedding`.
 */
export async function searchChunks(
  userId: string,
  queryEmbedding: number[],
  queryText: string,
  limit: number,
): Promise<SearchResult> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError(`limit must be an integer from 1 to 50, got ${limit}`);
  }
  if (!queryEmbedding.every(Number.isFinite)) {
    throw new RangeError('queryEmbedding must contain only finite numbers');
  }
  const count = Math.max(MIN_CANDIDATES, limit);
  // Postgres text can't hold U+0000, so binding it fails the query; it carries no words either.
  const text = queryText.replaceAll('\u0000', '');
  try {
    return await withUser(userId, async (tx) => {
      const vector = await searchVectorCandidates(tx, userId, queryEmbedding, count);
      const keyword = await searchKeywordCandidates(tx, userId, queryEmbedding, text, count);
      return {
        hits: fuseByRank([vector, keyword]).slice(0, limit),
        bestSimilarity: vector[0]?.similarity ?? null,
      };
    });
  } catch (error) {
    throw searchFailure(error);
  }
}

function fuseByRank(lists: CandidateRow[][]): SearchHit[] {
  const fused = new Map<string, SearchHit>();
  for (const list of lists) {
    list.forEach((row, index) => {
      const hit = fused.get(row.chunkId) ?? { ...row, score: 0 };
      hit.score += 1 / (RRF_K + index + 1);
      fused.set(row.chunkId, hit);
    });
  }
  return [...fused.values()].sort(
    (a, b) =>
      b.score - a.score ||
      b.similarity - a.similarity ||
      (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0),
  );
}

/** A candidate from one ranked list: a hit before fusion. */
export type CandidateRow = Omit<SearchHit, 'score'>;

type RawCandidate = Omit<CandidateRow, 'similarity'> & { distance: number };

function candidateColumns(target: SQL): SQL {
  return sql`
    ${chunks.id} as "chunkId",
    ${documents.id} as "documentId",
    ${documents.title} as "documentTitle",
    ${chunks.versionId} as "versionId",
    ${documentVersions.versionNo} as "versionNo",
    ${chunks.page} as "page",
    ${chunks.isTable} as "isTable",
    ${chunks.text} as "text",
    ${chunks.embedding} <=> ${target} as "distance"`;
}

function scopedChunks(userId: string): SQL {
  return sql`${chunks}
    join ${documentVersions}
      on ${documentVersions.id} = ${chunks.versionId} and ${documentVersions.userId} = ${userId}
    join ${documents}
      on ${documents.activeVersionId} = ${chunks.versionId}
      and ${documents.state} = 'active'
      and ${documents.userId} = ${userId}`;
}

function vectorLiteral(queryEmbedding: number[]): SQL {
  return sql`${JSON.stringify(queryEmbedding)}::vector`;
}

function toCandidate({ distance, ...row }: RawCandidate): CandidateRow {
  return { ...row, similarity: 1 - Number(distance) };
}

/**
 * The `count` chunks in the user's search scope containing at least one English lexeme of
 * `queryText`, ranked by the number of distinct query lexemes they contain, then `ts_rank_cd`,
 * then chunk id. Text with no lexemes (only stop words or punctuation) yields none. Chunks
 * with no embedding are excluded; `similarity` is to `queryEmbedding`. Runs in `tx`, which
 * must come from withUser(userId, …). Exported for tests; callers use searchChunks.
 */
export async function searchKeywordCandidates(
  tx: Tx,
  userId: string,
  queryEmbedding: number[],
  queryText: string,
  count: number,
): Promise<CandidateRow[]> {
  // The OR query is built only from lexemes Postgres produced, never from the raw text, each
  // quoted by hand: quote_literal emits E'…' for backslashes, which tsquery input rejects.
  // Ranking by distinct matched lexemes first stops one repeated word tying with two different
  // words, which ts_rank_cd alone allows when every cover is a single lexeme.
  const rows = await tx.execute<RawCandidate>(sql`
    with q as (
      select
        array_agg(distinct lexeme) as lexemes,
        string_agg(
          distinct '''' || replace(replace(lexeme, '\\', '\\\\'), '''', '''''') || '''',
          ' | '
        )::tsquery as query
      from unnest(to_tsvector('english', ${queryText}))
    )
    select ${candidateColumns(vectorLiteral(queryEmbedding))}
    from ${scopedChunks(userId)}
    cross join q
    where q.query is not null
      and ${chunks.tsv} @@ q.query
      and ${chunks.userId} = ${userId}
      and ${chunks.embedding} is not null
    order by
      (select count(*) from unnest(tsvector_to_array(${chunks.tsv})) l where l = any(q.lexemes)) desc,
      ts_rank_cd(${chunks.tsv}, q.query) desc,
      ${chunks.id}
    limit ${count}
  `);
  return rows.map(toCandidate);
}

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
  const target = vectorLiteral(queryEmbedding);
  // relaxed_order may return rows slightly out of order, so pgvector's documented pattern
  // re-sorts a materialized CTE. Inside it, the bare distance expression lets HNSW serve it.
  const rows = await tx.execute<RawCandidate>(sql`
    with nearest as materialized (
      select ${candidateColumns(target)}
      from ${scopedChunks(userId)}
      where ${chunks.userId} = ${userId} and ${chunks.embedding} is not null
      order by ${chunks.embedding} <=> ${target}
      limit ${count}
    )
    select * from nearest order by "distance", "chunkId"
  `);
  return rows.map(toCandidate);
}
