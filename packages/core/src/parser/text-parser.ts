import { resolveMime } from '@askmydoc/shared';
import type { DocumentParser, ParsedDocument } from '../interfaces';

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

/**
 * The file is not valid UTF-8 text (binary, or another encoding such as UTF-16). A NUL
 * character counts too: Postgres text columns reject it, which would otherwise fail later
 * as a retryable error instead of here as a permanent one.
 */
export class UnreadableFileError extends ParserError {
  override name = 'UnreadableFileError';
  constructor() {
    super('could not read file');
  }
}

/** Parses `text/plain` uploads: the whole file, decoded as UTF-8, becomes page 1. */
export class TextParser implements DocumentParser {
  async parse(file: Buffer, mime: string, filename: string): Promise<ParsedDocument> {
    if (resolveMime(mime, filename) !== 'text/plain') throw new UnsupportedTypeError();
    const text = decodeUtf8(file);
    if (text.trim() === '') throw new EmptyDocumentError();
    return { pages: [{ page: 1, markdown: text }], warnings: [] };
  }
}

function decodeUtf8(file: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    throw new UnreadableFileError();
  }
  if (text.includes('\u0000')) throw new UnreadableFileError();
  return text;
}
