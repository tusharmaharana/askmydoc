import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeEmbedder,
  LocalFileStore,
  markVersionFailedAfterRetries,
} from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

const budgetPdf = readFileSync(
  new URL('../../../../fixtures/household-budget-2026.pdf', import.meta.url),
);

let started: StartedServer | undefined;

beforeEach(truncateUserData);
afterEach(async () => {
  await started?.close();
  started = undefined;
});
afterAll(db.closeConnections);

// No registerJobHandlers: the server's own parser wiring runs, and with no LLAMA_CLOUD_API_KEY
// in env it must parse the PDF locally, without any network call.
describe('PDF upload without a LlamaParse key', () => {
  it('becomes ready from the local text, flagged tables_degraded', async () => {
    expect(testEnv).not.toHaveProperty('LLAMA_CLOUD_API_KEY');
    started = await startServer({
      env: { NODE_ENV: 'test', ...testEnv },
      port: 0,
      models: { chat: new FakeChatModel(() => 'ok'), embedder: new FakeEmbedder(1024) },
      queue: createJobQueue({
        inline: true,
        onError: (error, job) =>
          void markVersionFailedAfterRetries({ setVersionStatus: db.setVersionStatus }, job, error),
      }),
      fileStore: new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'))),
    });
    const userId = randomUUID();

    const uploaded = await request(started.server)
      .post('/api/documents')
      .set('x-test-user-id', userId)
      .attach('file', budgetPdf, {
        filename: 'household-budget-2026.pdf',
        contentType: 'application/pdf',
      });
    expect(uploaded.status).toBe(201);
    await started.queue.drain();
    const res = await request(started.server)
      .get(`/api/documents/${DocumentDetail.parse(uploaded.body).id}`)
      .set('x-test-user-id', userId);

    expect(res.status).toBe(200);
    expect(DocumentDetail.parse(res.body).versions[0]).toMatchObject({
      status: 'ready',
      error: null,
      warnings: ['tables_degraded'],
      isActive: true,
    });
  });
});
