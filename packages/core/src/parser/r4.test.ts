import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createChunker } from '../chunker/create-chunker';
import { startFakeLlamaParse } from './fake-llamaparse-server';
import { LlamaParseParser } from './llamaparse-parser';

// R4 from the recorded LlamaParse reply to chunks: every table stays whole in one chunk, and
// each chunk keeps the page its text came from.

const recording: unknown = JSON.parse(
  readFileSync(new URL('./__fixtures__/llamaparse-household-budget.json', import.meta.url), 'utf8'),
);

const DELIMITER_ROW = /^\|(\s*:?-{3,}:?\s*\|)+$/;

function cellCount(row: string): number {
  return row.replace(/\\\|/g, '').split('|').length - 2;
}

// A table chunk is an optional prefix (heading, short paragraph), then one table to the end:
// header, delimiter, at least one body row, every row closed and as wide as the header.
function tableIn(text: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('|'));
  expect(start).toBeGreaterThanOrEqual(0);
  const [header, delimiter, ...body] = lines.slice(start);
  expect(delimiter).toMatch(DELIMITER_ROW);
  expect(body.length).toBeGreaterThan(0);
  for (const row of [header!, delimiter!, ...body]) {
    expect(row).toMatch(/^\|.*\|$/);
    expect(cellCount(row)).toBe(cellCount(header!));
  }
  return lines.slice(start).join('\n');
}

let closeServer: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
});

async function chunksOfTheBudget() {
  const server = await startFakeLlamaParse({ result: recording });
  closeServer = server.close;
  const parser = new LlamaParseParser({
    apiKey: 'test-key',
    baseUrl: server.baseUrl,
    timeoutMs: 2000,
    pollDelaysMs: [5],
    log: () => {},
  });
  const pages = await parser.parse(Buffer.from('%PDF-1'), 'application/pdf', 'budget.pdf');
  return { pages, chunks: createChunker().chunk(pages) };
}

describe('R4: the household budget through LlamaParse and the chunker', () => {
  it('keeps each of the five tables whole in its own chunk', async () => {
    const { pages, chunks } = await chunksOfTheBudget();
    const tables = chunks.filter((c) => c.isTable);

    expect(tables).toHaveLength(5);
    const sourceTables = pages.flatMap(({ markdown }) =>
      markdown.split(/\n\s*\n/).filter((block) => block.startsWith('|')),
    );
    expect(sourceTables).toHaveLength(5);
    for (const chunk of tables) {
      expect(sourceTables).toContain(tableIn(chunk.text));
    }
  });

  it('puts no table row in a prose chunk', async () => {
    const { chunks } = await chunksOfTheBudget();
    for (const chunk of chunks.filter((c) => !c.isTable)) {
      for (const line of chunk.text.split('\n')) {
        expect(line).not.toMatch(DELIMITER_ROW);
        expect(line.startsWith('|')).toBe(false);
      }
    }
  });

  it.each([
    ['142.8', 1],
    ['287.4', 2],
    ['6,601.89', 3],
  ])('cites the chunk holding %s on page %i', async (value, page) => {
    const { chunks } = await chunksOfTheBudget();
    const holding = chunks.filter((c) => c.text.includes(value));
    expect(holding).not.toHaveLength(0);
    expect(holding.every((c) => c.page === page && c.isTable)).toBe(true);
  });
});
