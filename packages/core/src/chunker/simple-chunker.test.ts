import { describe, expect, it } from 'vitest';
import { createChunker } from './create-chunker';
import { CHUNK_CHARS, OVERLAP_CHARS, SimpleChunker } from './simple-chunker';
import { TableAwareChunker } from './table-aware-chunker';

const chunker = new SimpleChunker();

function words(count: number, prefix = 'w'): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ');
}

function sharedOverlap(previous: string, next: string): number {
  for (let n = Math.min(previous.length, next.length); n > 0; n--) {
    if (previous.endsWith(next.slice(0, n))) return n;
  }
  return 0;
}

describe('SimpleChunker', () => {
  it('keeps a short page as one chunk', () => {
    expect(chunker.chunk([{ page: 3, markdown: 'Oil the chain.' }])).toEqual([
      { page: 3, isTable: false, ordinal: 0, text: 'Oil the chain.' },
    ]);
  });

  it('skips blank pages', () => {
    expect(chunker.chunk([{ page: 1, markdown: '  \n\n ' }])).toEqual([]);
  });

  it('keeps every chunk within the size limit and not much smaller', () => {
    const drafts = chunker.chunk([{ page: 1, markdown: words(5000) }]);
    expect(drafts.length).toBeGreaterThan(5);
    for (const draft of drafts) expect(draft.text.length).toBeLessThanOrEqual(CHUNK_CHARS);
    for (const draft of drafts.slice(0, -1)) {
      expect(draft.text.length).toBeGreaterThan(CHUNK_CHARS * 0.9);
    }
  });

  it('overlaps consecutive chunks by about 10%', () => {
    const drafts = chunker.chunk([{ page: 1, markdown: words(5000) }]);
    for (let i = 1; i < drafts.length; i++) {
      const overlap = sharedOverlap(drafts[i - 1]!.text, drafts[i]!.text);
      expect(overlap).toBeGreaterThan(OVERLAP_CHARS * 0.8);
      expect(overlap).toBeLessThanOrEqual(OVERLAP_CHARS);
    }
  });

  it('loses no text: every word of the page appears in some chunk', () => {
    const page = words(3000);
    const seen = new Set(
      chunker.chunk([{ page: 1, markdown: page }]).flatMap((d) => d.text.split(/\s+/)),
    );
    for (const word of page.split(' ')) expect(seen).toContain(word);
  });

  it('prefers a paragraph break over a sentence break', () => {
    const first = `${words(300, 'a')}. ${words(100, 'b')}`;
    const markdown = `${first}\n\nSecond paragraph. ${words(400, 'c')}`;
    const [draft] = chunker.chunk([{ page: 1, markdown }]);
    expect(draft!.text).toBe(first);
  });

  it('prefers a sentence break over a plain space when there is no paragraph break', () => {
    const sentence = `${words(500, 'a')}.`;
    const markdown = `${sentence} ${words(400, 'b')}`;
    const [draft] = chunker.chunk([{ page: 1, markdown }]);
    expect(draft!.text).toBe(sentence);
  });

  it('breaks on whitespace, never inside a word, when there is no sentence break', () => {
    const page = words(2000);
    const vocabulary = new Set(page.split(' '));
    for (const draft of chunker.chunk([{ page: 1, markdown: page }])) {
      for (const word of draft.text.split(' ')) expect(vocabulary).toContain(word);
    }
  });

  it('cuts text with no whitespace at the size limit', () => {
    const drafts = chunker.chunk([{ page: 1, markdown: 'x'.repeat(CHUNK_CHARS * 2) }]);
    expect(drafts[0]!.text).toHaveLength(CHUNK_CHARS);
    expect(drafts.every((d) => d.text.length <= CHUNK_CHARS)).toBe(true);
  });

  it('adds no duplicate tail chunk when a page ends in whitespace', () => {
    const text = words(1000).slice(0, 2999).trimEnd();
    const drafts = chunker.chunk([{ page: 1, markdown: `${text}\n\n${' '.repeat(400)}` }]);
    expect(drafts.map((d) => d.text)).toEqual([text]);
  });

  it('numbers chunks from 0 across pages and keeps each chunk on its page', () => {
    const drafts = chunker.chunk([
      { page: 1, markdown: words(1000) },
      { page: 2, markdown: 'Short page.' },
      { page: 4, markdown: words(1000) },
    ]);
    expect(drafts.map((d) => d.ordinal)).toEqual(drafts.map((_, i) => i));
    expect(drafts.map((d) => d.page)).toEqual([1, 1, 2, 4, 4]);
    expect(drafts.every((d) => d.isTable === false)).toBe(true);
  });
});

describe('createChunker', () => {
  it('returns the TableAwareChunker', () => {
    expect(createChunker()).toBeInstanceOf(TableAwareChunker);
  });
});
