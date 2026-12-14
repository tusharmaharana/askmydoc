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
import { ApiError, DocumentDetail } from '@askmydoc/shared';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

vi.mock('@askmydoc/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@askmydoc/db')>();
  return {
    ...actual,
    createVersion: vi.fn(actual.createVersion),
    setVersionStatus: vi.fn(actual.setVersionStatus),
  };
});

const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';
const TEXT_V2 = 'Bikes go in the shed now. The shed is behind the garage.';

let started: StartedServer | undefined;
let uploadsRoot: string;

beforeEach(async () => {
  await truncateUserData();
  vi.mocked(db.createVersion).mockClear();
  vi.mocked(db.setVersionStatus).mockClear();
  uploadsRoot = mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'));
});
afterEach(async () => {
  await started?.close();
  started = undefined;
  vi.restoreAllMocks();
});
afterAll(db.closeConnections);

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

async function readyDocument(s: StartedServer, userId: string) {
  const res = await request(s.server)
    .post('/api/documents')
    .set('x-test-user-id', userId)
    .attach('file', Buffer.from(TEXT), { filename: 'bike.txt', contentType: 'text/plain' });
  await s.queue.drain();
  const detail = DocumentDetail.parse(res.body);
  return { documentId: detail.id, v1: detail.versions[0]!.id };
}

function addVersion(
  s: StartedServer,
  userId: string,
  documentId: string,
  file: { name?: string; body?: Buffer | string; type?: string } = {},
) {
  return request(s.server)
    .post(`/api/documents/${documentId}/versions`)
    .set('x-test-user-id', userId)
    .attach('file', Buffer.from(file.body ?? TEXT_V2), {
      filename: file.name ?? 'bike-v2.txt',
      contentType: file.type ?? 'text/plain',
    });
}

function getDocument(s: StartedServer, userId: string, documentId: string) {
  return request(s.server).get(`/api/documents/${documentId}`).set('x-test-user-id', userId);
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

// An embedder that works until `fail` is flipped, so v1 becomes ready and v2 then fails.
function switchableEmbedder() {
  const fake = new FakeEmbedder(1024);
  const state = { fail: false };
  const embedder: Embedder = {
    dim: fake.dim,
    model: fake.model,
    embed: (texts) => (state.fail ? Promise.reject(new Error('boom')) : fake.embed(texts)),
  };
  return { embedder, state };
}

describe('POST /api/documents/:id/versions', () => {
  it('stores the file under the new version id, queues it and answers 201 with the document', async () => {
    const s = await start();
    const enqueue = vi.spyOn(s.queue, 'enqueue');
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);

    const res = await addVersion(s, userId, documentId);

    expect(res.status).toBe(201);
    const detail = DocumentDetail.parse(res.body);
    expect(detail.id).toBe(documentId);
    const added = detail.versions.find((version) => version.id !== v1)!;
    expect(added).toMatchObject({
      versionNo: 2,
      filename: 'bike-v2.txt',
      mime: 'text/plain',
      sizeBytes: TEXT_V2.length,
    });
    expect(storedFiles(userId).sort()).toEqual([v1, added.id].sort());
    expect(enqueue).toHaveBeenLastCalledWith({
      kind: 'process_version',
      userId,
      versionId: added.id,
    });

    await s.queue.drain();
    const after = DocumentDetail.parse((await getDocument(s, userId, documentId)).body);
    expect(after.activeVersion).toMatchObject({ id: added.id, status: 'ready' });
  });

  it('is allowed while another version is still processing', async () => {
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
    const created = await request(s.server)
      .post('/api/documents')
      .set('x-test-user-id', userId)
      .attach('file', Buffer.from(TEXT), { filename: 'bike.txt', contentType: 'text/plain' });
    const { id: documentId, versions } = DocumentDetail.parse(created.body);
    const v1 = versions[0]!.id;
    await vi.waitFor(async () => expect((await versionRow(v1))!.status).toBe('processing'));

    const res = await addVersion(s, userId, documentId);

    expect(res.status).toBe(201);
    expect(DocumentDetail.parse(res.body).versions).toHaveLength(2);
    release();
    await s.queue.drain();
    const after = DocumentDetail.parse((await getDocument(s, userId, documentId)).body);
    expect(after.activeVersion).toMatchObject({ versionNo: 2, status: 'ready' });
  });

  it('keeps the previous active version active when the new one fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { embedder, state } = switchableEmbedder();
    const s = await start({ embedder });
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    state.fail = true;

    const res = await addVersion(s, userId, documentId);
    expect(res.status).toBe(201);
    const added = DocumentDetail.parse(res.body).versions.find((v) => v.id !== v1)!;
    await s.queue.drain();
    await vi.waitFor(async () =>
      expect(await versionRow(added.id)).toEqual({ status: 'failed', error: 'processing failed' }),
    );

    const after = DocumentDetail.parse((await getDocument(s, userId, documentId)).body);
    expect(after.activeVersion).toMatchObject({ id: v1, status: 'ready', isActive: true });
    expect(after.latestStatus).toBe('failed');
  });

  it("answers 404 and deletes the stored file for an unknown or another user's document", async () => {
    const s = await start();
    const owner = randomUUID();
    const { documentId, v1 } = await readyDocument(s, owner);
    const stranger = randomUUID();

    for (const [userId, id] of [
      [stranger, documentId],
      [owner, randomUUID()],
    ] as const) {
      const res = await addVersion(s, userId, id);
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }

    expect(db.createVersion).toHaveBeenCalledTimes(2);
    expect(storedFiles(stranger)).toEqual([]);
    expect(storedFiles(owner)).toEqual([v1]);
    const after = DocumentDetail.parse((await getDocument(s, owner, documentId)).body);
    expect(after.versions.map((v) => v.id)).toEqual([v1]);
  });

  it('answers 404 for a non-uuid id without storing anything', async () => {
    const s = await start();
    const userId = randomUUID();

    const res = await addVersion(s, userId, 'not-a-uuid');

    expect(res.status).toBe(404);
    expect(ApiError.parse(res.body).error.code).toBe('not_found');
    expect(db.createVersion).not.toHaveBeenCalled();
    expect(storedFiles(userId)).toEqual([]);
  });

  it('deletes the stored file when the database write fails after it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    vi.mocked(db.createVersion).mockRejectedValueOnce(new Error('db down'));

    const res = await addVersion(s, userId, documentId);

    expect(res.status).toBe(500);
    expect(ApiError.parse(res.body).error.code).toBe('internal');
    expect(storedFiles(userId)).toEqual([v1]);
  });

  it.each([
    ['415 for an unsupported type', { name: 'bike.exe', type: 'application/x-msdownload' }, 415],
    ['400 without a file', null, 400],
  ] as const)('answers %s and stores nothing', async (_label, file, status) => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);

    const res = file
      ? await addVersion(s, userId, documentId, file)
      : await request(s.server)
          .post(`/api/documents/${documentId}/versions`)
          .set('x-test-user-id', userId)
          .field('title', 'no file');

    expect(res.status).toBe(status);
    expect(storedFiles(userId)).toEqual([v1]);
    expect(db.createVersion).not.toHaveBeenCalled();
  });

  it('marks the new version failed and answers 503 queue_unavailable when enqueue rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const inner = inlineQueue();
    let rejectNext = false;
    const enqueue = vi.fn((job: Parameters<JobQueue['enqueue']>[0]) =>
      rejectNext ? Promise.reject(new Error('redis down')) : inner.enqueue(job),
    );
    const s = await start({ queue: { ...inner, enqueue } });
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    rejectNext = true;

    const res = await addVersion(s, userId, documentId);

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('queue_unavailable');
    const versionId = storedFiles(userId).find((id) => id !== v1)!;
    expect(versionId).toBeDefined();
    expect(enqueue).toHaveBeenLastCalledWith({ kind: 'process_version', userId, versionId });
    expect(await versionRow(versionId)).toEqual({
      status: 'failed',
      error: 'could not queue processing',
    });
    expect(db.setVersionStatus).toHaveBeenCalledWith(userId, versionId, 'failed', {
      error: 'could not queue processing',
      expectedStatus: 'pending',
    });
    const after = DocumentDetail.parse((await getDocument(s, userId, documentId)).body);
    expect(after.activeVersion).toMatchObject({ id: v1, isActive: true });
  });

  it('answers 401 without a user', async () => {
    const s = await start();
    const res = await request(s.server)
      .post(`/api/documents/${randomUUID()}/versions`)
      .attach('file', Buffer.from(TEXT_V2), { filename: 'bike-v2.txt', contentType: 'text/plain' });
    expect(res.status).toBe(401);
  });
});
