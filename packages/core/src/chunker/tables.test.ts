import { describe, expect, it } from 'vitest';
import { splitBlocks, type Block } from './tables';

const TABLE = ['| Item | Cost |', '|:--|--:|', '| Rent | 900 |', '| Food | 300 |'];

type TableBlock = Extract<Block, { kind: 'table' }>;

function tables(blocks: Block[]): TableBlock[] {
  return blocks.filter((b): b is TableBlock => b.kind === 'table');
}

describe('splitBlocks', () => {
  it('detects a GFM table with its header, delimiter and rows', () => {
    const blocks = splitBlocks(['Intro.', '', ...TABLE, '', 'After.'].join('\n'));
    expect(blocks).toEqual([
      { kind: 'prose', text: 'Intro.\n' },
      {
        kind: 'table',
        prefix: 'Intro.',
        header: '| Item | Cost |',
        delimiter: '|:--|--:|',
        rows: ['| Rent | 900 |', '| Food | 300 |'],
      },
      { kind: 'prose', text: '\nAfter.' },
    ]);
  });

  it('returns a page with no table as one prose block, byte for byte', () => {
    const markdown = 'Line one.\r\n\r\nUse a | b here.\n';
    expect(splitBlocks(markdown)).toEqual([{ kind: 'prose', text: markdown }]);
  });

  it('returns no blocks for a blank page', () => {
    expect(splitBlocks('  \n\n ')).toEqual([]);
  });

  it('treats pipes in prose as prose', () => {
    const markdown = 'Choose a | b | c.\nThen x | y.';
    expect(tables(splitBlocks(markdown))).toEqual([]);
  });

  it('never detects a table inside a ``` or ~~~ fence', () => {
    for (const fence of ['```', '~~~']) {
      const markdown = [fence, ...TABLE, fence, 'Done.'].join('\n');
      expect(tables(splitBlocks(markdown))).toEqual([]);
    }
  });

  it('treats a header line without a delimiter line as prose', () => {
    const markdown = ['| Item | Cost |', '| Rent | 900 |'].join('\n');
    expect(tables(splitBlocks(markdown))).toEqual([]);
  });

  it('detects a table in CRLF input', () => {
    const [table] = tables(splitBlocks(['Costs:', ...TABLE, 'After.'].join('\r\n')));
    expect(table).toMatchObject({
      header: '| Item | Cost |',
      delimiter: '|:--|--:|',
      rows: ['| Rent | 900 |', '| Food | 300 |'],
    });
  });

  it('keeps rows without a trailing pipe and cells with escaped pipes as rows', () => {
    const markdown = [...TABLE.slice(0, 2), '| Rent | 900', '| a \\| b | 5 |', 'After.'].join('\n');
    const [table] = tables(splitBlocks(markdown));
    expect(table).toMatchObject({ rows: ['| Rent | 900', '| a \\| b | 5 |'] });
  });

  it('splits two tables separated by a blank line into two blocks', () => {
    const blocks = splitBlocks([...TABLE, '', ...TABLE].join('\n'));
    expect(tables(blocks)).toHaveLength(2);
    expect(blocks.filter((b) => b.kind === 'prose')).toEqual([]);
  });

  it('gives a table first on the page an empty prefix', () => {
    const [table] = tables(splitBlocks(TABLE.join('\n')));
    expect(table).toMatchObject({ prefix: '' });
  });

  it('prefixes the nearest heading and the paragraph directly before the table', () => {
    const markdown = [
      '# Budget',
      '',
      '## Monthly costs',
      '',
      'Older text.',
      '',
      'Costs for March:',
      '',
      ...TABLE,
    ].join('\n');
    const [table] = tables(splitBlocks(markdown));
    expect(table).toMatchObject({ prefix: '## Monthly costs\n\nCosts for March:' });
  });

  it('uses the heading only when the paragraph is over 300 characters', () => {
    const paragraph = 'x'.repeat(301);
    const [table] = tables(splitBlocks(['## Costs', '', paragraph, '', ...TABLE].join('\n')));
    expect(table).toMatchObject({ prefix: '## Costs' });
  });

  it('keeps a paragraph of exactly 300 characters', () => {
    const paragraph = 'x'.repeat(300);
    const [table] = tables(splitBlocks([paragraph, ...TABLE].join('\n')));
    expect(table).toMatchObject({ prefix: paragraph });
  });

  it('caps the prefix at 400 characters', () => {
    const heading = `## ${'h'.repeat(200)}`;
    const paragraph = 'p'.repeat(250);
    const [withParagraph] = tables(splitBlocks([heading, paragraph, ...TABLE].join('\n')));
    expect(withParagraph!.prefix.length).toBeLessThanOrEqual(400);

    const longHeading = `# ${'h'.repeat(500)}`;
    const [headingOnly] = tables(splitBlocks([longHeading, ...TABLE].join('\n')));
    expect(headingOnly!.prefix.length).toBe(400);
  });

  it('does not use a paragraph from before an earlier table', () => {
    const markdown = ['## Costs', 'Intro.', ...TABLE, '', ...TABLE].join('\n');
    const [, second] = tables(splitBlocks(markdown));
    expect(second).toMatchObject({ prefix: '## Costs' });
  });

  it('ignores a heading inside a fence', () => {
    const markdown = ['```', '# not a heading', '```', '', ...TABLE].join('\n');
    const [table] = tables(splitBlocks(markdown));
    expect(table).toMatchObject({ prefix: '' });
  });
});
