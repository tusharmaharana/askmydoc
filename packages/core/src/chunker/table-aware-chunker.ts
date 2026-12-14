import type { Chunker, ChunkDraft, ParsedPage } from '../interfaces';
import { splitPage } from './simple-chunker';
import { splitBlocks, type Block } from './tables';

function tableText(block: Extract<Block, { kind: 'table' }>): string {
  const table = [block.header, block.delimiter, ...block.rows].join('\n');
  return block.prefix.length > 0 ? `${block.prefix}\n\n${table}` : table;
}

/**
 * Markdown chunker: prose is split exactly as {@link SimpleChunker} splits it (a page with no
 * table chunks identically), and each GFM table becomes one `isTable: true` chunk, never
 * split or overlapped, prefixed with its nearest heading and the paragraph before it.
 * Chunking is per page, so a table that crosses a page break (LlamaParse returns it as two
 * tables on two pages) becomes two table chunks, each on its own page.
 */
export class TableAwareChunker implements Chunker {
  chunk(pages: ParsedPage[]): ChunkDraft[] {
    let ordinal = 0;
    return pages.flatMap((page) =>
      splitBlocks(page.markdown).flatMap((block) => {
        const texts = block.kind === 'table' ? [tableText(block)] : splitPage(block.text);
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
