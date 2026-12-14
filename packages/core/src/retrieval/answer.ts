import type { AskResponse } from '@askmydoc/shared';
import type { ChatModel, Embedder } from '../interfaces';
import { validateCitations } from './citations';
import { buildPrompt } from './prompt';
import { parseReply } from './reply';

/** Below this best vector similarity the question counts as unanswered without asking the model. Track D tunes it. */
export const MIN_SCORE = 0.35;
export const TOP_K = 5;
const QUOTE_CHARS = 300;

/** A retrieved chunk with what a citation needs; `@askmydoc/db`'s `SearchHit` satisfies it. */
export interface Passage {
  documentId: string;
  documentTitle: string;
  versionId: string;
  versionNo: number;
  page: number;
  text: string;
  /** Cosine similarity of this passage to the question embedding. */
  similarity: number;
  /** Higher is more relevant; hits arrive most relevant first. */
  score: number;
}

/**
 * Searches only `userId`'s search scope; the db's `searchChunks` in production. `hits` come
 * most relevant first; `bestSimilarity` is the highest vector similarity found (null if none).
 */
export type SearchPassages = (
  userId: string,
  queryEmbedding: number[],
  queryText: string,
  limit: number,
) => Promise<{ hits: Passage[]; bestSimilarity: number | null }>;

export interface AnswerDeps {
  embedder: Embedder;
  chat: ChatModel;
  search: SearchPassages;
}

/**
 * Answers `question` from `userId`'s documents with up to five citations, or refuses with
 * reason `no_evidence` or `invalid_model_reply`. Model errors propagate to the caller.
 */
export async function answerQuestion(
  userId: string,
  question: string,
  deps: AnswerDeps,
): Promise<AskResponse> {
  const [vector] = await deps.embedder.embed([question]);
  // A wrong-length vector means a misconfigured embedder; fail loudly rather than search with it.
  if (vector?.length !== deps.embedder.dim) {
    throw new RangeError(
      `embedder returned a vector of length ${vector?.length}, expected ${deps.embedder.dim}`,
    );
  }
  const { hits, bestSimilarity } = await deps.search(userId, vector, question, TOP_K);
  // Gated on vector similarity, not the fused score, so a keyword match alone never lets a
  // question through. Negated >= so a NaN (e.g. from a zero-length vector) refuses too.
  if (hits.length === 0 || bestSimilarity === null || !(bestSimilarity >= MIN_SCORE)) {
    return refuse('no_evidence');
  }

  const reply = await deps.chat.complete(buildPrompt(question, hits), {
    temperature: 0,
    json: true,
  });
  const parsed = parseReply(reply);
  if (parsed === 'invalid') return refuse('invalid_model_reply');
  if (parsed.answer === '') return refuse('no_evidence');

  const citations = validateCitations(parsed.citations, hits);
  if (citations.length === 0) return refuse('no_evidence');

  return { answer: parsed.answer, citations, refused: false };
}

function refuse(reason: 'no_evidence' | 'invalid_model_reply'): AskResponse {
  return { answer: '', citations: [], refused: true, reason };
}

/** The first ~300 characters of `text`, cut back to a word boundary so no word is split. */
export function quoteOf(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= QUOTE_CHARS) return trimmed;
  const window = trimmed.slice(0, QUOTE_CHARS + 1);
  const boundary = window.search(/\s\S*$/);
  return (boundary > 0 ? window.slice(0, boundary) : trimmed.slice(0, QUOTE_CHARS)).trimEnd();
}
