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
  type ChatScript,
  type JobQueue,
} from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { AskResponse, DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

// R3 at the answer level: whatever the user does to versions through the API, /ask answers from
// the active version of an active document only. Completes the search-level proof in
// documents/r3-acceptance.test.ts.

const V1_TEXT = 'The parking limit is 10 cars.';
const V2_TEXT = 'The parking limit is 20 cars.';
const QUESTION = 'What is the parking limit?';

let started: StartedServer | undefined;

beforeEach(truncateUserData);
afterEach(async () => {
  await started?.close();
  started = undefined;
});
afterAll(db.closeConnections);

// Throws rather than picking one, so a leaked old version fails the test instead of being
// silently skipped over by the fake model.
const answersFromTheOnlyLimitPassage: ChatScript = (messages) => {
  const tag = /<(passage_[0-9a-f]{8}) n="k">/.exec(messages[0]!.content)?.[1];
  if (!tag) throw new Error('expected the passage tag name in the system prompt');
  const prompt = messages.at(-1)!.content;
  const block = new RegExp(`<${tag} n="(\\d+)">\\n([\\s\\S]*?)\\n</${tag}>`, 'g');
  const passages = [...prompt.matchAll(block)];
  const limits = passages.flatMap(([, n, text]) => {
    const match = /limit is (\d+)/.exec(text!);
    return match ? [{ passage: Number(n), limit: match[1]! }] : [];
  });
  if (limits.length !== 1) throw new Error('expected exactly one limit passage');
  const [{ passage, limit }] = limits as [(typeof limits)[number]];
  return JSON.stringify({
    answer: limit,
    citations: [{ passage, quote: `The parking limit is ${limit} cars` }],
  });
};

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
    models: {
      chat: new FakeChatModel(answersFromTheOnlyLimitPassage),
      embedder: new FakeEmbedder(1024),
    },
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

async function ask(s: StartedServer, userId: string) {
  const res = await request(s.server)
    .post('/api/ask')
    .set('x-test-user-id', userId)
    .send({ question: QUESTION });
  expect(res.status).toBe(200);
  return AskResponse.parse(res.body);
}

describe('R3: /ask answers only from the active version of an active document', () => {
  it('answers from the new version, then the rolled-back one, and refuses once disabled', async () => {
    const s = await start();
    const userId = randomUUID();

    const created = await upload(s, userId, '/api/documents', V1_TEXT);
    const documentId = created.id;
    const v1 = created.versions[0]!.id;
    const withV2 = await upload(s, userId, `/api/documents/${documentId}/versions`, V2_TEXT);
    const v2 = withV2.versions.find((v) => v.id !== v1)!.id;

    const fromV2 = await ask(s, userId);
    expect(fromV2.refused).toBe(false);
    expect(fromV2.answer).toContain('20');
    expect(fromV2.citations).toHaveLength(1);
    expect(fromV2.citations[0]).toMatchObject({ documentId, versionId: v2, versionNo: 2 });

    const rolledBack = await request(s.server)
      .post(`/api/documents/${documentId}/versions/${v1}/activate`)
      .set('x-test-user-id', userId);
    expect(rolledBack.status).toBe(200);

    const fromV1 = await ask(s, userId);
    expect(fromV1.refused).toBe(false);
    expect(fromV1.answer).toContain('10');
    expect(fromV1.citations).toHaveLength(1);
    expect(fromV1.citations[0]).toMatchObject({ documentId, versionId: v1, versionNo: 1 });

    const disabled = await request(s.server)
      .patch(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId)
      .send({ state: 'disabled' });
    expect(disabled.status).toBe(200);

    expect(await ask(s, userId)).toEqual({
      answer: '',
      citations: [],
      refused: true,
      reason: 'no_evidence',
    });
  });
});
