import { resolveMime } from '@askmydoc/shared';
import type { DocumentParser, ParsedDocument } from '../interfaces';
import { EmptyDocumentError, UnreadableFileError, UnsupportedTypeError } from './errors';

export {
  EmptyDocumentError,
  ParserError,
  UnreadableFileError,
  UnsupportedTypeError,
} from './errors';

const TEXT_MIMES: ReadonlySet<string> = new Set(['text/plain', 'text/markdown']);

/**
 * Parses `text/plain` and `text/markdown` uploads: the whole file, decoded as UTF-8, becomes
 * page 1, unchanged.
 */
export class TextParser implements DocumentParser {
  async parse(file: Buffer, mime: string, filename: string): Promise<ParsedDocument> {
    const resolved = resolveMime(mime, filename);
    if (resolved === null || !TEXT_MIMES.has(resolved)) throw new UnsupportedTypeError();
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
  if (text.includes('\u0000') || looksLikeBomlessUtf16(file)) {
    throw new UnreadableFileError();
  }
  return text;
}

// BOM-less UTF-16 CJK text can be byte-for-byte valid ASCII (中 is 2D 4E, "-N"), so the UTF-8
// check alone accepts it as garbage. Any ASCII character, space or newline in UTF-16 carries a
// NUL byte, which is already rejected, so what slips through is CJK with no ASCII at all: every
// high byte is a CJK lead (0x30 and up), never ASCII whitespace. Low bytes can be whitespace
// (不 is 0D 4E, 上 is 0A 4E), so whitespace only counts at high-byte offsets. Real ASCII prose
// has spaces at both parities, so it fails that test in either byte order. The length floor
// spares short single-word files, whose bytes can be identical to a few CJK characters.
const MIN_UTF16_SUSPECT_BYTES = 64;
const MIN_CJK_SHARE = 0.9;

type ByteOrder = 'le' | 'be';

function looksLikeBomlessUtf16(file: Buffer): boolean {
  if (file.length < MIN_UTF16_SUSPECT_BYTES || file.length % 2 !== 0) return false;
  if (!file.every((byte) => byte < 0x80)) return false;
  return looksLikeCjkIn(file, 'le') || looksLikeCjkIn(file, 'be');
}

function looksLikeCjkIn(file: Buffer, order: ByteOrder): boolean {
  const highByteOffset = order === 'le' ? 1 : 0;
  for (let i = highByteOffset; i < file.length; i += 2) {
    if (isAsciiWhitespace(file[i]!)) return false;
  }
  return cjkShare(file, order) >= MIN_CJK_SHARE;
}

function isAsciiWhitespace(byte: number): boolean {
  return byte === 0x20 || (byte >= 0x09 && byte <= 0x0d);
}

function cjkShare(file: Buffer, order: ByteOrder): number {
  let cjk = 0;
  for (let i = 0; i < file.length; i += 2) {
    const unit = order === 'le' ? file.readUInt16LE(i) : file.readUInt16BE(i);
    if (isCjkCodeUnit(unit)) cjk++;
  }
  return cjk / (file.length / 2);
}

// CJK symbols, kana, Bopomofo, Hangul compatibility, Extension A and Unified Ideographs;
// Hangul syllables; compatibility ideographs.
function isCjkCodeUnit(unit: number): boolean {
  return (
    (unit >= 0x3000 && unit <= 0x9fff) ||
    (unit >= 0xac00 && unit <= 0xd7a3) ||
    (unit >= 0xf900 && unit <= 0xfaff)
  );
}
