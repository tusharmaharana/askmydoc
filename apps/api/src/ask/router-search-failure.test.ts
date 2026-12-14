import { randomUUID } from 'node:crypto';
import { format } from 'node:util';
import { FakeEmbedder } from '@askmydoc/core';
import { closeConnections, ensureUser } from '@askmydoc/db';
import { ApiError } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import { testDeps } from '../test-deps';

// Proves the router adds nothing of the question to what it logs: the stub's error is clean,
// as searchChunks' is (see search.test.ts), so any question text in the log came from /ask.
// The shared error handler logs only the error's class and code (#116), never its message.
const searchFailure = vi.hoisted(() => new Error('search failed: DrizzleQueryError (57014)'));

vi.mock('@askmydoc/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@askmydoc/db')>()),
  searchChunks: () => Promise.reject(searchFailure),
}));

afterAll(closeConnections);
afterEach(() => vi.restoreAllMocks());

it('answers 500 internal and logs no question text when search fails', async () => {
  const userId = randomUUID();
  await ensureUser(userId);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const question = 'What is the zebrasentinel door code?';

  const res = await request(createApp(testDeps(new FakeEmbedder(1024))))
    .post('/api/ask')
    .set('x-test-user-id', userId)
    .send({ question });

  expect(res.status).toBe(500);
  expect(ApiError.parse(res.body).error.code).toBe('internal');
  const output = logged.mock.calls.map((args) => format(...args)).join('\n');
  expect(output).toContain('unhandled error: Error');
  expect(output).not.toContain(searchFailure.message);
  expect(output).not.toContain('zebrasentinel');
});
