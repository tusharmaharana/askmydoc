import { readFileSync } from 'node:fs';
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

const sourdough = readFileSync(
  new URL('../../../../fixtures/sourdough-recipe.md', import.meta.url),
);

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

  it.each(['', 'text/x-markdown', 'text/markdown'])(
    'reads Markdown with mime %j as-is into page 1',
    async (mime) => {
      const parsed = await parser.parse(sourdough, mime, 'sourdough-recipe.md');
      expect(parsed).toEqual({
        pages: [{ page: 1, markdown: sourdough.toString('utf8') }],
        warnings: [],
      });
    },
  );

  it.each([
    ['UTF-16LE all-CJK', Buffer.from('中字'.repeat(50), 'utf16le')],
    ['UTF-16LE all-CJK with a control-char byte', Buffer.from('丁中字乞'.repeat(30), 'utf16le')],
    ['UTF-16BE all-CJK', Buffer.from('中字'.repeat(50), 'utf16le').swap16()],
    ['UTF-16LE CJK with whitespace bytes', Buffer.from('不是中字上'.repeat(20), 'utf16le')],
    [
      'UTF-16BE CJK with whitespace bytes',
      Buffer.from('不是中字上'.repeat(20), 'utf16le').swap16(),
    ],
  ])('rejects BOM-less %s text with UnreadableFileError', async (_label, buf) => {
    const asUtf8 = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    expect(asUtf8).not.toContain('\u0000');

    const err = await parser.parse(buf, 'text/plain', 'a.txt').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnreadableFileError);
  });

  it('reads UTF-8 CJK text without whitespace', async () => {
    const text = '東京都の天気予報です。'.repeat(20);
    const { pages } = await parser.parse(Buffer.from(text, 'utf8'), 'text/plain', 'a.txt');
    expect(pages).toEqual([{ page: 1, markdown: text }]);
  });

  it('reads even-length English prose, whose bytes are mostly CJK when read as UTF-16BE', async () => {
    const text = 'The cat sat on the mat and then it went to sleep near the door. '.repeat(3);
    expect(Buffer.byteLength(text) % 2).toBe(0);
    const { pages } = await parser.parse(Buffer.from(text), 'text/plain', 'a.txt');
    expect(pages).toEqual([{ page: 1, markdown: text }]);
  });

  it('reads short or punctuation-only ASCII without whitespace', async () => {
    for (const text of ['Hi', '-'.repeat(40), 'Supercalifragilistic']) {
      const { pages } = await parser.parse(Buffer.from(text), 'text/plain', 'a.txt');
      expect(pages).toEqual([{ page: 1, markdown: text }]);
    }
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
