import type { Chunker, ChunkDraft, ParsedPage } from '../interfaces';

/** Test chunker: one chunk per page, so no table is ever split. */
export class FakeChunker implements Chunker {
  chunk(pages: ParsedPage[]): ChunkDraft[] {
    return pages.map((page, ordinal) => ({
      page: page.page,
      isTable: false,
      ordinal,
      text: page.markdown,
    }));
  }
}
