import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentParser, ParsedDocument } from '../interfaces';
import { createParser } from './create-parser';
import {
  EmptyDocumentError,
  ParserError,
  UnreadableFileError,
  UnsupportedTypeError,
} from './errors';
import { startFakeLlamaParse, type FakeScript } from './fake-llamaparse-server';

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const recording: unknown = JSON.parse(
  readFileSync(new URL('./__fixtures__/llamaparse-household-budget.json', import.meta.url), 'utf8'),
);
const budgetPdf = readFileSync(
  new URL('../../../../fixtures/household-budget-2026.pdf', import.meta.url),
);
const docxBytes = Buffer.from('PK\u0003\u0004 not really a docx');

// A valid one-page PDF with no text layer, like a scan without OCR.
function blankPdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const emptyResult = {
  markdown: { pages: [{ page_number: 1, markdown: '  \n', success: true }] },
};

let closeServer: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
});

async function withKey(script: FakeScript = {}) {
  const server = await startFakeLlamaParse({ result: recording, ...script });
  closeServer = server.close;
  const lines: string[] = [];
  const parser = createParser({
    llamaParse: {
      apiKey: 'test-key',
      baseUrl: server.baseUrl,
      timeoutMs: 300,
      pollDelaysMs: [5],
      log: (line) => lines.push(line),
    },
  });
  return { parser, server, lines };
}

const noKey = () => createParser({});

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected the parse to fail');
    },
    (e: unknown) => e,
  );
}

function expectLocalBudgetText(parsed: ParsedDocument) {
  expect(parsed.warnings).toEqual(['tables_degraded']);
  expect(parsed.pages.map((p) => p.page)).toEqual([1, 2, 3]);
  expect(parsed.pages[0]!.markdown).toContain('142.8');
  expect(parsed.pages[0]!.markdown).not.toContain('| Electricity |');
}

describe('createParser routing', () => {
  it.each([
    ['text/plain', 'notes.txt'],
    ['text/markdown', 'notes.md'],
    ['', 'notes.md'],
  ])('reads %s (%s) as text, with and without a key', async (mime, filename) => {
    const { parser, server } = await withKey();
    for (const p of [parser, noKey()] as DocumentParser[]) {
      expect(await p.parse(Buffer.from('# Hi\n\ntext'), mime, filename)).toEqual({
        pages: [{ page: 1, markdown: '# Hi\n\ntext' }],
        warnings: [],
      });
    }
    expect(server.requests).toEqual([]);
  });

  it('rejects an unknown type, with and without a key', async () => {
    const { parser, server } = await withKey();
    for (const p of [parser, noKey()]) {
      await expect(p.parse(Buffer.from('x'), 'application/zip', 'a.zip')).rejects.toBeInstanceOf(
        UnsupportedTypeError,
      );
      await expect(p.parse(Buffer.from('x'), '', 'no-extension')).rejects.toBeInstanceOf(
        UnsupportedTypeError,
      );
    }
    expect(server.requests).toEqual([]);
  });

  it('reads a PDF without a key locally, flagged tables_degraded', async () => {
    expectLocalBudgetText(await noKey().parse(budgetPdf, PDF, 'budget.pdf'));
  });

  it('rejects DOCX without a key as unsupported', async () => {
    await expect(noKey().parse(docxBytes, DOCX, 'letter.docx')).rejects.toBeInstanceOf(
      UnsupportedTypeError,
    );
  });

  it('reads a PDF with a key through LlamaParse, keeping its tables and pages', async () => {
    const { parser } = await withKey();
    const parsed = await parser.parse(budgetPdf, '', 'budget.pdf');
    expect(parsed.warnings).toEqual([]);
    expect(parsed.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(parsed.pages[0]!.markdown).toContain('| Electricity | 118.4 | 126.95 | 142.8 |');
  });

  it('reads a DOCX with a key through LlamaParse, keeping its pages', async () => {
    const { parser } = await withKey({
      result: {
        markdown: {
          pages: [
            { page_number: 1, markdown: 'first', success: true },
            { page_number: 2, markdown: 'second', success: true },
          ],
        },
      },
    });
    expect(await parser.parse(docxBytes, '', 'letter.docx')).toEqual({
      pages: [
        { page: 1, markdown: 'first' },
        { page: 2, markdown: 'second' },
      ],
      warnings: [],
    });
  });

  it('puts DOCX text without page numbers on page 1', async () => {
    const { parser } = await withKey({
      result: { markdown: { pages: [{ markdown: 'all of it', success: true }] } },
    });
    expect(await parser.parse(docxBytes, DOCX, 'letter.docx')).toEqual({
      pages: [{ page: 1, markdown: 'all of it' }],
      warnings: [],
    });
  });
});

const SECRET_FILENAME = 'Secret tax return.pdf';

function expectNoPrivateText(lines: string[]) {
  for (const line of lines) {
    expect(line).not.toMatch(/secret|tax return|fake (upload )?error|detail/i);
    expect(line).not.toMatch(/142\.8|Electricity|Northwind/);
  }
}

const retryableFailures: [string, FakeScript][] = [
  ['5xx', { uploadStatus: 503 }],
  ['429', { statuses: [{ httpStatus: 429 }] }],
  ['malformed response', { statuses: ['malformed'] }],
  ['timeout', { statuses: ['PENDING'] }],
];

// A closed server's port refuses connections: a network error without leaving the machine.
async function unreachableParser() {
  const server = await startFakeLlamaParse({});
  await server.close();
  const baseUrl = server.baseUrl;
  const lines: string[] = [];
  const parser = createParser({
    llamaParse: { apiKey: 'k', baseUrl, timeoutMs: 300, log: (line) => lines.push(line) },
  });
  return { parser, lines };
}

const rejectedFailures: [string, FakeScript][] = [
  ['401', { uploadStatus: 401 }],
  ['4xx rejected file', { uploadStatus: 422 }],
  ['job error status', { statuses: ['RUNNING', 'FAILED'] }],
];

describe('createParser LlamaParse failures for PDF', () => {
  it.each([
    ...retryableFailures.map(([name, script]) => [name, script, 'retryable'] as const),
    ...rejectedFailures.map(([name, script]) => [name, script, 'rejected'] as const),
  ])('falls back to local text on %s, and logs the fallback', async (_name, script, kind) => {
    const { parser, lines } = await withKey(script);
    expectLocalBudgetText(await parser.parse(budgetPdf, PDF, SECRET_FILENAME));
    expect(lines.filter((l) => l.endsWith('; PDF read locally'))).toEqual([
      expect.stringMatching(
        new RegExp(`^llamaparse failed \\(${kind}: LlamaParse [^)]+\\); PDF read locally$`),
      ),
    ]);
    expectNoPrivateText(lines);
  });

  it('falls back to local text on a network error, and logs the fallback', async () => {
    const { parser, lines } = await unreachableParser();
    expectLocalBudgetText(await parser.parse(budgetPdf, PDF, SECRET_FILENAME));
    expect(lines).toContain(
      'llamaparse failed (retryable: LlamaParse could not be reached); PDF read locally',
    );
    expectNoPrivateText(lines);
  });

  it('falls back to local text when LlamaParse succeeds with every page empty, and logs it', async () => {
    const { parser, lines } = await withKey({ result: emptyResult });
    expectLocalBudgetText(await parser.parse(budgetPdf, PDF, SECRET_FILENAME));
    expect(lines).toContain('llamaparse returned no text; PDF read locally');
    expectNoPrivateText(lines);
  });

  it('fails as empty when LlamaParse and the local text are both empty', async () => {
    const { parser } = await withKey({ result: emptyResult });
    await expect(parser.parse(blankPdf(), PDF, 'scan.pdf')).rejects.toBeInstanceOf(
      EmptyDocumentError,
    );
  });

  it('fails as unreadable when the fallback cannot open the PDF', async () => {
    const { parser } = await withKey({ uploadStatus: 503 });
    await expect(parser.parse(Buffer.from('not a pdf'), PDF, 'x.pdf')).rejects.toBeInstanceOf(
      UnreadableFileError,
    );
  });
});

describe('createParser LlamaParse failures for DOCX', () => {
  it.each(retryableFailures)(
    'throws a retryable error, not a ParserError, on %s',
    async (_name, script) => {
      const { parser } = await withKey(script);
      const error = await failure(parser.parse(docxBytes, DOCX, 'letter.docx'));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ParserError);
    },
  );

  it('throws a retryable error, not a ParserError, on a network error', async () => {
    const { parser } = await unreachableParser();
    const error = await failure(parser.parse(docxBytes, DOCX, 'letter.docx'));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ParserError);
  });

  it.each(rejectedFailures)('fails as unreadable on %s', async (_name, script) => {
    const { parser } = await withKey(script);
    await expect(parser.parse(docxBytes, DOCX, 'letter.docx')).rejects.toBeInstanceOf(
      UnreadableFileError,
    );
  });

  it('fails as empty when every page is empty', async () => {
    const { parser } = await withKey({ result: emptyResult });
    await expect(parser.parse(docxBytes, DOCX, 'letter.docx')).rejects.toBeInstanceOf(
      EmptyDocumentError,
    );
  });
});
