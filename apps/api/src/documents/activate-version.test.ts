import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeEmbedder,
  LocalFileStore,
  markVersionFailedAfterRetries,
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

const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';

let started: StartedServer | undefined;
let files: LocalFileStore;

beforeEach(async () => {
  await truncateUserData();
  files = new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-uploads-')));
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

async function start(): Promise<StartedServer> {
  started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models: { chat: new FakeChatModel(() => 'ok'), embedder: new FakeEmbedder(1024) },
    queue: inlineQueue(),
    fileStore: files,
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

async function storedVersion(userId: string, documentId: string) {
  const id = randomUUID();
  const storagePath = await files.put(userId, id, Buffer.from(TEXT));
  await db.createVersion(userId, {
    id,
    documentId,
    filename: 'bike-v2.txt',
    mime: 'text/plain',
    sizeBytes: TEXT.length,
    storagePath,
  });
  return id;
}

// v2 is processed and takes over from v1.
async function documentWithTwoReadyVersions(s: StartedServer, userId: string) {
  const { documentId, v1 } = await readyDocument(s, userId);
  const v2 = await storedVersion(userId, documentId);
  await s.queue.enqueue({ kind: 'process_version', userId, versionId: v2 });
  await s.queue.drain();
  return { documentId, v1, v2 };
}

function activate(s: StartedServer, userId: string, documentId: string, versionId: string) {
  return request(s.server)
    .post(`/api/documents/${documentId}/versions/${versionId}/activate`)
    .set('x-test-user-id', userId);
}

async function activeVersionId(documentId: string): Promise<string | null> {
  const [row] = await ownerDb().execute<{ active_version_id: string | null }>(
    sql`select active_version_id from documents where id = ${documentId}`,
  );
  return row!.active_version_id;
}

describe('POST /api/documents/:id/versions/:vid/activate', () => {
  it('rolls back: activating v1 while v2 is active answers 200 with v1 active', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1, v2 } = await documentWithTwoReadyVersions(s, userId);
    expect(await activeVersionId(documentId)).toBe(v2);

    const res = await activate(s, userId, documentId, v1);

    expect(res.status).toBe(200);
    const detail = DocumentDetail.parse(res.body);
    expect(detail.activeVersion?.id).toBe(v1);
    expect(detail.versions.map((v) => [v.id, v.isActive])).toEqual([
      [v1, true],
      [v2, false],
    ]);
    expect(await activeVersionId(documentId)).toBe(v1);
  });

  it('answers 200 for the already-active version', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);

    const res = await activate(s, userId, documentId, v1);

    expect(res.status).toBe(200);
    expect(DocumentDetail.parse(res.body).activeVersion?.id).toBe(v1);
  });

  it('works on a disabled document, which stays disabled', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await documentWithTwoReadyVersions(s, userId);
    const patched = await request(s.server)
      .patch(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId)
      .send({ state: 'disabled' });
    expect(patched.status).toBe(200);

    const res = await activate(s, userId, documentId, v1);

    expect(res.status).toBe(200);
    const detail = DocumentDetail.parse(res.body);
    expect(detail.state).toBe('disabled');
    expect(detail.activeVersion?.id).toBe(v1);
  });

  it.each(['pending', 'processing', 'failed'])(
    'answers 409 conflict for a %s version and changes nothing',
    async (status) => {
      const s = await start();
      const userId = randomUUID();
      const { documentId, v1 } = await readyDocument(s, userId);
      const v2 = await storedVersion(userId, documentId);
      await ownerDb().execute(
        sql`update document_versions set status = ${status} where id = ${v2}`,
      );

      const res = await activate(s, userId, documentId, v2);

      expect(res.status).toBe(409);
      expect(ApiError.parse(res.body).error.code).toBe('conflict');
      expect(await activeVersionId(documentId)).toBe(v1);
    },
  );

  it("answers 404 not_found for unknown ids, another document's version, another user's ids and non-uuid ids", async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const owner = randomUUID();
    const { documentId, v1, v2 } = await documentWithTwoReadyVersions(s, owner);
    const { documentId: otherDocument } = await readyDocument(s, owner);

    for (const [userId, id, vid] of [
      [owner, documentId, randomUUID()],
      [owner, randomUUID(), v1],
      [owner, otherDocument, v1],
      [randomUUID(), documentId, v1],
      [owner, documentId, 'not-a-uuid'],
      [owner, 'not-a-uuid', v1],
    ] as const) {
      const res = await activate(s, userId, id, vid);
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }
    expect(await activeVersionId(documentId)).toBe(v2);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('answers 401 without a user', async () => {
    const s = await start();
    const res = await request(s.server).post(
      `/api/documents/${randomUUID()}/versions/${randomUUID()}/activate`,
    );
    expect(res.status).toBe(401);
  });
});
