import type { Chunker, ChunkDraft, ParsedPage } from '../interfaces';
import { CHUNK_CHARS, splitPage } from './simple-chunker';
import { splitBlocks, type Block } from './tables';

type TableBlock = Extract<Block, { kind: 'table' }>;

function tableText(block: TableBlock, rows: string[]): string {
  const table = [block.header, block.delimiter, ...rows].join('\n');
  return block.prefix.length > 0 ? `${block.prefix}\n\n${table}` : table;
}

function tableParts(block: TableBlock): string[] {
  const headLength = tableText(block, []).length;
  const parts: string[] = [];
  let rows: string[] = [];
  let length = headLength;
  for (const row of block.rows) {
    // A row that does not fit even alone still goes out whole: a valid table outranks the size.
    if (rows.length > 0 && length + 1 + row.length > CHUNK_CHARS) {
      parts.push(tableText(block, rows));
      rows = [];
      length = headLength;
    }
    rows.push(row);
    length += 1 + row.length;
  }
  if (rows.length > 0 || parts.length === 0) parts.push(tableText(block, rows));
  return parts;
}

/**
 * Markdown chunker: prose is split exactly as {@link SimpleChunker} splits it (a page with no
 * table chunks identically), and each GFM table becomes `isTable: true` chunks, never
 * overlapped, prefixed with its nearest heading and the paragraph before it. A table longer
 * than {@link CHUNK_CHARS} is split by whole rows into parts that each repeat the prefix,
 * header and delimiter.
 * Chunking is per page, so a table that crosses a page break (LlamaParse returns it as two
 * tables on two pages) becomes two table chunks, each on its own page.
 */
export class TableAwareChunker implements Chunker {
  chunk(pages: ParsedPage[]): ChunkDraft[] {
    let ordinal = 0;
    return pages.flatMap((page) =>
      splitBlocks(page.markdown).flatMap((block) => {
        const texts = block.kind === 'table' ? tableParts(block) : splitPage(block.text);
        return texts.map((text) => ({
          page: page.page,
          isTable: block.kind === 'table',
          ordinal: ordinal++,
          text,
        }));
      }),
    );
  }
}
