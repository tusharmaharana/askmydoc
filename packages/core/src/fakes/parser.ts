import type { DocumentParser, ParsedDocument, ParsedPage, VersionWarning } from '../interfaces';

/** Test parser that returns the same fixture pages and warnings for any file. */
export class FakeParser implements DocumentParser {
  constructor(
    private readonly pages: ParsedPage[],
    private readonly warnings: VersionWarning[] = [],
  ) {}

  async parse(): Promise<ParsedDocument> {
    return { pages: this.pages.map((page) => ({ ...page })), warnings: [...this.warnings] };
  }
}
