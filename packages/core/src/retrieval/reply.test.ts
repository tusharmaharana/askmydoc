import { describe, expect, it } from 'vitest';
import { MAX_CITATIONS, parseReply } from './reply';

describe('parseReply', () => {
  it.each([
    ['not JSON', 'not json'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a non-string answer', JSON.stringify({ answer: 1, citations: [] })],
    ['missing citations', JSON.stringify({ answer: 'a' })],
    ['citations as an object', JSON.stringify({ answer: 'a', citations: {} })],
    [
      'a string passage',
      JSON.stringify({ answer: 'a', citations: [{ passage: '2', quote: 'x' }] }),
    ],
    [
      'a fractional passage',
      JSON.stringify({ answer: 'a', citations: [{ passage: 2.5, quote: 'x' }] }),
    ],
    ['a citation without a quote', JSON.stringify({ answer: 'a', citations: [{ passage: 2 }] })],
    ['a null citation', JSON.stringify({ answer: 'a', citations: [null] })],
    ['a non-string quote', JSON.stringify({ answer: 'a', citations: [{ passage: 1, quote: 3 }] })],
  ])('rejects %s', (_, reply) => {
    expect(parseReply(reply)).toBe('invalid');
  });

  it('trims the answer and keeps only the first five citations', () => {
    expect(MAX_CITATIONS).toBe(5);
    const citations = Array.from({ length: 7 }, (_, i) => ({ passage: i + 1, quote: `q${i}` }));
    expect(parseReply(JSON.stringify({ answer: ' A ', citations }))).toEqual({
      answer: 'A',
      citations: citations.slice(0, 5),
    });
  });

  it('ignores citations past the fifth, even malformed ones', () => {
    const citations = [...Array.from({ length: 5 }, () => ({ passage: 1, quote: 'q' })), 'junk'];
    expect(parseReply(JSON.stringify({ answer: 'a', citations }))).toEqual({
      answer: 'a',
      citations: citations.slice(0, 5),
    });
  });

  it('accepts an integral float passage such as 2.0', () => {
    expect(parseReply('{"answer": "a", "citations": [{"passage": 2.0, "quote": "x"}]}')).toEqual({
      answer: 'a',
      citations: [{ passage: 2, quote: 'x' }],
    });
  });

  it('passes an empty reply through for the caller to refuse', () => {
    expect(parseReply(JSON.stringify({ answer: '', citations: [] }))).toEqual({
      answer: '',
      citations: [],
    });
  });

  it('keeps only passage and quote from each citation', () => {
    const reply = JSON.stringify({
      answer: 'a',
      citations: [{ passage: 1, quote: 'x', extra: true }],
    });
    expect(parseReply(reply)).toEqual({ answer: 'a', citations: [{ passage: 1, quote: 'x' }] });
  });
});
