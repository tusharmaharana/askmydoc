import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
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
import { Queue, UnrecoverableError } from 'bullmq';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer, type StartedServer, type ServerOptions } from '../server';
import { testEnv } from '../test-deps';

const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';

let started: StartedServer | undefined;
let uploadsRoot: string;
let files: LocalFileStore;

beforeEach(async () => {
  await truncateUserData();
  uploadsRoot = mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'));
  files = new LocalFileStore(uploadsRoot);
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

async function start(options: Partial<ServerOptions> = {}): Promise<StartedServer> {
  started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models: { chat: new FakeChatModel(() => 'ok'), embedder: new FakeEmbedder(1024) },
    queue: inlineQueue(),
    fileStore: files,
    ...options,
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

// v2 is processed and takes over, so the document has two ready versions with pages and chunks.
async function documentWithTwoVersions(s: StartedServer, userId: string) {
  const { documentId, v1 } = await readyDocument(s, userId);
  const v2 = await storedVersion(userId, documentId);
  await s.queue.enqueue({ kind: 'process_version', userId, versionId: v2 });
  await s.queue.drain();
  return { documentId, v1, v2 };
}

function deleteDocument(s: StartedServer, userId: string, documentId: string) {
  return request(s.server).delete(`/api/documents/${documentId}`).set('x-test-user-id', userId);
}

async function rowCounts(documentId: string, versionIds: string[]) {
  const ids = sql.join(
    versionIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const [row] = await ownerDb().execute<{
    documents: number;
    versions: number;
    pages: number;
    chunks: number;
  }>(sql`
    select
      (select count(*)::int from documents where id = ${documentId}) as documents,
      (select count(*)::int from document_versions
        where document_id = ${documentId} or id in (${ids})) as versions,
      (select count(*)::int from version_pages where version_id in (${ids})) as pages,
      (select count(*)::int from chunks where version_id in (${ids})) as chunks`);
  return row!;
}

function storedFile(userId: string, versionId: string): boolean {
  return existsSync(join(uploadsRoot, userId, versionId));
}

function logged(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
}

describe('DELETE /api/documents/:id', () => {
  it('deletes the document: no rows in any table, no files, no queued jobs (rule 5)', async () => {
    const s = await start();
    const removeJobs = vi.spyOn(s.queue, 'removeJobs');
    const userId = randomUUID();
    const { documentId, v1, v2 } = await documentWithTwoVersions(s, userId);
    const before = await rowCounts(documentId, [v1, v2]);
    expect(before).toMatchObject({ documents: 1, versions: 2 });
    expect(before.pages).toBeGreaterThan(0);
    expect(before.chunks).toBeGreaterThan(0);
    expect(storedFile(userId, v1) && storedFile(userId, v2)).toBe(true);

    const res = await deleteDocument(s, userId, documentId);

    expect(res.status).toBe(204);
    expect(await rowCounts(documentId, [v1, v2])).toEqual({
      documents: 0,
      versions: 0,
      pages: 0,
      chunks: 0,
    });
    expect(readdirSync(uploadsRoot, { recursive: true })).toEqual([]);
    expect(removeJobs).toHaveBeenCalledTimes(2);
    expect(removeJobs).toHaveBeenCalledWith(v1);
    expect(removeJobs).toHaveBeenCalledWith(v2);
    const detail = await request(s.server)
      .get(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId);
    expect(detail.status).toBe(404);
  });

  it('deletes a disabled document', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    const patched = await request(s.server)
      .patch(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId)
      .send({ state: 'disabled' });
    expect(patched.status).toBe(200);

    const res = await deleteDocument(s, userId, documentId);

    expect(res.status).toBe(204);
    expect(await rowCounts(documentId, [v1])).toEqual({
      documents: 0,
      versions: 0,
      pages: 0,
      chunks: 0,
    });
    expect(storedFile(userId, v1)).toBe(false);
  });

  it.each(['pending', 'processing'])(
    'answers 409 processing while a version is %s and deletes nothing',
    async (status) => {
      const s = await start();
      const removeJobs = vi.spyOn(s.queue, 'removeJobs');
      const userId = randomUUID();
      const { documentId, v1 } = await readyDocument(s, userId);
      const v2 = await storedVersion(userId, documentId);
      await ownerDb().execute(
        sql`update document_versions set status = ${status} where id = ${v2}`,
      );

      const res = await deleteDocument(s, userId, documentId);

      expect(res.status).toBe(409);
      expect(ApiError.parse(res.body).error.code).toBe('processing');
      const counts = await rowCounts(documentId, [v1, v2]);
      expect(counts).toMatchObject({ documents: 1, versions: 2 });
      expect(counts.chunks).toBeGreaterThan(0);
      expect(storedFile(userId, v1) && storedFile(userId, v2)).toBe(true);
      expect(removeJobs).not.toHaveBeenCalled();
    },
  );

  it("answers 404 not_found for an unknown id, another user's document and a non-uuid id", async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const removeJobs = vi.spyOn(s.queue, 'removeJobs');
    const owner = randomUUID();
    const { documentId, v1 } = await readyDocument(s, owner);

    for (const [userId, id] of [
      [owner, randomUUID()],
      [randomUUID(), documentId],
      [owner, 'not-a-uuid'],
    ] as const) {
      const res = await deleteDocument(s, userId, id);
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }
    expect(await rowCounts(documentId, [v1])).toMatchObject({ documents: 1, versions: 1 });
    expect(storedFile(owner, v1)).toBe(true);
    expect(removeJobs).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('still answers 204 when file deletes and job removals fail, logging only version ids', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1, v2 } = await documentWithTwoVersions(s, userId);
    const secret = `disk full at ${uploadsRoot}/${userId}/${v1}: ${TEXT}`;
    vi.spyOn(files, 'delete').mockRejectedValue(new Error(secret));
    vi.spyOn(s.queue, 'removeJobs').mockRejectedValue(new Error(secret));

    const res = await deleteDocument(s, userId, documentId);

    expect(res.status).toBe(204);
    expect(await rowCounts(documentId, [v1, v2])).toEqual({
      documents: 0,
      versions: 0,
      pages: 0,
      chunks: 0,
    });
    const log = logged(consoleError);
    expect(consoleError).toHaveBeenCalledTimes(4);
    expect(log).toContain(v1);
    expect(log).toContain(v2);
    expect(log).not.toContain(userId);
    expect(log).not.toContain(documentId);
    expect(log).not.toContain(uploadsRoot);
    expect(log).not.toContain('disk full');
    expect(log).not.toContain(TEXT);
  });

  it('answers 401 without a user', async () => {
    const s = await start();
    const res = await request(s.server).delete(`/api/documents/${randomUUID()}`);
    expect(res.status).toBe(401);
  });

  describe.skipIf(!process.env.REDIS_URL)('on Redis (needs REDIS_URL)', () => {
    const bullQueue = { queueName: `delete-document-${randomUUID()}`, prefix: 'askmydoc-test' };
    const redis = () => new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });

    afterAll(async () => {
      const connection = redis();
      const stored = new Queue(bullQueue.queueName, { connection, prefix: bullQueue.prefix });
      await stored.obliterate({ force: true });
      await stored.close();
      await connection.quit();
    });

    async function redisEntriesWith(versionId: string): Promise<string[]> {
      const connection = redis();
      try {
        const keys = await connection.keys(`${bullQueue.prefix}:${bullQueue.queueName}:*`);
        const found = keys.filter((key) => key.includes(versionId));
        for (const key of keys) {
          if ((await connection.type(key)) !== 'stream') continue;
          for (const [entryId, fields] of await connection.xrange(key, '-', '+')) {
            if (fields.some((field) => field.includes(versionId))) found.push(`${key} ${entryId}`);
          }
        }
        return found;
      } finally {
        await connection.quit();
      }
    }

    it('leaves no key or event-stream entry in Redis that contains a deleted version id', async () => {
      const s = await start({
        queue: undefined,
        env: { NODE_ENV: 'test', ...testEnv, REDIS_URL: process.env.REDIS_URL },
        bullQueue,
        registerJobHandlers: (queue) =>
          queue.register('process_version', async () => {
            throw new UnrecoverableError('model unreachable');
          }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const userId = randomUUID();
      const { documentId, v1 } = await readyDocument(s, userId);
      await vi.waitFor(async () => {
        const [row] = await ownerDb().execute<{ status: string }>(
          sql`select status from document_versions where id = ${v1}`,
        );
        expect(row!.status).toBe('failed');
      });
      expect(await redisEntriesWith(v1)).not.toEqual([]);

      const res = await deleteDocument(s, userId, documentId);

      expect(res.status).toBe(204);
      expect(await rowCounts(documentId, [v1])).toEqual({
        documents: 0,
        versions: 0,
        pages: 0,
        chunks: 0,
      });
      expect(storedFile(userId, v1)).toBe(false);
      expect(await redisEntriesWith(v1)).toEqual([]);
    });
  });
});
