import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    setVersionStatus: vi.fn(actual.setVersionStatus),
  };
});

const FIXTURES = fileURLToPath(new URL('../../../../fixtures', import.meta.url));
const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';

let started: StartedServer | undefined;
let uploadsRoot: string;

beforeEach(async () => {
  await truncateUserData();
  vi.mocked(db.createDocumentWithVersion).mockClear();
  vi.mocked(db.listDocuments).mockClear();
  vi.mocked(db.setVersionStatus).mockClear();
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

  it.each(['application/octet-stream', 'text/x-markdown'])(
    'accepts a Markdown upload sent as %s and stores it as text/markdown',
    async (type) => {
      const s = await start();
      const res = await upload(s, randomUUID(), {
        name: 'sourdough-recipe.md',
        body: readFileSync(join(FIXTURES, 'sourdough-recipe.md')),
        type,
      });
      expect(res.status).toBe(201);
      expect(DocumentDetail.parse(res.body).versions[0]!.mime).toBe('text/markdown');
    },
  );

  it.each([
    ['household-budget-2026.pdf', 'application/pdf'],
    [
      'dishwasher-warranty.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
  ])('accepts %s', async (name, type) => {
    const s = await start({ queue: createJobQueue({ inline: true, onError: () => {} }) });
    const res = await upload(s, randomUUID(), {
      name,
      body: readFileSync(join(FIXTURES, name)),
      type,
    });
    expect(res.status).toBe(201);
    expect(DocumentDetail.parse(res.body).versions[0]!.mime).toBe(type);
  });

  it('answers 415 unsupported_type for an executable and stores nothing', async () => {
    const s = await start();
    const userId = randomUUID();
    const res = await upload(s, userId, {
      name: 'setup.exe',
      body: 'MZ',
      type: 'application/x-msdownload',
    });
    expect(res.status).toBe(415);
    expect(ApiError.parse(res.body).error).toMatchObject({
      code: 'unsupported_type',
      message: 'Only PDF, DOCX, TXT and Markdown files can be uploaded.',
    });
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
    expect(db.setVersionStatus).toHaveBeenCalledWith(userId, versionId, 'failed', {
      error: 'could not queue processing',
      expectedStatus: 'pending',
    });
  });

  it('leaves a version the worker already advanced alone when enqueue rejects after storing the job', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = inlineQueue();
    // Redis stored the job and the worker ran it, but the reply to the add was lost.
    const enqueue = vi.fn(async (job: Parameters<JobQueue['enqueue']>[0]) => {
      await inner.enqueue(job);
      await inner.drain();
      throw new Error('connection reset');
    });
    const s = await start({ queue: { ...inner, enqueue } });
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('queue_unavailable');
    const [versionId] = storedFiles(userId);
    expect(await versionRow(versionId!)).toEqual({ status: 'ready', error: null });
    const list = await request(s.server).get('/api/documents').set('x-test-user-id', userId);
    expect(DocumentSummary.array().parse(list.body)).toMatchObject([{ latestStatus: 'ready' }]);
  });

  it('logs only the version id and the queue error class and code when enqueue rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = inlineQueue();
    const userId = randomUUID();
    // ioredis attaches the failed command's args (the job data, with the userId) to its errors.
    const queueError = Object.assign(new Error(`EVALSHA failed for {"userId":"${userId}"}`), {
      code: 'ECONNRESET',
      command: { name: 'evalsha', args: [JSON.stringify({ userId })] },
    });
    const enqueue = vi.fn(() => Promise.reject(queueError));
    const s = await start({ queue: { ...inner, enqueue } });

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(503);
    const [versionId] = storedFiles(userId);
    const log = consoleError.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(log).toContain(`could not queue version ${versionId}: Error (code ECONNRESET)`);
    expect(log).not.toContain(userId);
    expect(log).not.toContain('EVALSHA failed');
  });

  it('leaves a version the worker is already processing alone when enqueue rejects after storing the job', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const actual = await vi.importActual<typeof import('@askmydoc/db')>('@askmydoc/db');
    const inner = inlineQueue();
    // The worker picked the stored job up before the add's reply was lost.
    const enqueue = vi.fn(async ({ userId, versionId }: Parameters<JobQueue['enqueue']>[0]) => {
      await actual.setVersionStatus(userId, versionId, 'processing');
      throw new Error('connection reset');
    });
    const s = await start({ queue: { ...inner, enqueue } });
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('queue_unavailable');
    const [versionId] = storedFiles(userId);
    expect(await versionRow(versionId!)).toEqual({ status: 'processing', error: null });
  });

  it('still answers 503 queue_unavailable when the failed write throws, leaving the version pending', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = inlineQueue();
    const enqueue = vi.fn(() => Promise.reject(new Error('redis down')));
    vi.mocked(db.setVersionStatus).mockRejectedValueOnce(new Error('db down'));
    const s = await start({ queue: { ...inner, enqueue } });
    const userId = randomUUID();

    const res = await upload(s, userId, { name: 'bike.txt' });

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('queue_unavailable');
    const [versionId] = storedFiles(userId);
    expect(await versionRow(versionId!)).toEqual({ status: 'pending', error: null });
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

  // Busboy defaults a part without Content-Type to text/plain, and resolveMime trusts a known
  // mime over the extension, so such a Markdown file is stored as plain text.
  it('stores a Markdown part sent without a Content-Type as text/plain', async () => {
    const s = await start();
    const body = [
      '--xyz',
      'Content-Disposition: form-data; name="file"; filename="sourdough-recipe.md"',
      '',
      '# Sourdough',
      '--xyz--',
      '',
    ].join('\r\n');

    const res = await rawUpload(s, 'multipart/form-data; boundary=xyz', body);

    expect(res.status).toBe(201);
    expect(DocumentDetail.parse(res.body).versions[0]!.mime).toBe('text/plain');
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

async function readyDocument(s: StartedServer, userId: string, name = 'bike.txt') {
  const res = await upload(s, userId, { name });
  await s.queue.drain();
  return DocumentDetail.parse(res.body);
}

async function addVersion(documentId: string, userId: string, versionNo: number, status: string) {
  const id = randomUUID();
  await ownerDb().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${id}, ${documentId}, ${userId}, ${versionNo}, ${`v${versionNo}.txt`}, 'text/plain', 3, 'x', ${status})`);
  return id;
}

function getDocument(s: StartedServer, userId: string, id: string) {
  return request(s.server).get(`/api/documents/${id}`).set('x-test-user-id', userId);
}

function patchDocument(s: StartedServer, userId: string, id: string, body: object) {
  return request(s.server).patch(`/api/documents/${id}`).set('x-test-user-id', userId).send(body);
}

describe('GET /api/documents/:id', () => {
  it('answers the document with its versions, the active one first, then newest first', async () => {
    const s = await start();
    const userId = randomUUID();
    const created = await readyDocument(s, userId);
    const v1 = created.versions[0]!.id;
    const v2 = await addVersion(created.id, userId, 2, 'failed');
    const v3 = await addVersion(created.id, userId, 3, 'pending');

    const res = await getDocument(s, userId, created.id);

    expect(res.status).toBe(200);
    const detail = DocumentDetail.parse(res.body);
    expect(detail).toMatchObject({ id: created.id, title: 'bike.txt', state: 'active' });
    expect(detail.activeVersion).toMatchObject({ id: v1, status: 'ready', isActive: true });
    expect(detail.latestStatus).toBe('pending');
    expect(detail.versions.map((v) => [v.id, v.isActive])).toEqual([
      [v1, true],
      [v3, false],
      [v2, false],
    ]);
  });

  it("answers 404 not_found for another user's document and for an unknown id", async () => {
    const s = await start();
    const created = await readyDocument(s, randomUUID());
    for (const res of [
      await getDocument(s, randomUUID(), created.id),
      await getDocument(s, randomUUID(), randomUUID()),
    ]) {
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }
  });

  it('answers 404 not_found for a non-uuid id without querying', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const res = await getDocument(s, randomUUID(), 'not-a-uuid');
    expect(res.status).toBe(404);
    expect(ApiError.parse(res.body).error.code).toBe('not_found');
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/documents/:id', () => {
  it('renames a document', async () => {
    const s = await start();
    const userId = randomUUID();
    const created = await readyDocument(s, userId);

    const res = await patchDocument(s, userId, created.id, { title: '  House rules ' });

    expect(res.status).toBe(200);
    const detail = DocumentDetail.parse(res.body);
    expect(detail).toMatchObject({ title: 'House rules', state: 'active' });
    expect(detail.versions).toHaveLength(1);
    expect(detail.activeVersion).toMatchObject({ id: created.versions[0]!.id });
  });

  it('disables and re-enables a document', async () => {
    const s = await start();
    const userId = randomUUID();
    const created = await readyDocument(s, userId);

    const off = await patchDocument(s, userId, created.id, { state: 'disabled' });
    expect(off.status).toBe(200);
    expect(DocumentDetail.parse(off.body)).toMatchObject({ title: 'bike.txt', state: 'disabled' });

    const on = await patchDocument(s, userId, created.id, { state: 'active' });
    expect(DocumentDetail.parse(on.body).state).toBe('active');
  });

  it('applies title and state together and ignores unknown keys', async () => {
    const s = await start();
    const userId = randomUUID();
    const created = await readyDocument(s, userId);

    const res = await patchDocument(s, userId, created.id, {
      title: 'Both',
      state: 'disabled',
      foo: 1,
    });

    expect(res.status).toBe(200);
    expect(DocumentDetail.parse(res.body)).toMatchObject({ title: 'Both', state: 'disabled' });
    const again = await getDocument(s, userId, created.id);
    expect(DocumentDetail.parse(again.body)).toMatchObject({ title: 'Both', state: 'disabled' });
  });

  it.each([
    ['an empty body', {}],
    ['only unknown keys', { foo: 1 }],
    ['an empty title', { title: '  ' }],
    ['a title over 200 characters', { title: 'a'.repeat(201) }],
    ['an unknown state', { state: 'archived' }],
    ['a valid title with an invalid state', { title: 'Fine', state: 'archived' }],
  ])('answers 400 validation for %s and changes nothing', async (_, body) => {
    const s = await start();
    const userId = randomUUID();
    const created = await readyDocument(s, userId);
    const before = DocumentDetail.parse((await getDocument(s, userId, created.id)).body);

    const res = await patchDocument(s, userId, created.id, body);

    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error.code).toBe('validation');
    const after = DocumentDetail.parse((await getDocument(s, userId, created.id)).body);
    expect(after).toEqual(before);
    expect(after).toMatchObject({ title: 'bike.txt', state: 'active' });
  });

  it("answers 404 not_found for another user's document, an unknown id and a non-uuid id", async () => {
    const s = await start();
    const owner = randomUUID();
    const created = await readyDocument(s, owner);
    for (const [userId, id] of [
      [randomUUID(), created.id],
      [owner, randomUUID()],
      [owner, 'not-a-uuid'],
    ] as const) {
      const res = await patchDocument(s, userId, id, { title: 'Stolen' });
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }
    const after = DocumentDetail.parse((await getDocument(s, owner, created.id)).body);
    expect(after.title).toBe('bike.txt');
  });

  it('disabling leaves a processing version alone: it still becomes ready and active', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fake = new FakeEmbedder(1024);
    const gated: Embedder = {
      dim: fake.dim,
      model: fake.model,
      embed: async (texts) => {
        await gate;
        return fake.embed(texts);
      },
    };
    const s = await start({ embedder: gated });
    const userId = randomUUID();
    const created = DocumentDetail.parse((await upload(s, userId, { name: 'bike.txt' })).body);
    const versionId = created.versions[0]!.id;
    await vi.waitFor(async () => expect((await versionRow(versionId))!.status).toBe('processing'));

    const res = await patchDocument(s, userId, created.id, { state: 'disabled' });
    expect(res.status).toBe(200);
    expect(DocumentDetail.parse(res.body).versions[0]).toMatchObject({ status: 'processing' });

    release();
    await s.queue.drain();

    const detail = DocumentDetail.parse((await getDocument(s, userId, created.id)).body);
    expect(detail.state).toBe('disabled');
    expect(detail.activeVersion).toMatchObject({ id: versionId, status: 'ready', isActive: true });
  });
});

describe('document routes without a user', () => {
  it.each(['get', 'patch'] as const)('%s /api/documents/:id answers 401', async (method) => {
    const s = await start();
    const res = await request(s.server)[method](`/api/documents/${randomUUID()}`).send({});
    expect(res.status).toBe(401);
  });
});
