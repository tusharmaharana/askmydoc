import type { AskResponse, Citation } from '@askmydoc/shared';
import type { ChatModel, Embedder } from '../interfaces';
import { buildPrompt } from './prompt';
import { parseReply } from './reply';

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
 * Answers `question` from `userId`'s documents with up to five citations, or refuses with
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
  const parsed = parseReply(reply);
  if (parsed === 'invalid') return refuse('invalid_model_reply');
  if (parsed.answer === '') return refuse('no_evidence');

  const cited = new Set<number>();
  const citations: Citation[] = [];
  for (const { passage } of parsed.citations) {
    const hit = hits[passage - 1];
    // A whitespace-only chunk has nothing to quote, and an empty quote is not evidence.
    if (!hit || cited.has(passage) || hit.text.trim() === '') continue;
    cited.add(passage);
    citations.push(citationFor(hit));
  }
  if (citations.length === 0) return refuse('no_evidence');

  return { answer: parsed.answer, citations, refused: false };
}

function refuse(reason: 'no_evidence' | 'invalid_model_reply'): AskResponse {
  return { answer: '', citations: [], refused: true, reason };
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
