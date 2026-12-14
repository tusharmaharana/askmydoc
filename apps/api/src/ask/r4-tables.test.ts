import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeParser,
  LocalFileStore,
  markVersionFailedAfterRetries,
  processVersion,
  toParsedPages,
  type ChatScript,
  type Embedder,
  type JobQueue,
  type VersionWarning,
} from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { AskResponse, DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

// R4 through the API: the budget's pages, as LlamaParse returned them, are chunked by the real
// chunker; a question about one table cell is answered from the whole table and cites its page.

const fixturePages = toParsedPages(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../packages/core/src/parser/__fixtures__/llamaparse-household-budget.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ),
);
const budgetPdf = readFileSync(
  new URL('../../../../fixtures/household-budget-2026.pdf', import.meta.url),
);
const ELECTRICITY_IN_MARCH = 'Electricity | 118.4 | 126.95 | 142.8';

// FakeEmbedder's bag of words can't tell that "March" is the "Mar" column (the question scores
// 0.03 against the table, under MIN_SCORE), which a real embedder would. This test is about
// chunks and pages, not ranking: every passage clears the similarity gate, and the keyword half
// of the search puts the electricity passages first.
const everyPassageClose: Embedder = {
  dim: 1024,
  model: 'fake-constant',
  embed: (texts) => Promise.resolve(texts.map(() => [1, ...new Array<number>(1023).fill(0)])),
};

let started: StartedServer | undefined;

beforeEach(truncateUserData);
afterEach(async () => {
  await started?.close();
  started = undefined;
});
afterAll(db.closeConnections);

// Throws rather than picking one, so a table split across passages fails the test.
const quotesTheElectricityRow: ChatScript = (messages) => {
  const tag = /<(passage_[0-9a-f]{8}) n="k">/.exec(messages[0]!.content)?.[1];
  if (!tag) throw new Error('expected the passage tag name in the system prompt');
  const block = new RegExp(`<${tag} n="(\\d+)">\\n([\\s\\S]*?)\\n</${tag}>`, 'g');
  const holding = [...messages.at(-1)!.content.matchAll(block)].filter(([, , text]) =>
    text!.includes('142.8'),
  );
  if (holding.length !== 1) throw new Error('expected exactly one passage with 142.8');
  return JSON.stringify({
    answer: 'Electricity in March was EUR 142.8.',
    citations: [{ passage: Number(holding[0]![1]), quote: ELECTRICITY_IN_MARCH }],
  });
};

function inlineQueue(): JobQueue {
  return createJobQueue({
    inline: true,
    onError: (error, job) =>
      void markVersionFailedAfterRetries({ setVersionStatus: db.setVersionStatus }, job, error),
  });
}

async function start(warnings: VersionWarning[] = []): Promise<StartedServer> {
  const models = {
    chat: new FakeChatModel(quotesTheElectricityRow),
    embedder: everyPassageClose,
  };
  const files = new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-uploads-')));
  started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models,
    queue: inlineQueue(),
    fileStore: files,
    registerJobHandlers: (queue) =>
      queue.register('process_version', (job) =>
        processVersion(
          {
            getVersion: db.getVersion,
            setVersionStatus: db.setVersionStatus,
            savePages: db.savePages,
            saveChunks: db.saveChunks,
            activateVersion: db.activateVersion,
            parser: new FakeParser(fixturePages, warnings),
            embedder: models.embedder,
            files,
          },
          job,
        ),
      ),
  });
  return started;
}

async function uploadBudget(s: StartedServer, userId: string) {
  const res = await request(s.server)
    .post('/api/documents')
    .set('x-test-user-id', userId)
    .attach('file', budgetPdf, {
      filename: 'household-budget-2026.pdf',
      contentType: 'application/pdf',
    });
  expect(res.status).toBe(201);
  await s.queue.drain();
  return DocumentDetail.parse(res.body);
}

async function documentDetail(s: StartedServer, userId: string, documentId: string) {
  const res = await request(s.server)
    .get(`/api/documents/${documentId}`)
    .set('x-test-user-id', userId);
  expect(res.status).toBe(200);
  return DocumentDetail.parse(res.body);
}

describe('R4: a table question is answered from the whole table, citing its page', () => {
  it('answers electricity in March from page 1 of the uploaded version', async () => {
    const s = await start();
    const userId = randomUUID();
    const uploaded = await uploadBudget(s, userId);
    const versionId = uploaded.versions[0]!.id;

    const res = await request(s.server)
      .post('/api/ask')
      .set('x-test-user-id', userId)
      .send({ question: 'What was electricity in March?' });

    expect(res.status).toBe(200);
    const answer = AskResponse.parse(res.body);
    expect(answer.refused).toBe(false);
    expect(answer.citations).toHaveLength(1);
    expect(answer.citations[0]).toMatchObject({
      documentId: uploaded.id,
      versionId,
      page: 1,
      quote: ELECTRICITY_IN_MARCH,
    });
  });

  it('reports the parser warning on the ready version', async () => {
    const s = await start(['tables_degraded']);
    const userId = randomUUID();
    const uploaded = await uploadBudget(s, userId);

    const detail = await documentDetail(s, userId, uploaded.id);

    expect(detail.versions[0]).toMatchObject({ status: 'ready', warnings: ['tables_degraded'] });
  });
});
