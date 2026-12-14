import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import {
  checkLlamaParseKey,
  ModelsUnavailableError,
  type FileStore,
  type Job,
} from '@askmydoc/core';
import { closeConnections } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logJobFailure, startServer, type StartedServer } from './server';
import { StartupError } from './startup';
import { failingEmbedder, testDeps, testEnv } from './test-deps';

// The boot key check would call the LlamaParse cloud (rule 7).
vi.mock('@askmydoc/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@askmydoc/core')>()),
  checkLlamaParseKey: vi.fn(),
}));

let started: StartedServer | undefined;

afterEach(async () => {
  await started?.close();
  started = undefined;
  vi.restoreAllMocks();
  vi.mocked(checkLlamaParseKey).mockReset();
});
afterAll(closeConnections);
beforeEach(truncateUserData);

function options(env: NodeJS.ProcessEnv, deps = testDeps()) {
  const { models, queue, fileStore } = deps;
  return { env: { NODE_ENV: 'test', ...env }, port: 0, models, queue, fileStore };
}

const githubEnv = { GITHUB_CLIENT_ID: 'client-id', GITHUB_CLIENT_SECRET: 'client-secret' };

// Counted from a client of its own: ownerDb() would reuse the very pool under test and hide it.
async function openDatabaseConnections(): Promise<number> {
  const probe = postgres(process.env.DATABASE_URL_OWNER as string, { max: 1, onnotice: () => {} });
  try {
    const [row] = await probe<{ n: number }[]>`
      select count(*)::int as n from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid()
        and backend_type = 'client backend'`;
    return row!.n;
  } finally {
    await probe.end();
  }
}

// Accepts connections and never answers, like a Redis that hangs; counts the sockets still open.
async function silentRedis(): Promise<{
  url: string;
  openSockets: () => number;
  stop: () => void;
}> {
  const sockets = new Set<Socket>();
  const listener = createServer((socket) => {
    sockets.add(socket);
    socket.resume();
    socket.on('close', () => sockets.delete(socket));
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as AddressInfo;
  return {
    url: `redis://127.0.0.1:${port}`,
    openSockets: () => sockets.size,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      listener.close();
    },
  };
}

function withoutQueue(env: NodeJS.ProcessEnv, deps = testDeps()) {
  const { models, fileStore } = deps;
  return { env: { NODE_ENV: 'test', ...env }, port: 0, models, fileStore };
}

async function pendingVersion(store?: FileStore): Promise<{ userId: string; versionId: string }> {
  const userId = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  const storagePath = store
    ? await store.put(userId, versionId, Buffer.from('Lubricate the chain every 300 km.'))
    : 'x';
  await ownerDb().execute(sql`insert into users (id, login) values (${userId}, 'x')`);
  await ownerDb().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Doc')`,
  );
  await ownerDb().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${versionId}, ${documentId}, ${userId}, 1, 'a.txt', 'text/plain', 1, ${storagePath}, 'pending')`);
  return { userId, versionId };
}

describe('startServer', () => {
  it('starts with the model server down and reports models down on /health', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = testDeps(failingEmbedder(new ModelsUnavailableError('connection refused')));
    started = await startServer(options(testEnv, deps));

    const res = await request(started.server).get('/api/health');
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
    started = await startServer(options(env));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/AUTH_MODE=fake.*any user/));
    const res = await request(started.server)
      .get('/api/documents')
      .set('x-test-user-id', randomUUID());
    expect(res.status).not.toBe(401);
  });

  // The test process itself runs with NODE_ENV=test; the middleware must follow the
  // environment the server was started with, not process.env.
  it('rejects the fake header when the injected env turns fake auth off', async () => {
    started = await startServer(options({ ...testEnv, ...githubEnv, NODE_ENV: 'production' }));
    const res = await request(started.server)
      .get('/api/documents')
      .set('x-test-user-id', randomUUID());
    expect(res.status).toBe(401);
  });

  it('listens on 127.0.0.1 unless API_HOST is set', async () => {
    started = await startServer(options(testEnv));
    expect((started.server.address() as AddressInfo).address).toBe('127.0.0.1');
    await started.close();

    started = await startServer(
      options({ ...testEnv, ...githubEnv, NODE_ENV: 'production', API_HOST: '0.0.0.0' }),
    );
    expect((started.server.address() as AddressInfo).address).toBe('0.0.0.0');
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
    started = await startServer({
      ...options(testEnv, deps),
      registerJobHandlers: (queue) =>
        queue.register('process_version', async (job) => {
          handled.push(job);
        }),
    });
    await deps.queue.drain();
    expect(handled).toEqual([{ kind: 'process_version', ...unfinished }]);
  });

  it.each(['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'])(
    'refuses to start with fake auth off and %s unset, before opening the database',
    async (missing) => {
      await closeConnections();
      const env = { ...testEnv, ...githubEnv, NODE_ENV: 'production', [missing]: '' };
      await expect(startServer(options(env))).rejects.toThrow(
        /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/,
      );
      await expect.poll(openDatabaseConnections).toBe(0);
    },
  );

  it('checks the GitHub env before the database', async () => {
    const env = { MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test', NODE_ENV: 'production' };
    await expect(startServer(options(env))).rejects.toThrow(
      /GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET/,
    );
  });

  it('refuses to start without REDIS_URL when no queue is given', async () => {
    await expect(startServer(withoutQueue({ ...testEnv, REDIS_URL: '' }))).rejects.toThrow(
      /REDIS_URL/,
    );
  });

  it('refuses to start when Redis is unreachable and closes the Redis and database connections', async () => {
    const redis = await silentRedis();
    try {
      await expect(startServer(withoutQueue({ ...testEnv, REDIS_URL: redis.url }))).rejects.toThrow(
        /Redis is not reachable/,
      );
      await vi.waitFor(() => expect(redis.openSockets()).toBe(0));
      await expect.poll(openDatabaseConnections).toBe(0);
    } finally {
      redis.stop();
    }
  });

  it('refuses to start when nothing listens at REDIS_URL', async () => {
    await expect(
      startServer(withoutQueue({ ...testEnv, REDIS_URL: 'redis://127.0.0.1:1' })),
    ).rejects.toThrow(/Redis is not reachable/);
  });

  it('checks the database before Redis', async () => {
    const env = {
      MODEL_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test',
      REDIS_URL: 'redis://127.0.0.1:1',
    };
    await expect(startServer(withoutQueue(env))).rejects.toThrow(/npm run reembed/);
  });

  it('runs the process_version pipeline by default', async () => {
    const deps = testDeps();
    const { userId, versionId } = await pendingVersion(deps.fileStore);
    started = await startServer(options(testEnv, deps));
    await deps.queue.drain();

    const [row] = await ownerDb().execute<{ status: string; chunks: number }>(sql`
      select status, (select count(*)::int from chunks where version_id = v.id) as chunks
      from document_versions v where id = ${versionId} and user_id = ${userId}`);
    expect(row).toEqual({ status: 'ready', chunks: 1 });
  });

  describe('LlamaParse', () => {
    const llamaEnv = { ...testEnv, LLAMA_CLOUD_API_KEY: 'llx-secret-key' };

    it.each(['600000', '700000'])(
      'refuses to start when LLAMA_PARSE_TIMEOUT_MS=%s is not below the job timeout',
      async (timeout) => {
        const env = { ...llamaEnv, LLAMA_PARSE_TIMEOUT_MS: timeout, JOB_TIMEOUT_MS: '600000' };
        const refusal = startServer(options(env));
        await expect(refusal).rejects.toBeInstanceOf(StartupError);
        await expect(refusal).rejects.toThrow(/LLAMA_PARSE_TIMEOUT_MS.*JOB_TIMEOUT_MS/);
        expect(checkLlamaParseKey).not.toHaveBeenCalled();
      },
    );

    it('starts and warns loudly when the key is rejected, without logging the key', async () => {
      vi.mocked(checkLlamaParseKey).mockResolvedValue('rejected');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      started = await startServer(options(llamaEnv));

      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            'LlamaParse key rejected; PDFs fall back to local text, DOCX fails',
          ),
        ),
      );
      expect(checkLlamaParseKey).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: 'llx-secret-key', timeoutMs: 300000 }),
      );
      expect(warn.mock.calls.flat().join(' ')).not.toContain('llx-secret-key');
      expect((await request(started.server).get('/api/health')).status).toBe(200);
    });

    it('starts and warns softly when LlamaParse is unreachable', async () => {
      vi.mocked(checkLlamaParseKey).mockResolvedValue('unreachable');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      started = await startServer(options(llamaEnv));

      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/LlamaParse.*unreachable/)),
      );
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('key rejected'));
      expect(warn.mock.calls.flat().join(' ')).not.toContain('llx-secret-key');
    });

    it('starts without waiting for the key check', async () => {
      vi.mocked(checkLlamaParseKey).mockReturnValue(new Promise(() => {}));
      started = await startServer(options(llamaEnv));
      expect(checkLlamaParseKey).toHaveBeenCalledOnce();
    });

    it('does not check a key when none is set', async () => {
      started = await startServer(options(testEnv));
      expect(checkLlamaParseKey).not.toHaveBeenCalled();
    });
  });

  describe.skipIf(!process.env.REDIS_URL)('on Redis (needs REDIS_URL)', () => {
    const bullQueue = { queueName: `server-${randomUUID()}`, prefix: 'askmydoc-test' };

    afterAll(async () => {
      const connection = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
      const stored = new Queue(bullQueue.queueName, { connection, prefix: bullQueue.prefix });
      await stored.obliterate({ force: true });
      await stored.close();
      await connection.quit();
    });

    it('registers handlers, starts the worker and re-adds unfinished versions to BullMQ', async () => {
      const unfinished = await pendingVersion();
      const handled: Job[] = [];
      started = await startServer({
        ...withoutQueue({ ...testEnv, REDIS_URL: process.env.REDIS_URL }),
        bullQueue,
        registerJobHandlers: (queue) =>
          queue.register('process_version', async (job) => {
            handled.push(job);
          }),
      });
      await started.queue.drain();
      expect(handled).toEqual([{ kind: 'process_version', ...unfinished }]);
    });
  });
});

describe('logJobFailure', () => {
  it('logs the job, the error class and its reason tag, never the message', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const job: Job = { kind: 'process_version', userId: 'u1', versionId: 'v1' };
    const error = Object.assign(new Error('SECRET DOCUMENT TEXT'), {
      reason: 'PostgresError 23505',
    });

    logJobFailure(error, job);
    logJobFailure(new ModelsUnavailableError('SECRET DOCUMENT TEXT'), job);

    const logged = consoleError.mock.calls.map((args) => args.join(' '));
    expect(logged).toEqual([
      'job process_version for version v1 failed: Error (PostgresError 23505)',
      'job process_version for version v1 failed: ModelsUnavailableError',
    ]);
  });
});
