import { notImplemented } from './not-implemented';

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
 * Hybrid search (vector similarity on `queryEmbedding` plus keyword search on
 * `queryText`) over the user's search scope only: the active version of every active
 * document. Runs inside withUser(userId, …). Track D implements it.
 * @returns at most `limit` hits, most relevant first.
 */
export const searchChunks =
  notImplemented<
    (
      userId: string,
      queryEmbedding: number[],
      queryText: string,
      limit: number,
    ) => Promise<SearchHit[]>
  >('searchChunks');
