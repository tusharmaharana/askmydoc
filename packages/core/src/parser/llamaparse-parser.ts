import type { ParsedPage } from '../interfaces';
import { stripNul } from './strip-nul';

/**
 * LlamaParse REST client (API v2, checked against developers.llamaindex.ai on 2026-12-14):
 * - `POST /api/v2/parse/upload`, multipart `file` + `configuration` (JSON string) → `{ id, status }`
 * - `GET /api/v2/parse/{id}` → `{ job: { id, status, error_message } }`, status one of
 *   PENDING, RUNNING, COMPLETED, FAILED, CANCELLED
 * - `GET /api/v2/parse/{id}?expand=markdown` → `{ job, markdown: { pages: [{ page_number,
 *   markdown, success }] } }`; a failed page is `{ page_number, success: false, error }`
 * - `POST /api/v2/parse/{id}/cancel` (running jobs) and `DELETE /api/v2/parse/{id}` (terminal jobs:
 *   deletes the job and its results; the docs don't say it removes the uploaded source, which
 *   LlamaIndex keeps for 48 hours)
 * - `disable_cache: true` (top level of the configuration) skips and invalidates the result cache
 * - `output_options.markdown.tables.output_tables_as_markdown`: tables come back as HTML unless
 *   this is true; `merge_continued_tables` joins a table split across pages
 * - `GET /api/v2/parse?page_size=1` lists jobs; used as the key check because it sends no document
 * Auth is `Authorization: Bearer <key>`.
 */
const DEFAULT_BASE_URL = 'https://api.cloud.llamaindex.ai';

// A constant, so nothing sent to LlamaParse besides the file depends on the document (rule 3).
const CONFIGURATION = JSON.stringify({
  tier: 'cost_effective',
  version: 'latest',
  disable_cache: true,
  // The chunker and citation quote matching read pipe tables only; HTML tables broke both (#237).
  output_options: {
    markdown: { tables: { output_tables_as_markdown: true, merge_continued_tables: true } },
  },
});

// The filename never leaves us: the upload is named by its resolved type, which is all LlamaParse
// needs to detect it.
const UPLOAD_NAMES: Record<string, string> = {
  'application/pdf': 'document.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document.docx',
};

const DEFAULT_POLL_DELAYS_MS = [1000, 2000, 4000, 7000, 10000];
const SHORT_REQUEST_TIMEOUT_MS = 10_000;

export interface LlamaParseOptions {
  apiKey: string;
  /** Defaults to the LlamaIndex cloud endpoint. */
  baseUrl?: string;
  /** Deadline for one parse, measured from the start of the upload. */
  timeoutMs: number;
  /** Receives job ids, HTTP statuses and timings only; never filenames or document text. */
  log?: (line: string) => void;
  /** Waits between status polls; the last one repeats. */
  pollDelaysMs?: number[];
}

/**
 * LlamaParse could not parse the file. Messages are fixed and never carry a response body.
 * `retryable`: timeouts, network errors, 429, 5xx and malformed responses. `rejected`: any other
 * 4xx, or the job itself failed. `httpStatus` is set when a response had an error status.
 */
export class LlamaParseError extends Error {
  override name = 'LlamaParseError';
  constructor(
    readonly kind: 'retryable' | 'rejected',
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

function toLlamaParseError(error: unknown, deadline: AbortSignal): LlamaParseError {
  if (error instanceof LlamaParseError) return error;
  if (deadline.aborted) return new LlamaParseError('retryable', 'LlamaParse timed out');
  return new LlamaParseError('retryable', 'LlamaParse could not be reached');
}

/**
 * Checks the key with one authenticated call that sends no document (a one-item job list).
 * `rejected` on 401/403; `unreachable` on any other failure, including network errors.
 */
export async function checkLlamaParseKey(
  opts: LlamaParseOptions,
): Promise<'ok' | 'rejected' | 'unreachable'> {
  const baseUrl = baseUrlOf(opts);
  try {
    const res = await fetch(`${baseUrl}/api/v2/parse?page_size=1`, {
      headers: { authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(Math.min(opts.timeoutMs, SHORT_REQUEST_TIMEOUT_MS)),
    });
    await res.body?.cancel();
    if (res.ok) return 'ok';
    return res.status === 401 || res.status === 403 ? 'rejected' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

function baseUrlOf(opts: LlamaParseOptions): string {
  return (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
}

const unexpectedResponse = () =>
  new LlamaParseError('retryable', 'LlamaParse returned an unexpected response');

export class LlamaParseParser {
  private readonly baseUrl: string;
  private readonly pollDelaysMs: number[];

  constructor(private readonly opts: LlamaParseOptions) {
    this.baseUrl = baseUrlOf(opts);
    this.pollDelaysMs = opts.pollDelaysMs?.length ? opts.pollDelaysMs : DEFAULT_POLL_DELAYS_MS;
  }

  /**
   * Parses a PDF or DOCX into markdown pages; `[]` when every page is empty.
   * @param mime the resolved type; any other type is rejected before anything is sent.
   */
  async parse(file: Buffer, mime: string, _filename: string): Promise<ParsedPage[]> {
    const uploadName = UPLOAD_NAMES[mime];
    if (!uploadName) throw new LlamaParseError('rejected', 'LlamaParse does not read this type');
    const started = Date.now();
    const deadline = AbortSignal.timeout(this.opts.timeoutMs);
    let jobId: string | undefined;
    const job = { terminal: false };
    try {
      jobId = await this.upload(file, mime, uploadName, deadline);
      await this.waitForCompletion(jobId, deadline, job);
      const result = await this.request(`/api/v2/parse/${jobId}?expand=markdown`, deadline);
      this.log(`llamaparse job ${jobId} completed in ${Date.now() - started} ms`);
      return toParsedPages(result);
    } catch (error) {
      const failure = toLlamaParseError(error, deadline);
      const stage = jobId ? `job ${jobId}` : 'upload';
      const status = failure.httpStatus === undefined ? '' : `, HTTP ${failure.httpStatus}`;
      this.log(
        `llamaparse ${stage} failed (${failure.message}${status}) after ${Date.now() - started} ms`,
      );
      throw failure;
    } finally {
      if (jobId) await this.removeJob(jobId, job.terminal);
    }
  }

  /**
   * Rule 5: best effort, so a failed delete never fails the parse. A job still running (deadline or
   * failed poll) must be cancelled before LlamaParse lets it be deleted. These requests get their
   * own short timeout because the parse deadline may already have passed.
   */
  private async removeJob(jobId: string, terminal: boolean): Promise<void> {
    const signal = AbortSignal.timeout(SHORT_REQUEST_TIMEOUT_MS);
    if (!terminal) {
      await this.cleanup('cancel', jobId, 'POST', `/api/v2/parse/${jobId}/cancel`, signal);
    }
    await this.cleanup('delete', jobId, 'DELETE', `/api/v2/parse/${jobId}`, signal);
  }

  private async cleanup(
    action: 'cancel' | 'delete',
    jobId: string,
    method: string,
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        signal,
        headers: this.headers(),
      });
      await res.body?.cancel();
      if (!res.ok) this.log(`llamaparse ${action} of job ${jobId} failed with HTTP ${res.status}`);
    } catch {
      this.log(`llamaparse ${action} of job ${jobId} failed without a response`);
    }
  }

  private log(line: string): void {
    (this.opts.log ?? console.log)(line);
  }

  private headers() {
    return { authorization: `Bearer ${this.opts.apiKey}` };
  }

  private async upload(file: Buffer, mime: string, name: string, signal: AbortSignal) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file)], { type: mime }), name);
    form.append('configuration', CONFIGURATION);
    const body = await this.request('/api/v2/parse/upload', signal, { method: 'POST', body: form });
    const id = (body as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || id === '') throw unexpectedResponse();
    return id;
  }

  private async waitForCompletion(
    jobId: string,
    signal: AbortSignal,
    job: { terminal: boolean },
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const body = await this.request(`/api/v2/parse/${jobId}`, signal);
      const status = (body as { job?: { status?: unknown } } | null)?.job?.status;
      job.terminal = status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
      if (status === 'COMPLETED') return;
      if (status === 'FAILED' || status === 'CANCELLED') {
        throw new LlamaParseError('rejected', 'LlamaParse could not parse the file');
      }
      if (status !== 'PENDING' && status !== 'RUNNING') throw unexpectedResponse();
      const delay = this.pollDelaysMs[Math.min(attempt, this.pollDelaysMs.length - 1)]!;
      await sleep(delay, signal);
    }
  }

  private async request(path: string, signal: AbortSignal, init: RequestInit = {}) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      signal,
      headers: this.headers(),
    });
    if (!res.ok) {
      await res.body?.cancel();
      const retryable = res.status === 429 || res.status >= 500;
      throw new LlamaParseError(
        retryable ? 'retryable' : 'rejected',
        retryable ? 'LlamaParse is unavailable' : 'LlamaParse rejected the request',
        res.status,
      );
    }
    try {
      return (await res.json()) as unknown;
    } catch (error) {
      if (signal.aborted) throw error;
      throw unexpectedResponse();
    }
  }
}

/**
 * Maps a LlamaParse `expand=markdown` result to pages: page numbers as given (from 1), failed and
 * empty pages dropped, NUL removed, pages sharing a number merged. When no page carries a number
 * (possible for DOCX), all text is page 1.
 * @throws LlamaParseError (retryable) when the result is not that shape.
 */
export function toParsedPages(result: unknown): ParsedPage[] {
  const pages = (result as { markdown?: { pages?: unknown } } | null)?.markdown?.pages;
  if (!Array.isArray(pages)) throw unexpectedResponse();
  const read = pages.map((page: unknown) => {
    if (typeof page !== 'object' || page === null) throw unexpectedResponse();
    const { page_number, markdown, success } = page as Record<string, unknown>;
    const number =
      typeof page_number === 'number' && Number.isInteger(page_number) && page_number >= 1
        ? page_number
        : undefined;
    const text = success !== false && typeof markdown === 'string' ? stripNul(markdown) : '';
    return { number, text };
  });
  // version_pages is keyed by page, so pages sharing a number (or unnumbered ones in a mixed
  // result, which land on page 1) are merged in reading order rather than saved twice.
  const merged = new Map<number, string[]>();
  for (const { number, text } of read) {
    const page = number ?? 1;
    merged.set(page, [...(merged.get(page) ?? []), text]);
  }
  return [...merged]
    .sort(([a], [b]) => a - b)
    .map(([page, texts]) => ({
      page,
      markdown: texts.filter((text) => text.trim() !== '').join('\n\n'),
    }))
    .filter((page) => page.markdown.trim() !== '');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
