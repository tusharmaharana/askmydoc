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
import { cleanUpDeletedVersions } from './delete-cleanup';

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

// v2 is processed and takes over, so v1 is an inactive ready version with pages and chunks.
async function documentWithInactiveVersion(s: StartedServer, userId: string) {
  const { documentId, v1 } = await readyDocument(s, userId);
  const v2 = await storedVersion(userId, documentId);
  await s.queue.enqueue({ kind: 'process_version', userId, versionId: v2 });
  await s.queue.drain();
  return { documentId, v1, v2 };
}

function deleteVersion(s: StartedServer, userId: string, documentId: string, versionId: string) {
  return request(s.server)
    .delete(`/api/documents/${documentId}/versions/${versionId}`)
    .set('x-test-user-id', userId);
}

async function rowCounts(versionId: string) {
  const [row] = await ownerDb().execute<{ versions: number; pages: number; chunks: number }>(sql`
    select
      (select count(*)::int from document_versions where id = ${versionId}) as versions,
      (select count(*)::int from version_pages where version_id = ${versionId}) as pages,
      (select count(*)::int from chunks where version_id = ${versionId}) as chunks`);
  return row!;
}

function storedFile(userId: string, versionId: string): boolean {
  return existsSync(join(uploadsRoot, userId, versionId));
}

function logged(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
}

describe('DELETE /api/documents/:id/versions/:vid', () => {
  it('deletes an inactive version: no rows, no file, no queued job (rule 5)', async () => {
    const s = await start();
    const removeJobs = vi.spyOn(s.queue, 'removeJobs');
    const userId = randomUUID();
    const { documentId, v1, v2 } = await documentWithInactiveVersion(s, userId);
    const before = await rowCounts(v1);
    expect(before.versions).toBe(1);
    expect(before.pages).toBeGreaterThan(0);
    expect(before.chunks).toBeGreaterThan(0);
    expect(storedFile(userId, v1)).toBe(true);

    const res = await deleteVersion(s, userId, documentId, v1);

    expect(res.status).toBe(204);
    expect(await rowCounts(v1)).toEqual({ versions: 0, pages: 0, chunks: 0 });
    expect(storedFile(userId, v1)).toBe(false);
    expect(readdirSync(join(uploadsRoot, userId))).toEqual([v2]);
    expect(removeJobs).toHaveBeenCalledWith(v1);
    const detail = await request(s.server)
      .get(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId);
    expect(DocumentDetail.parse(detail.body).versions.map((v) => v.id)).toEqual([v2]);
  });

  it.each(['pending', 'processing'])(
    'answers 409 processing for a %s version and deletes nothing',
    async (status) => {
      const s = await start();
      const removeJobs = vi.spyOn(s.queue, 'removeJobs');
      const userId = randomUUID();
      const { documentId } = await readyDocument(s, userId);
      const v2 = await storedVersion(userId, documentId);
      await ownerDb().execute(
        sql`update document_versions set status = ${status} where id = ${v2}`,
      );

      const res = await deleteVersion(s, userId, documentId, v2);

      expect(res.status).toBe(409);
      expect(ApiError.parse(res.body).error.code).toBe('processing');
      expect((await rowCounts(v2)).versions).toBe(1);
      expect(storedFile(userId, v2)).toBe(true);
      expect(removeJobs).not.toHaveBeenCalled();
    },
  );

  it('answers 409 conflict for the active version and deletes nothing', async () => {
    const s = await start();
    const removeJobs = vi.spyOn(s.queue, 'removeJobs');
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);

    const res = await deleteVersion(s, userId, documentId, v1);

    expect(res.status).toBe(409);
    expect(ApiError.parse(res.body).error.code).toBe('conflict');
    const counts = await rowCounts(v1);
    expect(counts.versions).toBe(1);
    expect(counts.chunks).toBeGreaterThan(0);
    expect(storedFile(userId, v1)).toBe(true);
    expect(removeJobs).not.toHaveBeenCalled();
  });

  it("answers 404 not_found for unknown ids, another document's version, another user's ids and non-uuid ids", async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const removeJobs = vi.spyOn(s.queue, 'removeJobs');
    const owner = randomUUID();
    const { documentId, v1 } = await documentWithInactiveVersion(s, owner);
    const { documentId: otherDocument } = await readyDocument(s, owner);

    for (const [userId, id, vid] of [
      [owner, documentId, randomUUID()],
      [owner, randomUUID(), v1],
      [owner, otherDocument, v1],
      [randomUUID(), documentId, v1],
      [owner, documentId, 'not-a-uuid'],
      [owner, 'not-a-uuid', v1],
    ] as const) {
      const res = await deleteVersion(s, userId, id, vid);
      expect(res.status).toBe(404);
      expect(ApiError.parse(res.body).error.code).toBe('not_found');
    }
    expect((await rowCounts(v1)).versions).toBe(1);
    expect(storedFile(owner, v1)).toBe(true);
    expect(removeJobs).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('still answers 204 when the file delete and job removal fail, logging only the version id', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await documentWithInactiveVersion(s, userId);
    const secret = `disk full at ${uploadsRoot}/${userId}/${v1}: ${TEXT}`;
    vi.spyOn(files, 'delete').mockRejectedValueOnce(new Error(secret));
    vi.spyOn(s.queue, 'removeJobs').mockRejectedValueOnce(new Error(secret));

    const res = await deleteVersion(s, userId, documentId, v1);

    expect(res.status).toBe(204);
    expect(await rowCounts(v1)).toEqual({ versions: 0, pages: 0, chunks: 0 });
    const log = logged(consoleError);
    expect(consoleError).toHaveBeenCalledTimes(2);
    expect(log).toContain(v1);
    expect(log).not.toContain(userId);
    expect(log).not.toContain(uploadsRoot);
    expect(log).not.toContain('disk full');
    expect(log).not.toContain(TEXT);
  });

  it('answers 401 without a user', async () => {
    const s = await start();
    const res = await request(s.server).delete(
      `/api/documents/${randomUUID()}/versions/${randomUUID()}`,
    );
    expect(res.status).toBe(401);
  });

  describe.skipIf(!process.env.REDIS_URL)('on Redis (needs REDIS_URL)', () => {
    const bullQueue = { queueName: `delete-version-${randomUUID()}`, prefix: 'askmydoc-test' };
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

    it('leaves no key or event-stream entry in Redis that contains a deleted failed version id', async () => {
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

      const res = await deleteVersion(s, userId, documentId, v1);

      expect(res.status).toBe(204);
      expect(await rowCounts(v1)).toEqual({ versions: 0, pages: 0, chunks: 0 });
      expect(storedFile(userId, v1)).toBe(false);
      expect(await redisEntriesWith(v1)).toEqual([]);
    });

    it('leaves no key or event-stream entry in Redis that contains a deleted version that reached ready', async () => {
      const s = await start({
        queue: undefined,
        env: { NODE_ENV: 'test', ...testEnv, REDIS_URL: process.env.REDIS_URL },
        bullQueue,
      });
      const userId = randomUUID();
      const { documentId, v1 } = await readyDocument(s, userId);
      const v2 = await storedVersion(userId, documentId);
      await s.queue.enqueue({ kind: 'process_version', userId, versionId: v2 });
      // v2 takes over, so v1 is an inactive ready version whose job completed.
      await vi.waitFor(async () => {
        const [row] = await ownerDb().execute<{ activeVersionId: string | null }>(
          sql`select active_version_id as "activeVersionId" from documents where id = ${documentId}`,
        );
        expect(row!.activeVersionId).toBe(v2);
        const [v1Row] = await ownerDb().execute<{ status: string }>(
          sql`select status from document_versions where id = ${v1}`,
        );
        expect(v1Row!.status).toBe('ready');
      });
      expect(await redisEntriesWith(v1)).not.toEqual([]);

      const res = await deleteVersion(s, userId, documentId, v1);

      expect(res.status).toBe(204);
      expect(await rowCounts(v1)).toEqual({ versions: 0, pages: 0, chunks: 0 });
      expect(storedFile(userId, v1)).toBe(false);
      expect(await redisEntriesWith(v1)).toEqual([]);
    });
  });
});

describe('cleanUpDeletedVersions', () => {
  it('deletes every file before removing any job, and keeps going past failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const calls: string[] = [];
    await cleanUpDeletedVersions(
      {
        fileStore: {
          delete: async (path: string) => {
            calls.push(`file ${path}`);
            if (path === 'p1') throw new Error('gone');
          },
        },
        queue: {
          removeJobs: async (id: string) => {
            calls.push(`jobs ${id}`);
            if (id === 'v1') throw new Error('down');
          },
        },
      },
      [
        { id: 'v1', storagePath: 'p1' },
        { id: 'v2', storagePath: 'p2' },
      ],
    );
    expect(calls).toEqual(['file p1', 'file p2', 'jobs v1', 'jobs v2']);
  });
});
