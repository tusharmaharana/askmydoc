import { resolveMime } from '@askmydoc/shared';
import type { DocumentParser, ParsedDocument } from '../interfaces';
import { EmptyDocumentError, UnreadableFileError, UnsupportedTypeError } from './errors';
import { LlamaParseError, LlamaParseParser, type LlamaParseOptions } from './llamaparse-parser';
import { PdfTextParser } from './pdf-text-parser';
import { TextParser } from './text-parser';

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEXT_MIMES: ReadonlySet<string> = new Set(['text/plain', 'text/markdown']);

/**
 * The parser the pipeline uses. Routes by resolved type: TXT and MD as text; PDF and DOCX through
 * LlamaParse when `llamaParse` is given. A PDF falls back to local text (`tables_degraded`) when
 * LlamaParse is absent or fails; DOCX has no local reader, so without a key it is unsupported, a
 * retryable LlamaParse failure is rethrown for the queue to retry, and any other is permanent.
 */
export function createParser(opts: { llamaParse?: LlamaParseOptions }): DocumentParser {
  return new RoutingParser(
    opts.llamaParse ? new LlamaParseParser(opts.llamaParse) : undefined,
    opts.llamaParse?.log ?? console.log,
  );
}

class RoutingParser implements DocumentParser {
  private readonly text = new TextParser();
  private readonly pdfText = new PdfTextParser();

  constructor(
    private readonly llamaParse: LlamaParseParser | undefined,
    private readonly log: (line: string) => void,
  ) {}

  async parse(file: Buffer, mime: string, filename: string): Promise<ParsedDocument> {
    const resolved = resolveMime(mime, filename);
    if (resolved !== null && TEXT_MIMES.has(resolved)) return this.text.parse(file, mime, filename);
    if (resolved === PDF) return this.parsePdf(file, filename);
    if (resolved === DOCX && this.llamaParse) {
      return this.parseDocx(this.llamaParse, file, filename);
    }
    throw new UnsupportedTypeError();
  }

  private async parsePdf(file: Buffer, filename: string): Promise<ParsedDocument> {
    if (this.llamaParse) {
      try {
        const pages = await this.llamaParse.parse(file, PDF, filename);
        // A reported success with no text is treated as a failure (user's decision): the local
        // text layer may still hold what LlamaParse missed.
        if (pages.length > 0) return { pages, warnings: [] };
        this.log('llamaparse returned no text; PDF read locally');
      } catch (error) {
        if (!(error instanceof LlamaParseError)) throw error;
        // Without this line a broken LlamaParse integration is invisible: every PDF still reads.
        this.log(`llamaparse failed (${error.kind}: ${error.message}); PDF read locally`);
      }
    }
    return this.pdfText.parse(file);
  }

  private async parseDocx(
    llamaParse: LlamaParseParser,
    file: Buffer,
    filename: string,
  ): Promise<ParsedDocument> {
    let pages;
    try {
      pages = await llamaParse.parse(file, DOCX, filename);
    } catch (error) {
      if (error instanceof LlamaParseError && error.kind === 'rejected') {
        throw new UnreadableFileError();
      }
      throw error;
    }
    if (pages.length === 0) throw new EmptyDocumentError();
    return { pages, warnings: [] };
  }
}
