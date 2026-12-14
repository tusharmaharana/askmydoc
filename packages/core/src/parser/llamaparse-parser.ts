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
 * Auth is `Authorization: Bearer <key>`.
 */
const DEFAULT_BASE_URL = 'https://api.cloud.llamaindex.ai';

// A constant, so nothing sent to LlamaParse besides the file depends on the document (rule 3).
const CONFIGURATION = JSON.stringify({
  tier: 'cost_effective',
  version: 'latest',
  disable_cache: true,
});

// The filename never leaves us: the upload is named by its resolved type, which is all LlamaParse
// needs to detect it.
const UPLOAD_NAMES: Record<string, string> = {
  'application/pdf': 'document.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document.docx',
};

const DEFAULT_POLL_DELAYS_MS = [1000, 2000, 4000, 7000, 10000];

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
 * 4xx, or the job itself failed.
 */
export class LlamaParseError extends Error {
  override name = 'LlamaParseError';
  constructor(
    readonly kind: 'retryable' | 'rejected',
    message: string,
  ) {
    super(message);
  }
}

const unexpectedResponse = () =>
  new LlamaParseError('retryable', 'LlamaParse returned an unexpected response');

export class LlamaParseParser {
  private readonly baseUrl: string;
  private readonly pollDelaysMs: number[];

  constructor(private readonly opts: LlamaParseOptions) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.pollDelaysMs = opts.pollDelaysMs?.length ? opts.pollDelaysMs : DEFAULT_POLL_DELAYS_MS;
  }

  /**
   * Parses a PDF or DOCX into markdown pages; `[]` when every page is empty.
   * @param mime the resolved type; any other type is rejected before anything is sent.
   */
  async parse(file: Buffer, mime: string, _filename: string): Promise<ParsedPage[]> {
    const uploadName = UPLOAD_NAMES[mime];
    if (!uploadName) throw new LlamaParseError('rejected', 'LlamaParse does not read this type');
    const deadline = AbortSignal.timeout(this.opts.timeoutMs);
    try {
      const jobId = await this.upload(file, mime, uploadName, deadline);
      await this.waitForCompletion(jobId, deadline);
      return toParsedPages(await this.request(`/api/v2/parse/${jobId}?expand=markdown`, deadline));
    } catch (error) {
      if (error instanceof LlamaParseError) throw error;
      if (deadline.aborted) throw new LlamaParseError('retryable', 'LlamaParse timed out');
      throw new LlamaParseError('retryable', 'LlamaParse could not be reached');
    }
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

  private async waitForCompletion(jobId: string, signal: AbortSignal): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const body = await this.request(`/api/v2/parse/${jobId}`, signal);
      const status = (body as { job?: { status?: unknown } } | null)?.job?.status;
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
      headers: { authorization: `Bearer ${this.opts.apiKey}` },
    });
    if (!res.ok) {
      await res.body?.cancel();
      const retryable = res.status === 429 || res.status >= 500;
      throw new LlamaParseError(
        retryable ? 'retryable' : 'rejected',
        retryable ? 'LlamaParse is unavailable' : 'LlamaParse rejected the request',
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
