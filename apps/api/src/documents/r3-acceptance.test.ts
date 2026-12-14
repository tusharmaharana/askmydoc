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
import { truncateUserData } from '@askmydoc/db/testing';
import { DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

// R3: answers never come from an old version. Proven at search level: whatever the user does
// through the API, searchChunks only returns chunks of the active version of an active document.

const V1_TEXT = 'The parking limit is 10 cars.';
const V2_TEXT = 'The parking limit is 20 cars.';
const QUERY = 'What is the parking limit?';

const embedder = new FakeEmbedder(1024);
let started: StartedServer | undefined;

beforeEach(truncateUserData);
afterEach(async () => {
  await started?.close();
  started = undefined;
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
    models: { chat: new FakeChatModel(() => 'ok'), embedder },
    queue: inlineQueue(),
    fileStore: new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'))),
  });
  return started;
}

async function upload(s: StartedServer, userId: string, path: string, text: string) {
  const res = await request(s.server)
    .post(path)
    .set('x-test-user-id', userId)
    .attach('file', Buffer.from(text), { filename: 'parking.txt', contentType: 'text/plain' });
  expect(res.status).toBe(201);
  await s.queue.drain();
  return DocumentDetail.parse(res.body);
}

async function search(userId: string) {
  const [queryEmbedding] = await embedder.embed([QUERY]);
  const { hits } = await db.searchChunks(userId, queryEmbedding!, QUERY, 50);
  return hits.map((hit) => ({ versionId: hit.versionId, text: hit.text }));
}

describe('R3: search only sees the active version of an active document', () => {
  it('follows new versions, rollback, disable and enable, and never crosses users', async () => {
    const s = await start();
    const userId = randomUUID();
    const otherUser = randomUUID();

    const created = await upload(s, userId, '/api/documents', V1_TEXT);
    const documentId = created.id;
    const v1 = created.versions[0]!.id;
    expect(await search(userId)).toEqual([{ versionId: v1, text: V1_TEXT }]);

    const withV2 = await upload(s, userId, `/api/documents/${documentId}/versions`, V2_TEXT);
    const v2 = withV2.versions.find((v) => v.id !== v1)!.id;
    expect(await search(userId)).toEqual([{ versionId: v2, text: V2_TEXT }]);

    const rolledBack = await request(s.server)
      .post(`/api/documents/${documentId}/versions/${v1}/activate`)
      .set('x-test-user-id', userId);
    expect(rolledBack.status).toBe(200);
    expect(await search(userId)).toEqual([{ versionId: v1, text: V1_TEXT }]);

    const disabled = await request(s.server)
      .patch(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId)
      .send({ state: 'disabled' });
    expect(disabled.status).toBe(200);
    expect(await search(userId)).toEqual([]);

    const enabled = await request(s.server)
      .patch(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId)
      .send({ state: 'active' });
    expect(enabled.status).toBe(200);
    expect(await search(userId)).toEqual([{ versionId: v1, text: V1_TEXT }]);

    expect(await search(otherUser)).toEqual([]);
    await upload(s, otherUser, '/api/documents', 'Unrelated notes about the garden.');
    expect((await search(otherUser)).map((hit) => hit.text)).toEqual([
      'Unrelated notes about the garden.',
    ]);
    expect(await search(userId)).toEqual([{ versionId: v1, text: V1_TEXT }]);
  });
});
