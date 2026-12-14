import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * One answer the fake gives to a job status poll: a job status, an HTTP error status, or a
 * 200 whose body is not JSON.
 */
export type FakeStep =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | { httpStatus: number }
  | 'malformed';

/** What the fake LlamaParse v2 API answers. Polls walk `statuses`; the last step repeats. */
export interface FakeScript {
  uploadStatus?: number;
  statuses?: FakeStep[];
  /** Body of `GET /api/v2/parse/{id}?expand=markdown`; a string is sent as is, unparsed. */
  result?: unknown;
  resultStatus?: number;
  cancelStatus?: number;
  deleteStatus?: number;
  listStatus?: number;
}

export interface RecordedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  /** Text fields of a multipart upload. */
  fields?: Record<string, string>;
  /** Name and size of each uploaded file. */
  files?: { name: string; size: number }[];
}

export const FAKE_JOB_ID = 'pjb-fake-1';

/**
 * A local stand-in for the LlamaParse REST API for tests, bound to 127.0.0.1 on a free port. It
 * lives beside the parser rather than in `__fixtures__` because that folder is outside the
 * TypeScript project, and the tests that import it are typechecked.
 */
export async function startFakeLlamaParse(script: FakeScript): Promise<{
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  let polls = 0;

  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      res.statusCode = 500;
      res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const recorded: RecordedRequest = {
      method: req.method ?? '',
      path: url.pathname + url.search,
      authorization: req.headers.authorization,
    };
    requests.push(recorded);
    const jobPath = `/api/v2/parse/${FAKE_JOB_ID}`;

    if (req.method === 'POST' && url.pathname === '/api/v2/parse/upload') {
      await recordForm(recorded, body, req.headers['content-type'] ?? '');
      const status = script.uploadStatus ?? 200;
      return status === 200
        ? json(res, 200, { id: FAKE_JOB_ID, status: 'PENDING' })
        : json(res, status, { detail: 'fake upload error' });
    }
    if (req.method === 'GET' && url.pathname === '/api/v2/parse') {
      return json(res, script.listStatus ?? 200, { items: [] });
    }
    if (req.method === 'GET' && url.pathname === jobPath) {
      if (url.searchParams.get('expand') === 'markdown') {
        const status = script.resultStatus ?? 200;
        return typeof script.result === 'string'
          ? text(res, status, script.result)
          : json(res, status, script.result ?? {});
      }
      const steps = script.statuses ?? ['COMPLETED'];
      const step = steps[Math.min(polls, steps.length - 1)]!;
      polls += 1;
      if (step === 'malformed') return text(res, 200, '{"job": ');
      if (typeof step === 'object') return json(res, step.httpStatus, { detail: 'fake error' });
      return json(res, 200, {
        job: { id: FAKE_JOB_ID, project_id: 'prj-fake', status: step, error_message: null },
      });
    }
    if (req.method === 'POST' && url.pathname === `${jobPath}/cancel`) {
      return json(res, script.cancelStatus ?? 200, { id: FAKE_JOB_ID, status: 'CANCELLED' });
    }
    if (req.method === 'DELETE' && url.pathname === jobPath) {
      return json(res, script.deleteStatus ?? 200, { id: FAKE_JOB_ID, project_id: 'prj-fake' });
    }
    return json(res, 404, { detail: 'not found' });
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

async function recordForm(recorded: RecordedRequest, body: Buffer, contentType: string) {
  const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
  recorded.fields = {};
  recorded.files = [];
  for (const [key, value] of form) {
    if (typeof value === 'string') recorded.fields[key] = value;
    else recorded.files.push({ name: value.name, size: value.size });
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  text(res, status, JSON.stringify(body), 'application/json');
}

function text(res: ServerResponse, status: number, body: string, type = 'text/plain'): void {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}
