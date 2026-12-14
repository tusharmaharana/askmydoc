import { describe, expect, it } from 'vitest';
import type { ChatMessage, DocumentParser, ParsedPage } from '../interfaces';
import { FakeChatModel } from './chat';
import { FakeChunker } from './chunker';
import { FakeEmbedder } from './embedder';
import { FakeParser } from './parser';

function cosine(a: number[], b: number[]): number {
  return a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);
}

function norm(v: number[]): number {
  return Math.sqrt(cosine(v, v));
}

describe('FakeEmbedder', () => {
  it('returns one vector of length dim per text', async () => {
    const embedder = new FakeEmbedder(1024);
    const vectors = await embedder.embed(['a', 'b c']);
    expect(embedder.dim).toBe(1024);
    expect(vectors).toHaveLength(2);
    for (const v of vectors) expect(v).toHaveLength(1024);
  });

  it('returns identical unit vectors for identical input, across instances', async () => {
    const [a] = await new FakeEmbedder(64).embed(['Revenue table 2024']);
    const [b] = await new FakeEmbedder(64).embed(['Revenue table 2024']);
    expect(a).toEqual(b);
    expect(norm(a!)).toBeCloseTo(1, 10);
  });

  it('places texts that share words closer than unrelated texts', async () => {
    const [query, similar, unrelated] = await new FakeEmbedder(1024).embed([
      'revenue table 2024',
      '2024 revenue',
      'holiday policy',
    ]);
    expect(cosine(query!, similar!)).toBeGreaterThan(cosine(query!, unrelated!));
  });

  it('returns a unit vector for text with no words', async () => {
    const [v] = await new FakeEmbedder(8).embed(['  ...  ']);
    expect(norm(v!)).toBeCloseTo(1, 10);
  });

  it('rejects a dim that is not a positive integer', () => {
    expect(() => new FakeEmbedder(0)).toThrow(RangeError);
    expect(() => new FakeEmbedder(1.5)).toThrow(RangeError);
  });
});

describe('FakeChatModel', () => {
  it('answers with the script applied to the messages', async () => {
    const chat = new FakeChatModel((messages) => `echo: ${messages.at(-1)?.content}`);
    const messages: ChatMessage[] = [
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hi' },
    ];
    await expect(chat.complete(messages)).resolves.toBe('echo: hi');
  });
});

describe('FakeParser', () => {
  it('returns its fixture pages whatever the file', async () => {
    const pages: ParsedPage[] = [
      { page: 1, markdown: '# Title' },
      { page: 2, markdown: 'body' },
    ];
    const parser: DocumentParser = new FakeParser(pages);
    await expect(parser.parse(Buffer.from('x'), 'application/pdf', 'a.pdf')).resolves.toEqual({
      pages,
      warnings: [],
    });
  });

  it('returns the warnings it was given', async () => {
    const pages: ParsedPage[] = [{ page: 1, markdown: 'body' }];
    const parser: DocumentParser = new FakeParser(pages, ['tables_degraded']);
    await expect(parser.parse(Buffer.from('x'), 'application/pdf', 'a.pdf')).resolves.toEqual({
      pages,
      warnings: ['tables_degraded'],
    });
  });
});

describe('FakeChunker', () => {
  it('makes one chunk per page with consecutive ordinals', () => {
    const chunks = new FakeChunker().chunk([
      { page: 1, markdown: 'one' },
      { page: 2, markdown: 'two' },
    ]);
    expect(chunks).toEqual([
      { page: 1, isTable: false, ordinal: 0, text: 'one' },
      { page: 2, isTable: false, ordinal: 1, text: 'two' },
    ]);
  });
});
