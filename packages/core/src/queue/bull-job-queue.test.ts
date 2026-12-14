import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { Queue, UnrecoverableError } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ConfigError } from '../config/env';
import {
  BullJobQueue,
  DEFAULT_JOB_TIMEOUT_MS,
  FAILED_JOB_RETENTION_SECONDS,
  pingRedis,
  readJobTimeoutMs,
  type BullJobQueueOptions,
  type QueuedJobState,
} from './bull-job-queue';
import type { Job } from './job-queue';

const redisUrl = process.env.REDIS_URL;
const prefix = 'askmydoc-test';
const documentText = 'SECRET DOCUMENT TEXT: the patient was diagnosed with';

function job(versionId: string, userId = 'user-1'): Job {
  return { kind: 'process_version', userId, versionId };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('readJobTimeoutMs', () => {
  it('defaults to 10 minutes when JOB_TIMEOUT_MS is unset or blank', () => {
    expect(DEFAULT_JOB_TIMEOUT_MS).toBe(600_000);
    expect(readJobTimeoutMs({})).toBe(600_000);
    expect(readJobTimeoutMs({ JOB_TIMEOUT_MS: '  ' })).toBe(600_000);
  });

  it('reads a positive integer number of milliseconds', () => {
    expect(readJobTimeoutMs({ JOB_TIMEOUT_MS: '1200000' })).toBe(1_200_000);
  });

  it.each(['0', '-5', '1.5', 'ten minutes'])('rejects JOB_TIMEOUT_MS=%s', (value) => {
    expect(() => readJobTimeoutMs({ JOB_TIMEOUT_MS: value })).toThrow(ConfigError);
    expect(() => readJobTimeoutMs({ JOB_TIMEOUT_MS: value })).toThrow(/JOB_TIMEOUT_MS/);
  });
});

describe('BullJobQueue without Redis', () => {
  it('rejects enqueue when Redis is unreachable', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const queue = new BullJobQueue({ url: 'redis://127.0.0.1:1', queueName: `q-${randomUUID()}` });
    try {
      await expect(queue.enqueue(job('v1'))).rejects.toThrow();
    } finally {
      await queue.close();
      consoleError.mockRestore();
    }
  });
});

describe('pingRedis without Redis', () => {
  it('rejects when nothing listens on the port', async () => {
    await expect(pingRedis('redis://127.0.0.1:1')).rejects.toThrow();
  });

  it('rejects after the timeout when the server never answers and leaves no connection open', async () => {
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => {
      sockets.add(socket);
      socket.resume();
      socket.on('close', () => sockets.delete(socket));
    });
    silent.listen(0, '127.0.0.1');
    await once(silent, 'listening');
    const { port } = silent.address() as { port: number };
    try {
      await expect(pingRedis(`redis://127.0.0.1:${port}`, 100)).rejects.toThrow();
      await vi.waitFor(() => expect(sockets.size).toBe(0));
      await sleep(200);
      expect(sockets.size).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      silent.close();
    }
  });
});

describe.skipIf(!redisUrl)('pingRedis (needs REDIS_URL)', () => {
  it('resolves when Redis answers', async () => {
    await expect(pingRedis(redisUrl as string)).resolves.toBeUndefined();
  });
});

describe.skipIf(!redisUrl)('BullJobQueue (needs REDIS_URL)', () => {
  const opened: BullJobQueue[] = [];
  const inspectors: Queue[] = [];
  const connections: Redis[] = [];

  function create(options: Partial<BullJobQueueOptions> = {}): {
    queue: BullJobQueue;
    stored: Queue;
  } {
    const queueName = `q-${randomUUID()}`;
    const queue = new BullJobQueue({
      url: redisUrl as string,
      queueName,
      prefix,
      backoffDelayMs: 10,
      onError: () => {},
      ...options,
    });
    opened.push(queue);
    const connection = new Redis(redisUrl as string, { maxRetriesPerRequest: null });
    connections.push(connection);
    // skipMetasUpdate: an inspector must not overwrite the queue's meta (its events maxLen).
    const stored = new Queue(queueName, { connection, prefix, skipMetasUpdate: true });
    inspectors.push(stored);
    return { queue, stored };
  }

  afterEach(async () => {
    for (const queue of opened.splice(0)) await queue.close();
    for (const stored of inspectors.splice(0)) {
      await stored.obliterate({ force: true });
      await stored.close();
    }
    for (const connection of connections.splice(0)) await connection.quit();
  });

  it('stores a job under the version id with the kind as its name and exactly { userId, versionId } as data', async () => {
    const { queue, stored } = create();

    await queue.enqueue(job('v1', 'alice'));

    const saved = await stored.getJob('v1');
    expect(saved?.name).toBe('process_version');
    expect(saved?.data).toStrictEqual({ userId: 'alice', versionId: 'v1' });
    expect(Object.keys(saved?.data ?? {})).toEqual(['userId', 'versionId']);
  });

  it('stores jobs with 3 attempts, exponential backoff, no completed jobs kept and failed jobs kept at most 24 h', async () => {
    const { queue, stored } = create();

    await queue.enqueue(job('v1'));

    const opts = (await stored.getJob('v1'))?.opts;
    expect(opts?.attempts).toBe(3);
    expect(opts?.backoff).toEqual({ type: 'exponential', delay: 10 });
    expect(opts?.removeOnComplete).toBe(true);
    expect(opts?.removeOnFail).toEqual({ age: FAILED_JOB_RETENTION_SECONDS });
    expect(FAILED_JOB_RETENTION_SECONDS).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it('runs the registered handler with the job and keeps no completed job', async () => {
    const { queue, stored } = create();
    const seen: Job[] = [];
    queue.register('process_version', async (ran) => {
      seen.push(ran);
    });
    await queue.start();

    await queue.enqueue(job('v1', 'alice'));
    await queue.drain();

    expect(seen).toEqual([job('v1', 'alice')]);
    expect(await stored.getJobState('v1')).toBe('unknown');
  });

  it('runs a job enqueued twice under the same version id once', async () => {
    const { queue } = create();
    const handler = vi.fn(async () => {
      await sleep(20);
    });
    queue.register('process_version', handler);

    await queue.enqueue(job('v1'));
    await queue.enqueue(job('v1'));
    await queue.start();
    await queue.drain();

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('runs one job at a time', async () => {
    const { queue } = create();
    let running = 0;
    let maxRunning = 0;
    const done: string[] = [];
    queue.register('process_version', async ({ versionId }) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await sleep(20);
      running -= 1;
      done.push(versionId);
    });
    await queue.start();

    for (const id of ['v1', 'v2', 'v3']) await queue.enqueue(job(id));
    await queue.drain();

    expect(done).toEqual(['v1', 'v2', 'v3']);
    expect(maxRunning).toBe(1);
  });

  it('drain waits for waiting, delayed and active jobs, including retries', async () => {
    const { queue } = create({ backoffDelayMs: 100 });
    let calls = 0;
    queue.register('process_version', async () => {
      calls += 1;
      if (calls === 1) throw new Error('model unreachable');
    });
    await queue.start();

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(calls).toBe(2);
  });

  it('resolves drain at once when the queue is empty', async () => {
    const { queue } = create();
    await queue.start();
    await expect(queue.drain()).resolves.toBeUndefined();
  });

  it('retries a failing handler and does not report a final failure when a later attempt succeeds', async () => {
    const onFinalFailure = vi.fn();
    const onError = vi.fn();
    const { queue } = create({ onFinalFailure, onError });
    let calls = 0;
    queue.register('process_version', async () => {
      calls += 1;
      if (calls < 3) throw new Error('model unreachable');
    });
    await queue.start();

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(calls).toBe(3);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onFinalFailure).not.toHaveBeenCalled();
  });

  it('calls onFinalFailure once with the job and the original error after the third failed attempt', async () => {
    const onFinalFailure = vi.fn();
    const { queue, stored } = create({ onFinalFailure });
    const failure = new Error('model unreachable');
    const handler = vi.fn(async () => {
      throw failure;
    });
    queue.register('process_version', handler);
    await queue.start();

    await queue.enqueue(job('v1', 'alice'));
    await queue.drain();

    expect(handler).toHaveBeenCalledTimes(3);
    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    expect(onFinalFailure).toHaveBeenCalledWith(job('v1', 'alice'), failure);
    expect(await stored.getJobState('v1')).toBe('failed');
  });

  it('keeps no handler error text in the failed job', async () => {
    const { queue, stored } = create();
    queue.register('process_version', async () => {
      throw new Error(documentText);
    });
    await queue.start();

    await queue.enqueue(job('v1', 'alice'));
    await queue.drain();

    const failed = await stored.getJob('v1');
    expect(failed?.failedReason).toBe('job failed');
    expect(failed?.stacktrace).toEqual([]);
    expect(failed?.returnvalue ?? null).toBeNull();
    expect(failed?.data).toStrictEqual({ userId: 'alice', versionId: 'v1' });
    expect(JSON.stringify(failed?.toJSON())).not.toContain('SECRET');
  });

  it('fails an attempt that runs longer than the job timeout with a generic reason', async () => {
    const onFinalFailure = vi.fn();
    const { queue, stored } = create({ jobTimeoutMs: 50, onFinalFailure });
    queue.register('process_version', () => sleep(300));
    await queue.start();

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    expect((await stored.getJob('v1'))?.failedReason).toBe('job timed out');
  });

  it('fails a job whose kind has no handler', async () => {
    const onFinalFailure = vi.fn();
    const { queue } = create({ onFinalFailure });
    await queue.start();

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(onFinalFailure).toHaveBeenCalledTimes(1);
  });

  it('reports a final failure when BullMQ fails a job before its last attempt', async () => {
    const onFinalFailure = vi.fn();
    const { queue, stored } = create({ onFinalFailure });
    const failure = new UnrecoverableError(documentText);
    const handler = vi.fn(async () => {
      throw failure;
    });
    queue.register('process_version', handler);
    await queue.start();

    await queue.enqueue(job('v1', 'alice'));
    await queue.drain();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(onFinalFailure).toHaveBeenCalledTimes(1);
    expect(onFinalFailure).toHaveBeenCalledWith(job('v1', 'alice'), failure);
    const failed = await stored.getJob('v1');
    expect(failed?.failedReason).toBe('job failed');
    expect(JSON.stringify(failed?.toJSON())).not.toContain('SECRET');
  });

  it('waits in drain for a slow onFinalFailure hook', async () => {
    let marked = false;
    const { queue } = create({
      onFinalFailure: async () => {
        await sleep(200);
        marked = true;
      },
    });
    queue.register('process_version', async () => {
      throw new UnrecoverableError('model unreachable');
    });
    await queue.start();

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(marked).toBe(true);
  });

  it('waits in close for a slow onFinalFailure hook', async () => {
    let marked = false;
    let failedOnce!: () => void;
    const failed = new Promise<void>((resolve) => (failedOnce = resolve));
    const { queue } = create({
      onFinalFailure: async () => {
        failedOnce();
        await sleep(200);
        marked = true;
      },
    });
    queue.register('process_version', async () => {
      throw new UnrecoverableError('model unreachable');
    });
    await queue.start();
    await queue.enqueue(job('v1'));
    await failed;

    await queue.close();

    expect(marked).toBe(true);
  });

  describe('rescan and delete helpers', () => {
    it('reports a job state by version id, or undefined when there is none', async () => {
      const { queue } = create();
      expectTypeOf(queue.getJobState).returns.resolves.toEqualTypeOf<QueuedJobState | undefined>();
      expectTypeOf<QueuedJobState>().toEqualTypeOf<
        'waiting' | 'delayed' | 'active' | 'completed' | 'failed'
      >();

      expect(await queue.getJobState('v1')).toBeUndefined();
      await queue.enqueue(job('v1'));
      expect(await queue.getJobState('v1')).toBe('waiting');
    });

    it('removes a failed job so the version can be enqueued again', async () => {
      const { queue } = create();
      let calls = 0;
      queue.register('process_version', async () => {
        calls += 1;
        if (calls <= 3) throw new Error('model unreachable');
      });
      await queue.start();
      await queue.enqueue(job('v1'));
      await queue.drain();
      expect(await queue.getJobState('v1')).toBe('failed');

      expect(await queue.removeFinishedJob('v1')).toBe(true);
      expect(await queue.getJobState('v1')).toBeUndefined();
      await queue.enqueue(job('v1'));
      await queue.drain();

      expect(calls).toBe(4);
    });

    it('removes a completed job so the version can be enqueued again', async () => {
      const { queue, stored } = create();
      queue.register('process_version', async () => {});
      // Only a job stored without removeOnComplete stays completed; BullJobQueue never keeps one.
      await stored.add('process_version', { userId: 'user-1', versionId: 'v1' }, { jobId: 'v1' });
      await queue.start();
      await queue.drain();
      expect(await queue.getJobState('v1')).toBe('completed');

      expect(await queue.removeFinishedJob('v1')).toBe(true);
      expect(await queue.getJobState('v1')).toBeUndefined();
    });

    it('leaves a job that has not finished alone', async () => {
      const { queue } = create();
      await queue.enqueue(job('v1'));

      expect(await queue.removeFinishedJob('v1')).toBe(false);
      expect(await queue.removeFinishedJob('missing')).toBe(false);
      expect(await queue.getJobState('v1')).toBe('waiting');
    });

    it('cleans failed jobs older than the given age', async () => {
      const { queue } = create();
      queue.register('process_version', async () => {
        throw new UnrecoverableError('broken');
      });
      await queue.start();
      await queue.enqueue(job('v1'));
      await queue.drain();
      expect(await queue.getJobState('v1')).toBe('failed');

      await queue.cleanFailedJobs();
      expect(await queue.getJobState('v1')).toBe('failed');
      await queue.cleanFailedJobs(0);
      expect(await queue.getJobState('v1')).toBeUndefined();
    });

    it("removes a version's job whatever state it is waiting or failed in", async () => {
      const { queue, stored } = create();
      queue.register('process_version', async ({ versionId }) => {
        if (versionId === 'failing') throw new Error('model unreachable');
      });
      await queue.enqueue(job('failing'));
      await queue.start();
      await queue.drain();
      await queue.close();
      const idle = create({ queueName: stored.name }).queue;
      await idle.enqueue(job('waiting'));

      expect(await idle.removeVersionJobs('failing')).toBe(true);
      expect(await idle.removeVersionJobs('waiting')).toBe(true);
      expect(await idle.removeVersionJobs('missing')).toBe(false);

      expect(await idle.getJobState('failing')).toBeUndefined();
      expect(await idle.getJobState('waiting')).toBeUndefined();
    });

    it('removeJobs leaves no key and no event-stream entry in Redis that contains the version id', async () => {
      const { queue, stored } = create();
      queue.register('process_version', async () => {
        throw new UnrecoverableError('model unreachable');
      });
      await queue.start();
      await queue.enqueue(job('v1'));
      await queue.enqueue(job('v2'));
      await queue.drain();
      expect(await queue.getJobState('v1')).toBe('failed');

      await queue.removeJobs('v1');

      const redis = new Redis(redisUrl as string);
      connections.push(redis);
      const keys = await redis.keys(`${prefix}:${stored.name}:*`);
      expect(keys.filter((key) => key.includes('v1'))).toEqual([]);
      const streamEntries: string[][] = [];
      for (const key of keys) {
        if ((await redis.type(key)) !== 'stream') continue;
        for (const [, fields] of await redis.xrange(key, '-', '+')) streamEntries.push(fields);
      }
      expect(streamEntries.filter((fields) => fields.some((f) => f.includes('v1')))).toEqual([]);
      expect(streamEntries.some((fields) => fields.includes('v2'))).toBe(true);
    });

    it('caps the event stream at about 100 entries so version ids do not linger', async () => {
      const { queue, stored } = create();
      await queue.enqueue(job('v0'));

      const redis = new Redis(redisUrl as string);
      connections.push(redis);
      expect(await redis.hget(`${prefix}:${stored.name}:meta`, 'opts.maxLenEvents')).toBe('100');

      // Each enqueue writes an `added` and a `waiting` event: 150 jobs make 300 events.
      for (let index = 1; index < 150; index += 1) await queue.enqueue(job(`v${index}`));
      const length = await redis.xlen(`${prefix}:${stored.name}:events`);
      expect(length).toBeGreaterThan(0);
      expect(length).toBeLessThanOrEqual(200);
    });

    it('removeJobs resolves when the version has no job', async () => {
      const { queue } = create();
      await expect(queue.removeJobs('missing')).resolves.toBeUndefined();
    });
  });
});
