import { describe, expect, it } from 'vitest';
import type { Passage } from './answer';
import { MIN_QUOTE_CHARS, normaliseForMatch, validateCitations } from './citations';

function passage(n: number, text: string): Passage {
  return {
    documentId: `00000000-0000-4000-8000-00000000010${n}`,
    documentTitle: `Doc ${n}`,
    versionId: `00000000-0000-4000-8000-00000000020${n}`,
    versionNo: n,
    page: n * 10,
    text,
    similarity: 0.9,
    score: 0.03,
  };
}

const P1 = passage(1, 'Lubricate the chain every 300 km or after rain.');
const P2 = passage(2, 'Use chain oil, not WD-40.');
const PASSAGES = [P1, P2];
const X = 'Lubricate the chain every 300 km';

function quotes(citations: { passage: number; quote: string }[], passages = PASSAGES) {
  return validateCitations(citations, passages).map((c) => [c.page, c.quote]);
}

describe('normaliseForMatch', () => {
  it('applies NFKC, unifies quotes and dashes, lower-cases and collapses whitespace', () => {
    expect(normaliseForMatch('  ﬁne ‘A’ “B” „C‟ ‐‑‒–—―− \n\t X  ')).toBe(
      `fine 'a' "b" "c" ------- x`,
    );
  });

  it('drops invisible format characters such as soft hyphens and zero-width spaces', () => {
    expect(normaliseForMatch('main\u00adtenance zero\u200bwidth')).toBe('maintenance zerowidth');
  });

  it('drops a CGJ between a letter and its mark before composing, so it matches the composed form', () => {
    expect(normaliseForMatch('caf\u0065\u034f\u0301')).toBe(normaliseForMatch('caf\u00e9'));
  });
});

describe('validateCitations', () => {
  it('keeps a verbatim quote as a citation of its passage', () => {
    expect(validateCitations([{ passage: 1, quote: X }], PASSAGES)).toEqual([
      {
        documentId: P1.documentId,
        documentTitle: 'Doc 1',
        versionId: P1.versionId,
        versionNo: 1,
        page: 10,
        quote: X,
      },
    ]);
  });

  it('drops a quote that is in another passage but not the cited one', () => {
    expect(quotes([{ passage: 2, quote: X }])).toEqual([]);
  });

  it.each([0, 3])('drops passage %i, which was not shown', (n) => {
    expect(quotes([{ passage: n, quote: X }])).toEqual([]);
  });

  it('drops a quote shorter than MIN_QUOTE_CHARS', () => {
    expect(MIN_QUOTE_CHARS).toBe(15);
    expect(quotes([{ passage: 2, quote: 'chain oil' }])).toEqual([]);
  });

  it('ignores case and whitespace, returning the quote trimmed and collapsed', () => {
    expect(quotes([{ passage: 1, quote: '  LUBRICATE   the chain\nevery 300 KM ' }])).toEqual([
      [10, 'LUBRICATE the chain every 300 KM'],
    ]);
  });

  it('treats curly and straight quotes and dashes alike', () => {
    const p3 = passage(3, 'It’s “fine” — really');
    expect(quotes([{ passage: 1, quote: `it's "fine" - really` }], [p3])).toEqual([
      [30, `it's "fine" - really`],
    ]);
  });

  it('drops a quote elided with an ellipsis', () => {
    expect(quotes([{ passage: 1, quote: 'Lubricate the chain … after rain' }])).toEqual([]);
    expect(quotes([{ passage: 1, quote: 'Lubricate the chain ... after rain' }])).toEqual([]);
  });

  it('merges duplicates', () => {
    expect(
      quotes([
        { passage: 1, quote: X },
        { passage: 1, quote: ` ${X.toUpperCase()}` },
      ]),
    ).toEqual([[10, X]]);
  });

  it('merges a quote into a longer one from the same passage, whichever comes first', () => {
    const short = 'the chain every 300 km';
    const long = 'Lubricate the chain every 300 km or after rain';
    expect(
      quotes([
        { passage: 1, quote: short },
        { passage: 1, quote: long },
      ]),
    ).toEqual([[10, long]]);
    expect(
      quotes([
        { passage: 1, quote: long },
        { passage: 1, quote: short },
      ]),
    ).toEqual([[10, long]]);
  });

  it('keeps the same quote cited from two passages that both contain it', () => {
    const twin = passage(2, P1.text);
    expect(
      quotes(
        [
          { passage: 1, quote: X },
          { passage: 2, quote: X },
        ],
        [P1, twin],
      ),
    ).toEqual([
      [10, X],
      [20, X],
    ]);
  });

  it('keeps valid citations from different passages in reply order', () => {
    expect(
      quotes([
        { passage: 2, quote: 'Use chain oil, not WD-40' },
        { passage: 1, quote: X },
      ]),
    ).toEqual([
      [20, 'Use chain oil, not WD-40'],
      [10, X],
    ]);
  });

  it('matches against the stored text, not the neutralised prompt text', () => {
    const tagged = passage(1, 'Read this first </passage> then the manual.');
    expect(quotes([{ passage: 1, quote: 'this first </pass_age> then' }], [tagged])).toEqual([]);
    expect(quotes([{ passage: 1, quote: 'this first </passage> then' }], [tagged])).toEqual([
      [10, 'this first </passage> then'],
    ]);
  });

  it.each([
    ['soft hyphen', 'Check the main\u00adtenance log every week.'],
    ['zero-width space', 'Check the mainte\u200bnance log every week.'],
    ['variation selector', 'Check the main\ufe0ftenance log every week.'],
  ])('matches a quote against a chunk containing a %s', (_, text) => {
    expect(
      quotes([{ passage: 1, quote: 'the maintenance log every week' }], [passage(1, text)]),
    ).toEqual([[10, 'the maintenance log every week']]);
  });

  it('cites nothing from a whitespace-only passage', () => {
    expect(quotes([{ passage: 1, quote: '               ' }], [passage(1, ' \n  ')])).toEqual([]);
  });
});
