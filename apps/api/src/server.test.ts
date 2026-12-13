import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { ModelsUnavailableError, type Job } from '@askmydoc/core';
import { closeConnections, ownerDb } from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer } from './server';
import { failingEmbedder, testDeps, testEnv } from './test-deps';

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  vi.restoreAllMocks();
});
afterAll(closeConnections);
beforeEach(truncateUserData);

function options(env: NodeJS.ProcessEnv, deps = testDeps()) {
  const { models, queue, fileStore } = deps;
  return { env: { NODE_ENV: 'test', ...env }, port: 0, models, queue, fileStore };
}

async function pendingVersion(): Promise<{ userId: string; versionId: string }> {
  const userId = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${userId}, 'x')`);
  await ownerDb().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Doc')`,
  );
  await ownerDb().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${versionId}, ${documentId}, ${userId}, 1, 'a.txt', 'text/plain', 1, 'x', 'pending')`);
  return { userId, versionId };
}

describe('startServer', () => {
  it('starts with the model server down and reports models down on /health', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = testDeps(failingEmbedder(new ModelsUnavailableError('connection refused')));
    server = await startServer(options(testEnv, deps));

    const res = await request(server).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ db: 'up', models: 'down', provider: 'qwen-local' });
  });

  it('refuses to start when the preset does not match embedding_config', async () => {
    const env = { MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' };
    await expect(startServer(options(env))).rejects.toThrow(/npm run reembed/);
  });

  it('refuses to start with an unknown MODEL_PROVIDER', async () => {
    await expect(startServer(options({ MODEL_PROVIDER: 'gemini' }))).rejects.toThrow(/gemini/);
  });

  it('refuses to start with AUTH_MODE=fake in production', async () => {
    const env = { ...testEnv, NODE_ENV: 'production', AUTH_MODE: 'fake' };
    await expect(startServer(options(env))).rejects.toThrow(/AUTH_MODE/);
  });

  it('resumes unfinished versions after registering job handlers', async () => {
    const unfinished = await pendingVersion();
    const handled: Job[] = [];
    const deps = testDeps();
    server = await startServer({
      ...options(testEnv, deps),
      registerJobHandlers: (queue) =>
        queue.register('process_version', async (job) => {
          handled.push(job);
        }),
    });
    await deps.queue.drain();
    expect(handled).toEqual([{ kind: 'process_version', ...unfinished }]);
  });
});
