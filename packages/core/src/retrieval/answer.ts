import type { AskResponse, Citation } from '@askmydoc/shared';
import type { ChatModel, Embedder } from '../interfaces';
import { buildPrompt } from './prompt';

/** Below this top similarity the question counts as unanswered without asking the model. Track D tunes it. */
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
  /** Higher is more relevant; hits arrive most relevant first. */
  score: number;
}

/** Searches only `userId`'s search scope, most relevant first; the db's `searchChunks` in production. */
export type SearchPassages = (
  userId: string,
  queryEmbedding: number[],
  queryText: string,
  limit: number,
) => Promise<Passage[]>;

export interface AnswerDeps {
  embedder: Embedder;
  chat: ChatModel;
  search: SearchPassages;
}

/**
 * Answers `question` from `userId`'s documents with exactly one citation, or refuses with
 * reason `no_evidence` or `invalid_model_reply`. Model errors propagate to the caller.
 */
export async function answerQuestion(
  userId: string,
  question: string,
  deps: AnswerDeps,
): Promise<AskResponse> {
  const [vector] = await deps.embedder.embed([question]);
  const hits = await deps.search(userId, vector!, question, TOP_K);
  // Negated >= so a NaN score (e.g. from a zero-length vector) refuses instead of slipping past.
  if (hits.length === 0 || !(hits[0]!.score >= MIN_SCORE)) return refuse('no_evidence');

  const reply = await deps.chat.complete(buildPrompt(question, hits), {
    temperature: 0,
    json: true,
  });
  const parsed = parseReply(reply, hits.length);
  if (parsed === 'invalid') return refuse('invalid_model_reply');
  if (parsed.passage === null) return refuse('no_evidence');
  const cited = hits[parsed.passage - 1]!;
  // A whitespace-only chunk has nothing to quote, and an empty quote is not evidence.
  if (cited.text.trim() === '') return refuse('no_evidence');

  return {
    answer: parsed.answer,
    citations: [citationFor(cited)],
    refused: false,
  };
}

function refuse(reason: 'no_evidence' | 'invalid_model_reply'): AskResponse {
  return { answer: '', citations: [], refused: true, reason };
}

function parseReply(
  reply: string,
  passageCount: number,
): { answer: string; passage: number | null } | 'invalid' {
  let value: unknown;
  try {
    value = JSON.parse(reply);
  } catch {
    return 'invalid';
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'invalid';
  const { answer, passage } = value as Record<string, unknown>;
  if (passage === null) return { answer: '', passage: null };
  if (typeof answer !== 'string' || answer.trim() === '') return 'invalid';
  if (typeof passage !== 'number' || !Number.isInteger(passage)) return 'invalid';
  if (passage < 1 || passage > passageCount) return 'invalid';
  return { answer: answer.trim(), passage };
}

function citationFor(hit: Passage): Citation {
  return {
    documentId: hit.documentId,
    documentTitle: hit.documentTitle,
    versionId: hit.versionId,
    versionNo: hit.versionNo,
    page: hit.page,
    quote: quoteOf(hit.text),
  };
}

/** The first ~300 characters of `text`, cut back to a word boundary so no word is split. */
export function quoteOf(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= QUOTE_CHARS) return trimmed;
  const window = trimmed.slice(0, QUOTE_CHARS + 1);
  const boundary = window.search(/\s\S*$/);
  return (boundary > 0 ? window.slice(0, boundary) : trimmed.slice(0, QUOTE_CHARS)).trimEnd();
}
