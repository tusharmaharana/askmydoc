import { describe, expect, it } from 'vitest';
import type { ParsedPage } from '../interfaces';
import { CHUNK_CHARS, SimpleChunker } from './simple-chunker';
import { TableAwareChunker } from './table-aware-chunker';

const chunker = new TableAwareChunker();
const DELIMITER = '|:--|--:|';
const TABLE = ['| Item | Cost |', DELIMITER, '| Rent | 900 |', '| Food | 300 |'].join('\n');

function words(count: number, prefix = 'w'): string {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ');
}

describe('TableAwareChunker', () => {
  it('chunks pages with no table exactly like SimpleChunker', () => {
    const pages: ParsedPage[] = [
      { page: 1, markdown: words(2000) },
      { page: 2, markdown: 'Short page. Uses a | b in prose.' },
      { page: 3, markdown: `${words(300, 'a')}.\r\n\r\n${words(900, 'b')}` },
      { page: 5, markdown: '   \n' },
      { page: 6, markdown: `\`\`\`\n${TABLE}\n\`\`\`\n${words(1200, 'c')}` },
    ];
    expect(chunker.chunk(pages)).toEqual(new SimpleChunker().chunk(pages));
  });

  it('emits prose, one whole table chunk with its prefix, then prose', () => {
    const markdown = `## Costs\n\nMarch spending:\n\n${TABLE}\n\nTotals are monthly.`;
    expect(chunker.chunk([{ page: 2, markdown }])).toEqual([
      { page: 2, isTable: false, ordinal: 0, text: '## Costs\n\nMarch spending:' },
      { page: 2, isTable: true, ordinal: 1, text: `## Costs\n\nMarch spending:\n\n${TABLE}` },
      { page: 2, isTable: false, ordinal: 2, text: 'Totals are monthly.' },
    ]);
  });

  it('uses the table alone when nothing precedes it', () => {
    expect(chunker.chunk([{ page: 1, markdown: TABLE }])).toEqual([
      { page: 1, isTable: true, ordinal: 0, text: TABLE },
    ]);
  });

  it('never puts the delimiter line in a prose chunk', () => {
    const markdown = `${words(1500)}\n\n${TABLE}\n\n${words(1500, 'z')}`;
    const drafts = chunker.chunk([{ page: 1, markdown }]);
    expect(drafts.filter((d) => d.isTable)).toHaveLength(1);
    for (const draft of drafts.filter((d) => !d.isTable)) {
      expect(draft.text).not.toContain(DELIMITER);
    }
  });

  it('numbers chunks contiguously across pages and keeps each on its page', () => {
    const drafts = chunker.chunk([
      { page: 1, markdown: `Intro.\n\n${TABLE}\n\n${words(1000)}` },
      { page: 2, markdown: TABLE },
      { page: 4, markdown: `Before.\n\n${TABLE}\n\nAfter.` },
    ]);
    expect(drafts.map((d) => d.ordinal)).toEqual(drafts.map((_, i) => i));
    expect(drafts.map((d) => [d.page, d.isTable])).toEqual([
      [1, false],
      [1, true],
      [1, false],
      [1, false],
      [2, true],
      [4, false],
      [4, true],
      [4, false],
    ]);
  });

  describe('oversized tables', () => {
    const PREFIX = '## Ledger\n\nAll transactions this year:';
    const HEADER = '| Date | Payee | Amount |';
    const LEDGER_DELIMITER = '|---|---|--:|';
    const HEAD = `${PREFIX}\n\n${HEADER}\n${LEDGER_DELIMITER}\n`;

    function partRows(text: string): string[] {
      expect(text.startsWith(HEAD)).toBe(true);
      return text.slice(HEAD.length).split('\n');
    }

    it('splits by whole rows, repeating prefix, header and delimiter in every part', () => {
      const rows = Array.from(
        { length: 200 },
        (_, i) => `| 2026-01-${String(i).padStart(3, '0')} | Payee ${i} | ${i}.00 |`,
      );
      const markdown = `${PREFIX}\n\n${[HEADER, LEDGER_DELIMITER, ...rows].join('\n')}`;
      const tables = chunker.chunk([{ page: 3, markdown }]).filter((d) => d.isTable);

      expect(tables.length).toBeGreaterThan(1);
      for (const part of tables) {
        expect(part.text.length).toBeLessThanOrEqual(CHUNK_CHARS);
        expect(part.page).toBe(3);
      }
      expect(tables.flatMap((part) => partRows(part.text))).toEqual(rows);
    });

    it('keeps a row too long for any part whole in its own part, with the header', () => {
      const giant = `| 2026-02-01 | ${'x'.repeat(5000)} | 1.00 |`;
      const before = '| 2026-01-31 | Shop | 2.00 |';
      const after = '| 2026-02-02 | Cafe | 3.00 |';
      const markdown = `${PREFIX}\n\n${[HEADER, LEDGER_DELIMITER, before, giant, after].join('\n')}`;
      const drafts = chunker.chunk([{ page: 1, markdown }]);
      const tables = drafts.filter((d) => d.isTable);

      expect(tables.map((part) => partRows(part.text))).toEqual([[before], [giant], [after]]);
      expect(tables[1]!.text.length).toBeGreaterThan(CHUNK_CHARS);
      expect(drafts.map((d) => d.ordinal)).toEqual(drafts.map((_, i) => i));
    });
  });
});
