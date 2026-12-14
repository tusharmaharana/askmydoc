import { describe, expect, it } from 'vitest';
import {
  EmptyDocumentError,
  ParserError,
  TextParser,
  UnreadableFileError,
  UnsupportedTypeError,
  type DocumentParser,
} from '@askmydoc/core';

const parser: DocumentParser = new TextParser();

describe('TextParser', () => {
  it('decodes UTF-8 text into a single page numbered 1', async () => {
    const text = 'Héllo wörld — 你好\n\nSecond paragraph.';
    const parsed = await parser.parse(Buffer.from(text, 'utf8'), 'text/plain', 'notes.txt');
    expect(parsed).toEqual({ pages: [{ page: 1, markdown: text }], warnings: [] });
  });

  it('drops a UTF-8 byte order mark', async () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello', 'utf8')]);
    const { pages } = await parser.parse(buf, 'text/plain', 'notes.txt');
    expect(pages).toEqual([{ page: 1, markdown: 'hello' }]);
  });

  it('accepts a mime with parameters, or an empty mime with a .txt filename', async () => {
    const buf = Buffer.from('hello', 'utf8');
    for (const [mime, filename] of [
      ['text/plain; charset=utf-8', 'a'],
      ['', 'a.TXT'],
      ['application/octet-stream', 'a.txt'],
    ] as const) {
      expect((await parser.parse(buf, mime, filename)).pages).toHaveLength(1);
    }
  });

  it.each([
    ['application/pdf', 'report.pdf'],
    ['text/markdown', 'notes.md'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx'],
    ['', 'no-extension'],
    ['image/png', 'photo.png'],
  ])('rejects resolved mime of %s (%s) with UnsupportedTypeError', async (mime, filename) => {
    const err = await parser.parse(Buffer.from('hello'), mime, filename).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnsupportedTypeError);
    expect(err).toBeInstanceOf(ParserError);
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', ' \n\t\r\n  '],
    ['BOM-only', '\ufeff'],
  ])('rejects %s text with EmptyDocumentError', async (_label, text) => {
    const err = await parser
      .parse(Buffer.from(text, 'utf8'), 'text/plain', 'a.txt')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmptyDocumentError);
    expect(err).toBeInstanceOf(ParserError);
  });

  it.each([
    ['invalid UTF-8 bytes', Buffer.from([0x68, 0x69, 0xc3, 0x28, 0xff, 0xfe])],
    [
      'UTF-16LE with a BOM',
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello', 'utf16le')]),
    ],
    ['UTF-16LE without a BOM', Buffer.from('hello', 'utf16le')],
    ['text with a NUL byte', Buffer.from('hello\u0000world', 'utf8')],
  ])('rejects %s with UnreadableFileError', async (_label, buf) => {
    const err = await parser.parse(buf, 'text/plain', 'a.txt').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnreadableFileError);
    expect(err).toBeInstanceOf(ParserError);
    expect((err as Error).message).toBe('could not read file');
  });

  it('keeps error messages generic, never echoing the file or its text', async () => {
    const secret = 'top-secret-contents';
    const errors = await Promise.all([
      parser.parse(Buffer.from(secret), 'application/pdf', `${secret}.pdf`).catch((e: Error) => e),
      parser.parse(Buffer.from('   '), 'text/plain', `${secret}.txt`).catch((e: Error) => e),
    ]);
    for (const err of errors) {
      expect(err).toBeInstanceOf(ParserError);
      expect((err as Error).message).not.toContain(secret);
    }
  });
});
