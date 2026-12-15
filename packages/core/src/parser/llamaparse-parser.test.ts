import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_JOB_ID, startFakeLlamaParse, type FakeScript } from './fake-llamaparse-server';
import {
  checkLlamaParseKey,
  LlamaParseError,
  LlamaParseParser,
  toParsedPages,
} from './llamaparse-parser';

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const recording: unknown = JSON.parse(
  readFileSync(new URL('./__fixtures__/llamaparse-household-budget.json', import.meta.url), 'utf8'),
);

let closeServer: (() => Promise<void>) | undefined;
afterEach(async () => {
  await closeServer?.();
  closeServer = undefined;
});

async function serve(script: FakeScript) {
  const server = await startFakeLlamaParse({ result: recording, ...script });
  closeServer = server.close;
  const lines: string[] = [];
  const parser = new LlamaParseParser({
    apiKey: 'test-key',
    baseUrl: server.baseUrl,
    timeoutMs: 2000,
    pollDelaysMs: [5],
    log: (line) => lines.push(line),
  });
  return { server, parser, lines };
}

async function parseError(promise: Promise<unknown>): Promise<LlamaParseError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LlamaParseError);
  return error as LlamaParseError;
}

describe('LlamaParseParser', () => {
  it('returns the recorded pages with their page numbers', async () => {
    const { parser, server } = await serve({});
    const pages = await parser.parse(Buffer.from('%PDF-1'), PDF, 'budget.pdf');
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(pages[0]!.markdown).toContain('| Electricity | 118.4 | 126.95 | 142.8 |');
    expect(pages[1]!.markdown).toContain('287.4');
    expect(pages[2]!.markdown).toContain('6,601.89');
    expect(server.requests.every((r) => r.authorization === 'Bearer test-key')).toBe(true);
  });

  it('polls until the job completes', async () => {
    const { parser, server } = await serve({ statuses: ['PENDING', 'RUNNING', 'COMPLETED'] });
    const pages = await parser.parse(Buffer.from('%PDF-1'), PDF, 'budget.pdf');
    expect(pages).toHaveLength(3);
    const polls = server.requests.filter(
      (r) => r.method === 'GET' && r.path === `/api/v2/parse/${FAKE_JOB_ID}`,
    );
    expect(polls).toHaveLength(3);
  });

  it('gives up as retryable when the job outlives the deadline', async () => {
    const server = await startFakeLlamaParse({ statuses: ['PENDING'] });
    closeServer = server.close;
    const parser = new LlamaParseParser({
      apiKey: 'k',
      baseUrl: server.baseUrl,
      timeoutMs: 200,
      pollDelaysMs: [20],
      log: () => {},
    });
    const started = Date.now();
    const error = await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(error.kind).toBe('retryable');
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it.each<[string, FakeScript]>([
    ['a 500 on upload', { uploadStatus: 500 }],
    ['a 429 on upload', { uploadStatus: 429 }],
    ['a 503 while polling', { statuses: [{ httpStatus: 503 }] }],
    ['malformed JSON while polling', { statuses: ['malformed'] }],
    ['a malformed result', { result: 'not json' }],
    ['a result without pages', { result: { job: { status: 'COMPLETED' } } }],
  ])('fails as retryable on %s', async (_name, script) => {
    const { parser } = await serve(script);
    const error = await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(error.kind).toBe('retryable');
  });

  it('fails as retryable when the server cannot be reached', async () => {
    const server = await startFakeLlamaParse({});
    await server.close();
    const parser = new LlamaParseParser({ apiKey: 'k', baseUrl: server.baseUrl, timeoutMs: 2000 });
    const error = await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(error.kind).toBe('retryable');
  });

  it.each<[string, FakeScript]>([
    ['a 401 on upload', { uploadStatus: 401 }],
    ['a 400 on upload', { uploadStatus: 400 }],
    ['a FAILED job', { statuses: ['PENDING', 'FAILED'] }],
    ['a CANCELLED job', { statuses: ['CANCELLED'] }],
  ])('fails as rejected on %s', async (_name, script) => {
    const { parser } = await serve(script);
    const error = await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(error.kind).toBe('rejected');
  });

  it('uses fixed messages that never echo the response body', async () => {
    const { parser } = await serve({ uploadStatus: 401 });
    const error = await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(error.message).not.toContain('fake');
    expect(error.message).toMatch(/^LlamaParse /);
  });

  it('sends the same fixed options for every file, with caching disabled', async () => {
    const { parser, server } = await serve({});
    await parser.parse(Buffer.from('%PDF-first'), PDF, 'Tax return 2025.pdf');
    await parser.parse(Buffer.from('%PDF-second, longer'), PDF, 'notes.PDF');
    const uploads = server.requests.filter((r) => r.path === '/api/v2/parse/upload');
    expect(uploads).toHaveLength(2);
    const [first, second] = uploads.map((r) => r.fields);
    expect(first).toEqual(second);
    expect(Object.keys(first!)).toEqual(['configuration']);
    const configuration = JSON.parse(first!.configuration!) as Record<string, unknown>;
    expect(configuration.disable_cache).toBe(true);
    expect(JSON.stringify(configuration)).not.toMatch(/prompt|instruction|webhook/i);
  });

  it('asks for markdown pipe tables, since the chunker and quote check do not read HTML tables', async () => {
    const { parser, server } = await serve({});
    await parser.parse(Buffer.from('%PDF-x'), PDF, 'brief.pdf');
    const upload = server.requests.find((r) => r.path === '/api/v2/parse/upload');
    const configuration = JSON.parse(upload!.fields!.configuration!) as {
      output_options?: { markdown?: { tables?: Record<string, unknown> } };
    };
    expect(configuration.output_options?.markdown?.tables).toEqual({
      output_tables_as_markdown: true,
      merge_continued_tables: true,
    });
  });

  it.each([
    [PDF, 'Tax return 2025.PDF', 'document.pdf'],
    [PDF, 'Smith family.Jan 2026', 'document.pdf'],
    [PDF, 'scan', 'document.pdf'],
    [DOCX, 'Smith family.Jan 2026', 'document.docx'],
    [DOCX, 'letter', 'document.docx'],
  ])('uploads %s named %j as %s, keeping nothing of the filename', async (mime, filename, name) => {
    const { parser, server } = await serve({});
    await parser.parse(Buffer.from('%PDF-1234'), mime, filename);
    const upload = server.requests.find((r) => r.path === '/api/v2/parse/upload');
    expect(upload!.files).toEqual([{ name, size: 9 }]);
  });

  it('rejects a type it does not read without sending anything', async () => {
    const { parser, server } = await serve({});
    const error = await parseError(parser.parse(Buffer.from('x'), 'text/plain', 'a.txt'));
    expect(error.kind).toBe('rejected');
    expect(server.requests).toEqual([]);
  });
});

describe('toParsedPages', () => {
  it('drops empty and failed pages and strips NUL', () => {
    const pages = toParsedPages({
      markdown: {
        pages: [
          { page_number: 1, success: true, markdown: 'a\u0000b' },
          { page_number: 2, success: true, markdown: '  \n' },
          { page_number: 3, success: false, error: 'page failed' },
          { page_number: 4, success: true, markdown: '| x |' },
        ],
      },
    });
    expect(pages).toEqual([
      { page: 1, markdown: 'ab' },
      { page: 4, markdown: '| x |' },
    ]);
  });

  it('merges pages that share a number, in order', () => {
    const pages = toParsedPages({
      markdown: {
        pages: [
          { page_number: 2, markdown: 'two a' },
          { page_number: 1, markdown: 'one' },
          { page_number: 2, markdown: 'two b' },
        ],
      },
    });
    expect(pages).toEqual([
      { page: 1, markdown: 'one' },
      { page: 2, markdown: 'two a\n\ntwo b' },
    ]);
  });

  it('merges unnumbered pages of a mixed result into page 1', () => {
    const pages = toParsedPages({
      markdown: {
        pages: [
          { markdown: 'cover' },
          { page_number: 1, markdown: 'one' },
          { page_number: 2, markdown: 'two' },
        ],
      },
    });
    expect(pages).toEqual([
      { page: 1, markdown: 'cover\n\none' },
      { page: 2, markdown: 'two' },
    ]);
  });

  it('returns no pages when every page is empty', () => {
    expect(toParsedPages({ markdown: { pages: [{ page_number: 1, markdown: '' }] } })).toEqual([]);
  });

  it('puts pages without a usable page number on page 1', () => {
    expect(toParsedPages({ markdown: { pages: [{ markdown: 'docx text' }] } })).toEqual([
      { page: 1, markdown: 'docx text' },
    ]);
  });

  it('rejects a result that is not the expected shape as retryable', () => {
    for (const bad of [null, 'x', {}, { markdown: {} }, { markdown: { pages: [1] } }]) {
      expect(() => toParsedPages(bad)).toThrow(LlamaParseError);
    }
  });
});

describe('LlamaParseParser cleanup (rule 5)', () => {
  const jobPath = `/api/v2/parse/${FAKE_JOB_ID}`;
  const calls = (requests: { method: string; path: string }[]) =>
    requests.map((r) => `${r.method} ${r.path}`);

  it('deletes the job after reading the result', async () => {
    const { parser, server } = await serve({});
    await parser.parse(Buffer.from('x'), PDF, 'a.pdf');
    expect(calls(server.requests).at(-2)).toBe(`GET ${jobPath}?expand=markdown`);
    expect(calls(server.requests).at(-1)).toBe(`DELETE ${jobPath}`);
    expect(calls(server.requests)).not.toContain(`POST ${jobPath}/cancel`);
  });

  it('deletes the job after a job error', async () => {
    const { parser, server } = await serve({ statuses: ['FAILED'] });
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(calls(server.requests).at(-1)).toBe(`DELETE ${jobPath}`);
  });

  it('cancels, then deletes the job after the deadline', async () => {
    const server = await startFakeLlamaParse({ statuses: ['RUNNING'] });
    closeServer = server.close;
    const parser = new LlamaParseParser({
      apiKey: 'k',
      baseUrl: server.baseUrl,
      timeoutMs: 200,
      pollDelaysMs: [20],
      log: () => {},
    });
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(calls(server.requests).slice(-2)).toEqual([
      `POST ${jobPath}/cancel`,
      `DELETE ${jobPath}`,
    ]);
  });

  it('cancels, then deletes the job after a failed poll', async () => {
    const { parser, server } = await serve({ statuses: [{ httpStatus: 503 }] });
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(calls(server.requests).slice(-2)).toEqual([
      `POST ${jobPath}/cancel`,
      `DELETE ${jobPath}`,
    ]);
  });

  it('sends nothing more when the upload itself fails', async () => {
    const { parser, server } = await serve({ uploadStatus: 500 });
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(calls(server.requests)).toEqual(['POST /api/v2/parse/upload']);
  });

  it('still returns the pages when the delete fails, and logs only job id and status', async () => {
    const { parser, lines } = await serve({
      deleteStatus: 500,
      statuses: ['PENDING', 'COMPLETED'],
    });
    const pages = await parser.parse(Buffer.from('x'), PDF, 'Secret tax return.pdf');
    expect(pages).toHaveLength(3);
    expect(lines.some((l) => l.includes(FAKE_JOB_ID) && l.includes('500'))).toBe(true);
  });

  it.each<[string, FakeScript, RegExp]>([
    [
      'a rejected upload, which has no job id',
      { uploadStatus: 401 },
      /^llamaparse upload failed \(LlamaParse rejected the request, HTTP 401\) after \d+ ms$/,
    ],
    [
      'a failed upload, which has no job id',
      { uploadStatus: 503 },
      /^llamaparse upload failed \(LlamaParse is unavailable, HTTP 503\) after \d+ ms$/,
    ],
    [
      'a failed poll',
      { statuses: [{ httpStatus: 503 }] },
      new RegExp(
        `^llamaparse job ${FAKE_JOB_ID} failed \\(LlamaParse is unavailable, HTTP 503\\) after \\d+ ms$`,
      ),
    ],
    [
      'a job error, which has no HTTP status',
      { statuses: ['FAILED'] },
      new RegExp(
        `^llamaparse job ${FAKE_JOB_ID} failed \\(LlamaParse could not parse the file\\) after \\d+ ms$`,
      ),
    ],
  ])('logs %s, with its status and elapsed time', async (_name, script, expected) => {
    const { parser, lines } = await serve(script);
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(lines.filter((l) => / failed \(/.test(l))).toEqual([expect.stringMatching(expected)]);
  });

  it('logs an unreachable server without a job id or status', async () => {
    const server = await startFakeLlamaParse({});
    await server.close();
    const lines: string[] = [];
    const parser = new LlamaParseParser({
      apiKey: 'k',
      baseUrl: server.baseUrl,
      timeoutMs: 2000,
      log: (line) => lines.push(line),
    });
    await parseError(parser.parse(Buffer.from('x'), PDF, 'a.pdf'));
    expect(lines).toEqual([
      expect.stringMatching(
        /^llamaparse upload failed \(LlamaParse could not be reached\) after \d+ ms$/,
      ),
    ]);
  });

  it('keeps filenames, document text and response bodies out of the log', async () => {
    const scripts: FakeScript[] = [
      {},
      { uploadStatus: 401 },
      { uploadStatus: 503 },
      { statuses: ['FAILED'] },
      { deleteStatus: 404, cancelStatus: 409, statuses: [{ httpStatus: 503 }] },
    ];
    const pageTexts = toParsedPages(recording).flatMap((p) => p.markdown.split('\n'));
    const fixtureWords = pageTexts.filter((line) => line.trim() !== '');
    for (const script of scripts) {
      const { parser, lines } = await serve(script);
      await parser.parse(Buffer.from('x'), PDF, 'Secret tax return.pdf').catch(() => undefined);
      await closeServer?.();
      closeServer = undefined;
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toMatch(/secret|tax return|fake (upload )?error|detail/i);
        for (const text of fixtureWords) expect(line).not.toContain(text);
        expect(line).not.toMatch(/142\.8|Electricity|Northwind/);
      }
    }
  });
});

describe('checkLlamaParseKey', () => {
  async function check(script: FakeScript) {
    const server = await startFakeLlamaParse(script);
    closeServer = server.close;
    const result = await checkLlamaParseKey({
      apiKey: 'test-key',
      baseUrl: server.baseUrl,
      timeoutMs: 2000,
    });
    return { result, server };
  }

  it('accepts a key the API answers with 200, sending no document', async () => {
    const { result, server } = await check({});
    expect(result).toBe('ok');
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: 'GET',
      authorization: 'Bearer test-key',
    });
    expect(server.requests[0]!.path).toMatch(/^\/api\/v2\/parse\?/);
    expect(server.requests[0]!.files).toBeUndefined();
  });

  it.each([401, 403])('reports a key answered with %i as rejected', async (status) => {
    expect((await check({ listStatus: status })).result).toBe('rejected');
  });

  it('reports a server error as unreachable', async () => {
    expect((await check({ listStatus: 500 })).result).toBe('unreachable');
  });

  it('reports a closed port as unreachable', async () => {
    const server = await startFakeLlamaParse({});
    await server.close();
    const result = await checkLlamaParseKey({
      apiKey: 'k',
      baseUrl: server.baseUrl,
      timeoutMs: 2000,
    });
    expect(result).toBe('unreachable');
  });
});
