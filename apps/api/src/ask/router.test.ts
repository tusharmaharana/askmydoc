import { randomUUID } from 'node:crypto';
import {
  FakeChatModel,
  FakeEmbedder,
  ModelsUnavailableError,
  type ChatScript,
} from '@askmydoc/core';
import {
  activateVersion,
  closeConnections,
  createDocumentWithVersion,
  ensureUser,
  saveChunks,
  setVersionStatus,
} from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { ApiError, AskBody, AskResponse } from '@askmydoc/shared';
import { format } from 'node:util';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { failingEmbedder, testDeps } from '../test-deps';

const embedder = new FakeEmbedder(1024);
const BIKE_TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';
const QUESTION = 'Where is the bike rack?';

afterAll(closeConnections);
beforeEach(truncateUserData);

const citesPassageOne: ChatScript = () =>
  JSON.stringify({
    answer: 'Behind the kitchen.',
    citations: [{ passage: 1, quote: 'The bike rack is behind the kitchen.' }],
  });

function app(chat: ChatScript = citesPassageOne, deps = testDeps(embedder)) {
  return createApp({ ...deps, models: { ...deps.models, chat: new FakeChatModel(chat) } });
}

async function seedDocument(userId: string, text: string) {
  await ensureUser(userId);
  const versionId = randomUUID();
  const { document } = await createDocumentWithVersion(userId, {
    title: 'House rules',
    version: {
      id: versionId,
      filename: 'rules.txt',
      mime: 'text/plain',
      sizeBytes: text.length,
      storagePath: `${userId}/${versionId}`,
    },
  });
  const [embedding] = await embedder.embed([text]);
  await saveChunks(userId, versionId, [
    { page: 1, isTable: false, ordinal: 0, text, embedding: embedding! },
  ]);
  await setVersionStatus(userId, versionId, 'processing');
  await setVersionStatus(userId, versionId, 'ready');
  await activateVersion(userId, document.id, versionId);
  return { documentId: document.id, versionId };
}

function ask(a: ReturnType<typeof app>, userId: string, body: unknown = { question: QUESTION }) {
  return request(a)
    .post('/api/ask')
    .set('x-test-user-id', userId)
    .send(body as object);
}

describe('POST /api/ask', () => {
  it('answers with the quoted sentence of the stored chunk as its citation', async () => {
    const userA = randomUUID();
    const { documentId, versionId } = await seedDocument(userA, BIKE_TEXT);

    const res = await ask(app(), userA);

    expect(res.status).toBe(200);
    expect(AskResponse.parse(res.body)).toEqual({
      answer: 'Behind the kitchen.',
      refused: false,
      citations: [
        {
          documentId,
          documentTitle: 'House rules',
          versionId,
          versionNo: 1,
          page: 1,
          quote: 'The bike rack is behind the kitchen.',
        },
      ],
    });
  });

  it("refuses user B a question answered only by user A's document", async () => {
    const userA = randomUUID();
    const userB = randomUUID();
    await seedDocument(userA, BIKE_TEXT);

    const res = await ask(app(), userB);

    expect(res.status).toBe(200);
    expect(AskResponse.parse(res.body)).toEqual({
      answer: '',
      citations: [],
      refused: true,
      reason: 'no_evidence',
    });
  });

  it('refuses a user with no documents without calling the model', async () => {
    const userId = randomUUID();
    await ensureUser(userId);
    let chatCalls = 0;

    const res = await ask(
      app(() => {
        chatCalls += 1;
        return '{}';
      }),
      userId,
      { question: 'How often should I oil the bike chain?' },
    );

    expect(res.status).toBe(200);
    expect(AskResponse.parse(res.body)).toEqual({
      answer: '',
      citations: [],
      refused: true,
      reason: 'no_evidence',
    });
    expect(chatCalls).toBe(0);
  });

  it('refuses when the only citation quotes text absent from the stored chunk', async () => {
    const userA = randomUUID();
    await seedDocument(userA, BIKE_TEXT);
    const fabricated: ChatScript = () =>
      JSON.stringify({
        answer: 'In the garage.',
        citations: [{ passage: 1, quote: 'The bike rack is in the garage.' }],
      });

    const res = await ask(app(fabricated), userA);

    expect(res.status).toBe(200);
    expect(AskResponse.parse(res.body)).toEqual({
      answer: '',
      citations: [],
      refused: true,
      reason: 'no_evidence',
    });
  });

  it('refuses with invalid_model_reply when the model breaks the JSON contract', async () => {
    const userA = randomUUID();
    await seedDocument(userA, BIKE_TEXT);

    const res = await ask(
      app(() => 'Behind the kitchen.'),
      userA,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      answer: '',
      citations: [],
      refused: true,
      reason: 'invalid_model_reply',
    });
  });

  it('wraps the retrieved passages in passage blocks', async () => {
    const userA = randomUUID();
    await seedDocument(userA, BIKE_TEXT);
    let userMessage = '';
    let tag = '';

    await ask(
      app((messages) => {
        userMessage = messages.find((m) => m.role === 'user')!.content;
        tag = /<(\S+) n="k">/.exec(messages[0]!.content)![1]!;
        return citesPassageOne(messages);
      }),
      userA,
    );

    expect(tag).toMatch(/^passage_[0-9a-f]{8}$/);
    expect(userMessage).toContain(`<${tag} n="1">\n${BIKE_TEXT}\n</${tag}>`);
  });

  it('answers 503 models_unavailable when the model server is unreachable', async () => {
    const deps = testDeps(failingEmbedder(new ModelsUnavailableError('connection refused')));

    const res = await ask(app(citesPassageOne, deps), randomUUID());

    expect(res.status).toBe(503);
    expect(ApiError.parse(res.body).error.code).toBe('models_unavailable');
  });

  it('answers 500 internal without logging the question or its embedding when search fails', async () => {
    const userId = randomUUID();
    await seedDocument(userId, BIKE_TEXT);
    // An embedder whose dim disagrees with the stored chunks fails the search inside Postgres.
    const wrongDim = new FakeEmbedder(8);
    const question = 'Where is the zebrasentinel bike rack?';
    const [embedding] = await wrongDim.embed([question]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const res = await ask(app(citesPassageOne, testDeps(wrongDim)), userId, { question });

      expect(res.status).toBe(500);
      expect(ApiError.parse(res.body).error.code).toBe('internal');
      const output = logged.mock.calls.map((args) => format(...args)).join('\n');
      expect(output).toContain('SearchFailedError');
      expect(output).not.toContain('zebrasentinel');
      expect(output).not.toContain(JSON.stringify(embedding));
      expect(output).not.toContain(String(embedding!.find((x) => x !== 0)));
    } finally {
      logged.mockRestore();
    }
  });

  it.each([
    ['a missing question', {}],
    ['a blank question', { question: '   ' }],
    ['an over-long question', { question: 'x'.repeat(2001) }],
  ])('rejects %s with 400 validation', async (_, body) => {
    const res = await ask(app(), randomUUID(), body);
    expect(res.status).toBe(400);
    expect(ApiError.parse(res.body).error).toMatchObject({
      code: 'validation',
      message: `question must be 1 to ${AskBody.shape.question.maxLength} characters`,
    });
  });

  it('requires a signed-in user', async () => {
    const res = await request(app()).post('/api/ask').send({ question: QUESTION });
    expect(res.status).toBe(401);
  });
});
