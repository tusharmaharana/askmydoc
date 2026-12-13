import type { DocumentParser, ParsedPage } from '../interfaces';

/** Test parser that returns the same fixture pages for any file. */
export class FakeParser implements DocumentParser {
  constructor(private readonly pages: ParsedPage[]) {}

  async parse(): Promise<ParsedPage[]> {
    return this.pages.map((page) => ({ ...page }));
  }
}
