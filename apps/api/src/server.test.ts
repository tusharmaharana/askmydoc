import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ModelsUnavailableError, type Job } from '@askmydoc/core';
import { closeConnections } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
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

  it('refuses to start with AUTH_MODE=fake and no NODE_ENV, as under npm start', async () => {
    const env = { ...testEnv, NODE_ENV: undefined, AUTH_MODE: 'fake' };
    await expect(startServer(options(env))).rejects.toThrow(/AUTH_MODE=fake/);
  });

  it('starts with AUTH_MODE=fake in development and warns loudly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { ...testEnv, NODE_ENV: 'development', AUTH_MODE: 'fake' };
    server = await startServer(options(env));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/AUTH_MODE=fake.*any user/));
    const res = await request(server).get('/api/documents').set('x-test-user-id', randomUUID());
    expect(res.status).not.toBe(401);
  });

  // The test process itself runs with NODE_ENV=test; the middleware must follow the
  // environment the server was started with, not process.env.
  it('rejects the fake header when the injected env turns fake auth off', async () => {
    server = await startServer(options({ ...testEnv, NODE_ENV: 'production' }));
    const res = await request(server).get('/api/documents').set('x-test-user-id', randomUUID());
    expect(res.status).toBe(401);
  });

  it('listens on 127.0.0.1 unless API_HOST is set', async () => {
    server = await startServer(options(testEnv));
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
    await new Promise((resolve) => server!.close(resolve));

    server = await startServer(
      options({ ...testEnv, NODE_ENV: 'production', API_HOST: '0.0.0.0' }),
    );
    expect((server.address() as AddressInfo).address).toBe('0.0.0.0');
  });

  it('refuses to start with AUTH_MODE=fake on a non-loopback API_HOST', async () => {
    const env = { ...testEnv, NODE_ENV: 'development', AUTH_MODE: 'fake', API_HOST: '0.0.0.0' };
    await expect(startServer(options(env))).rejects.toThrow(/API_HOST=0\.0\.0\.0/);
  });

  it('npm run dev starts the api with NODE_ENV=development', () => {
    const rootPackage = new URL('../../../package.json', import.meta.url);
    const { scripts } = JSON.parse(readFileSync(rootPackage, 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts.dev).toMatch(/NODE_ENV=development concurrently/);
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
