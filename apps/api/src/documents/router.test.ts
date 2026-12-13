import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeEmbedder,
  LocalFileStore,
  markVersionFailedAfterRetries,
  type Embedder,
  type JobQueue,
} from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { ApiError, DocumentDetail, DocumentSummary, MAX_UPLOAD_BYTES } from '@askmydoc/shared';
import { DrizzleQueryError, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { failingEmbedder, testEnv } from '../test-deps';

vi.mock('@askmydoc/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@askmydoc/db')>();
  return {
    ...actual,
    createDocumentWithVersion: vi.fn(actual.createDocumentWithVersion),
    listDocuments: vi.fn(actual.listDocuments),
  };
});

const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';

let started: StartedServer | undefined;
let uploadsRoot: string;

beforeEach(async () => {
  await truncateUserData();
  vi.mocked(db.createDocumentWithVersion).mockClear();
  vi.mocked(db.listDocuments).mockClear();
  uploadsRoot = mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'));
});
afterEach(async () => {
  await started?.close();
  started = undefined;
  vi.restoreAllMocks();
});
afterAll(db.closeConnections);

// The in-process queue never retries, so each handler failure is the last one: it gets the
// same final-failure hook BullJobQueue runs after its last attempt.
function inlineQueue(): JobQueue {
  return createJobQueue({
    inline: true,
    onError: (error, job) =>
      void markVersionFailedAfterRetries({ setVersionStatus: db.setVersionStatus }, job, error),
  });
}

async function start({
  embedder,
  queue,
}: { embedder?: Embedder; queue?: JobQueue } = {}): Promise<StartedServer> {
  started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models: { chat: new FakeChatModel(() => 'ok'), embedder: embedder ?? new FakeEmbedder(1024) },
    queue: queue ?? inlineQueue(),
    fileStore: new LocalFileStore(uploadsRoot),
  });
  return started;
}

function upload(
  s: StartedServer,
  userId: string,
  file: { name: string; body?: Buffer | string; type?: string },
  title?: string,
) {
  const req = request(s.server).post('/api/documents').set('x-test-user-id', userId);
  if (title !== undefined) req.field('title', title);
  return req.attach('file', Buffer.from(file.body ?? TEXT), {
    filename: file.name,
    contentType: file.type ?? 'text/plain',
  });
}

function storedFiles(userId: string): string[] {
  try {
    return readdirSync(join(uploadsRoot, userId));
  } catch {
    return [];
  }
}

async function versionRow(versionId: string) {
  const [row] = await ownerDb().execute<{ status: string; error: string | null }>(
    sql`select status, error from document_versions where id = ${versionId}`,
  );
  return row;
}

describe('POST /api/documents', () => {
  it('stores a TXT upload as pending, then the job makes it ready and active with embedded chunks', async () => {
    const s = await start();
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(201);
    const detail = DocumentDetail.parse(res.body);
    expect(detail).toMatchObject({ title: 'bike.txt', state: 'active', activeVersion: null });
    expect(detail.versions).toHaveLength(1);
    const [version] = detail.versions;
    expect(version).toMatchObject({
      versionNo: 1,
      filename: 'bike.txt',
      mime: 'text/plain',
      sizeBytes: TEXT.length,
      status: 'pending',
      isActive: false,
    });
    expect(storedFiles(userId)).toEqual([version!.id]);

    await s.queue.drain();

    const list = await request(s.server).get('/api/documents').set('x-test-user-id', userId);
    const [doc] = DocumentSummary.array().parse(list.body);
    expect(doc).toMatchObject({ id: detail.id, latestStatus: 'ready' });
    expect(doc!.activeVersion).toMatchObject({ id: version!.id, status: 'ready', isActive: true });
    const chunks = await ownerDb().execute<{ text: string; dims: number }>(
      sql`select text, vector_dims(embedding) as dims from chunks where version_id = ${version!.id}`,
    );
    expect(chunks).toEqual([{ text: TEXT, dims: 1024 }]);
  });

  it('uses the given title instead of the filename', async () => {
    const s = await start();
    const res = await upload(s, randomUUID(), { name: 'bike.txt' }, 'House rules');
    expect(res.status).toBe(201);
    expect(DocumentDetail.parse(res.body).title).toBe('House rules');
  });

  it('defaults the title to the filename truncated to 200 characters', async () => {
    const s = await start();
    const name = `${'a'.repeat(250)}.txt`;
    const res = await upload(s, randomUUID(), { name });
    expect(res.status).toBe(201);
    const detail = DocumentDetail.parse(res.body);
    expect(detail.title).toBe('a'.repeat(200));
    expect(detail.versions[0]!.filename).toBe(name);
  });

  it('answers 415 unsupported_type for a PDF and stores nothing', async () => {
    const s = await start();
    const userId = randomUUID();
    const res = await upload(s, userId, {
      name: 'policy.pdf',
      body: '%PDF-1.7',
      type: 'application/pdf',
    });
    expect(res.status).toBe(415);
    expect(ApiError.parse(res.body).error.code).toBe('unsupported_type');
    expect(storedFiles(userId)).toEqual([]);
    expect(db.createDocumentWithVersion).not.toHaveBeenCalled();
  });

  it('answers 413 payload_too_large for a file over 20 MB', async () => {
    const s = await start();
    const userId = randomUUID();
    const res = await upload(s, userId, {
      name: 'big.txt',
      body: Buffer.alloc(MAX_UPLOAD_BYTES + 1, 'a'),
    });
    expect(res.status).toBe(413);
    expect(ApiError.parse(res.body).error.code).toBe('payload_too_large');
    expect(storedFiles(userId)).toEqual([]);
  });

  it('answers 400 validation when the file field is missing', async () => {
    const s = await start();
    const res = await request(s.server)
      .post('/api/documents')
      .set('x-test-user-id', randomUUID())
      .field('title', 'No file');
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
  });

  it('answers 400 validation for a title over 200 characters', async () => {
    const s = await start();
    const res = await upload(s, randomUUID(), { name: 'bike.txt' }, 'a'.repeat(201));
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
  });

  it('marks the version failed with an error when the embedder throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await start({ embedder: failingEmbedder(new Error('boom')) });
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });
    expect(res.status).toBe(201);
    await s.queue.drain();
    await vi.waitFor(async () => {
      const row = await versionRow(DocumentDetail.parse(res.body).versions[0]!.id);
      expect(row).toEqual({ status: 'failed', error: 'processing failed' });
    });
  });

  it('deletes the stored file when the database write fails after it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(db.createDocumentWithVersion).mockRejectedValueOnce(new Error('db down'));
    const s = await start();
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(500);
    expect(ApiError.parse(res.body).error.code).toBe('internal');
    expect(storedFiles(userId)).toEqual([]);
  });

  it('marks the version failed and answers 503 queue_unavailable when enqueue rejects, keeping file and rows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = inlineQueue();
    const enqueue = vi.fn(() => Promise.reject(new Error('redis down')));
    const s = await start({ queue: { ...inner, enqueue } });
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('queue_unavailable');
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [versionId] = storedFiles(userId);
    expect(versionId).toBeDefined();
    expect(enqueue).toHaveBeenCalledWith({ kind: 'process_version', userId, versionId });
    expect(await versionRow(versionId!)).toEqual({
      status: 'failed',
      error: 'could not queue processing',
    });
    const list = await request(s.server).get('/api/documents').set('x-test-user-id', userId);
    expect(DocumentSummary.array().parse(list.body)).toMatchObject([{ latestStatus: 'failed' }]);
  });
});

describe('GET /api/documents', () => {
  it("lists only the caller's documents, newest first", async () => {
    const s = await start();
    const userA = randomUUID();
    const userB = randomUUID();
    const first = await upload(s, userA, { name: 'first.txt' });
    const second = await upload(s, userA, { name: 'second.txt' });
    await upload(s, userB, { name: 'other.txt' });
    await s.queue.drain();

    const resA = await request(s.server).get('/api/documents').set('x-test-user-id', userA);
    expect(resA.status).toBe(200);
    expect(
      DocumentSummary.array()
        .parse(resA.body)
        .map((d) => d.id),
    ).toEqual([second.body.id, first.body.id]);

    const resB = await request(s.server).get('/api/documents').set('x-test-user-id', userB);
    expect(
      DocumentSummary.array()
        .parse(resB.body)
        .map((d) => d.title),
    ).toEqual(['other.txt']);
  });

  it('answers an empty list for a user with no documents', async () => {
    const s = await start();
    const res = await request(s.server).get('/api/documents').set('x-test-user-id', randomUUID());
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('malformed multipart', () => {
  function rawUpload(s: StartedServer, contentType: string, body: string) {
    return request(s.server)
      .post('/api/documents')
      .set('x-test-user-id', randomUUID())
      .set('content-type', contentType)
      .send(body);
  }

  it('answers 400 validation for a truncated multipart body', async () => {
    const s = await start();
    const body = [
      '--xyz',
      'Content-Disposition: form-data; name="file"; filename="bike.txt"',
      'Content-Type: text/plain',
      '',
      'Bikes must be locked',
    ].join('\r\n');

    const res = await rawUpload(s, 'multipart/form-data; boundary=xyz', body);

    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
    expect(db.createDocumentWithVersion).not.toHaveBeenCalled();
  });

  it('answers 400 validation for a multipart content type without a boundary', async () => {
    const s = await start();
    const res = await rawUpload(s, 'multipart/form-data', '--xyz\r\n\r\n--xyz--');
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
  });
});

describe('unexpected route errors', () => {
  const secret = 'secret-title-from-query';
  function queryError() {
    const cause = Object.assign(new Error(`duplicate key ${secret}`), { code: '23505' });
    return new DrizzleQueryError(`insert into documents values ($1)`, [secret], cause);
  }

  function logged(spy: { mock: { calls: unknown[][] } }): string {
    return spy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
  }

  it('logs only the error class and code on a failed create and answers 500 internal', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(db.createDocumentWithVersion).mockRejectedValueOnce(queryError());
    const s = await start();

    const res = await upload(s, randomUUID(), { name: 'bike.txt' }, secret);

    expect(res.status).toBe(500);
    expect(ApiError.parse(res.body).error.code).toBe('internal');
    const log = logged(consoleError);
    expect(log).toContain('DrizzleQueryError');
    expect(log).toContain('23505');
    expect(log).not.toContain(secret);
    expect(log).not.toContain('insert into');
  });

  it('logs only the error class and code on a failed list and answers 500 internal', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(db.listDocuments).mockRejectedValueOnce(queryError());
    const s = await start();

    const res = await request(s.server).get('/api/documents').set('x-test-user-id', randomUUID());

    expect(res.status).toBe(500);
    expect(ApiError.parse(res.body).error.code).toBe('internal');
    const log = logged(consoleError);
    expect(log).toContain('DrizzleQueryError');
    expect(log).toContain('23505');
    expect(log).not.toContain(secret);
  });
});
