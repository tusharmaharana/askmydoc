import { resolveMime } from '@askmydoc/shared';
import type { DocumentParser, ParsedPage } from '../interfaces';

/**
 * A file that can never be parsed, however often it is retried. The processing job marks the
 * version failed at once. Messages are fixed strings: they are stored on the version, so they
 * must never include the file's name or text.
 */
export class ParserError extends Error {
  override name = 'ParserError';
}

/** The upload's resolved mime is not one this parser reads. */
export class UnsupportedTypeError extends ParserError {
  override name = 'UnsupportedTypeError';
  constructor() {
    super('unsupported file type');
  }
}

/** The file decodes to no text, or only whitespace. */
export class EmptyDocumentError extends ParserError {
  override name = 'EmptyDocumentError';
  constructor() {
    super('file has no text');
  }
}

/** Parses `text/plain` uploads: the whole file, decoded as UTF-8, becomes page 1. */
export class TextParser implements DocumentParser {
  async parse(file: Buffer, mime: string, filename: string): Promise<ParsedPage[]> {
    if (resolveMime(mime, filename) !== 'text/plain') throw new UnsupportedTypeError();
    const text = new TextDecoder('utf-8').decode(file);
    if (text.trim() === '') throw new EmptyDocumentError();
    return [{ page: 1, markdown: text }];
  }
}
