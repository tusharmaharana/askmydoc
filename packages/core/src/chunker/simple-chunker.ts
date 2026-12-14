import type { Chunker, ChunkDraft, ParsedPage } from '../interfaces';

// About 800 tokens at the usual ~4 characters per token, well inside the embedders' input limits.
export const CHUNK_CHARS = 3200;
export const OVERLAP_CHARS = 320;
// A boundary earlier than this would leave a chunk too small to be worth its own embedding.
const MIN_BREAK = CHUNK_CHARS / 2;

const PARAGRAPH_BREAK = /\n\s*\n/g;
// Sentence-ending punctuation, optionally followed by a closing quote or bracket, then whitespace.
const SENTENCE_BREAK = /[.!?]["')\]]?(?=\s)/g;
const WHITESPACE = /\s/g;

function lastMatchEnd(window: string, pattern: RegExp, keepMatch: boolean): number | undefined {
  let found: number | undefined;
  for (const match of window.matchAll(pattern)) {
    const end = keepMatch ? match.index + match[0].length : match.index;
    if (end >= MIN_BREAK) found = end;
  }
  return found;
}

function breakPoint(window: string): number {
  return (
    lastMatchEnd(window, PARAGRAPH_BREAK, false) ??
    lastMatchEnd(window, SENTENCE_BREAK, true) ??
    lastMatchEnd(window, WHITESPACE, false) ??
    window.length
  );
}

function nextStart(text: string, end: number): number {
  const from = end - OVERLAP_CHARS;
  const space = text.slice(from, end).search(/\s/);
  return space === -1 ? from : from + space + 1;
}

export function splitPage(page: string): string[] {
  // Trailing whitespace would count toward the length check below and force a split whose
  // tail, once trimmed, is wholly inside the previous chunk's overlap.
  const text = page.trimEnd();
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > CHUNK_CHARS) {
    const end = start + breakPoint(text.slice(start, start + CHUNK_CHARS));
    pieces.push(text.slice(start, end));
    start = nextStart(text, end);
  }
  pieces.push(text.slice(start));
  return pieces.map((piece) => piece.trim()).filter((piece) => piece.length > 0);
}

/**
 * Plain-text chunker: about {@link CHUNK_CHARS} characters per chunk with ~10% overlap,
 * breaking on a paragraph, else a sentence, else whitespace boundary. Chunks never span
 * pages. It has no table handling, so it suits TXT uploads only.
 */
export class SimpleChunker implements Chunker {
  chunk(pages: ParsedPage[]): ChunkDraft[] {
    let ordinal = 0;
    return pages.flatMap((page) =>
      splitPage(page.markdown).map((text) => ({
        page: page.page,
        isTable: false,
        ordinal: ordinal++,
        text,
      })),
    );
  }
}
