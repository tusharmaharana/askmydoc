import { extractText } from 'unpdf';
import type { ParsedDocument, ParsedPage } from '../interfaces';
import { EmptyDocumentError, UnreadableFileError } from './errors';
import { stripNul } from './strip-nul';

export type PageTextExtractor = (file: Buffer) => Promise<string[]>;

/**
 * Reads a PDF's text locally, one page at a time, when LlamaParse is not available or fails.
 * Table structure is lost, so every result carries `tables_degraded`.
 */
export class PdfTextParser {
  constructor(private readonly extract: PageTextExtractor = extractPageText) {}

  async parse(file: Buffer): Promise<ParsedDocument> {
    let texts: string[];
    try {
      texts = await this.extract(file);
    } catch {
      throw new UnreadableFileError();
    }
    const pages: ParsedPage[] = texts
      .map((text, index) => ({ page: index + 1, markdown: stripNul(text) }))
      .filter((page) => page.markdown.trim() !== '');
    if (pages.length === 0) throw new EmptyDocumentError();
    return { pages, warnings: ['tables_degraded'] };
  }
}

async function extractPageText(file: Buffer): Promise<string[]> {
  // pdf.js takes ownership of the bytes it is given and detaches them, so it gets a copy
  // rather than a view over the caller's buffer. Given bytes, unpdf destroys the document itself.
  const { text } = await extractText(new Uint8Array(file));
  return text;
}
