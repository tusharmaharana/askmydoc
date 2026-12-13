import { describe, expect, it, vi } from 'vitest';
import { createJobQueue, resumePending, type Job } from './job-queue';

function job(versionId: string, userId = 'user-1'): Job {
  return { kind: 'process_version', userId, versionId };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('createJobQueue', () => {
  it('runs jobs in the order they were enqueued, one at a time, with concurrency 1', async () => {
    const queue = createJobQueue({ concurrency: 1 });
    const events: string[] = [];
    let running = 0;
    let maxRunning = 0;
    queue.register('process_version', async ({ versionId }) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      events.push(`start ${versionId}`);
      await tick();
      events.push(`end ${versionId}`);
      running -= 1;
    });

    queue.enqueue(job('v1'));
    queue.enqueue(job('v2'));
    queue.enqueue(job('v3'));
    await queue.drain();

    expect(events).toEqual(['start v1', 'end v1', 'start v2', 'end v2', 'start v3', 'end v3']);
    expect(maxRunning).toBe(1);
  });

  it('defaults to concurrency 1', async () => {
    const queue = createJobQueue();
    let running = 0;
    let maxRunning = 0;
    queue.register('process_version', async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await tick();
      running -= 1;
    });

    queue.enqueue(job('v1'));
    queue.enqueue(job('v2'));
    await queue.drain();

    expect(maxRunning).toBe(1);
  });

  it('runs up to the configured number of jobs at once', async () => {
    const queue = createJobQueue({ concurrency: 2 });
    let running = 0;
    let maxRunning = 0;
    queue.register('process_version', async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await tick();
      running -= 1;
    });

    for (const id of ['v1', 'v2', 'v3', 'v4']) queue.enqueue(job(id));
    await queue.drain();

    expect(maxRunning).toBe(2);
  });

  it('passes a thrown error to onError and still runs the next job', async () => {
    const onError = vi.fn();
    const queue = createJobQueue({ onError });
    const done: string[] = [];
    const failure = new Error('parse failed');
    queue.register('process_version', async ({ versionId }) => {
      if (versionId === 'v1') throw failure;
      done.push(versionId);
    });

    queue.enqueue(job('v1'));
    queue.enqueue(job('v2'));
    await queue.drain();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure, job('v1'));
    expect(done).toEqual(['v2']);
  });

  it('reports a job with no registered handler to onError', async () => {
    const onError = vi.fn();
    const queue = createJobQueue({ onError });

    queue.enqueue(job('v1'));
    await queue.drain();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect(onError.mock.calls[0]?.[1]).toEqual(job('v1'));
  });

  it('resolves drain immediately when the queue is empty', async () => {
    await expect(createJobQueue().drain()).resolves.toBeUndefined();
  });

  describe('inline mode', () => {
    it('starts the handler as soon as a job is enqueued', () => {
      const queue = createJobQueue({ inline: true });
      const started: string[] = [];
      queue.register('process_version', async ({ versionId }) => {
        started.push(versionId);
        await tick();
      });

      queue.enqueue(job('v1'));
      queue.enqueue(job('v2'));

      expect(started).toEqual(['v1', 'v2']);
    });

    it('makes the handler effects visible after drain', async () => {
      const queue = createJobQueue({ inline: true });
      const ready = new Set<string>();
      queue.register('process_version', async ({ versionId }) => {
        await tick();
        ready.add(versionId);
      });

      queue.enqueue(job('v1'));
      expect(ready.has('v1')).toBe(false);
      await queue.drain();

      expect(ready.has('v1')).toBe(true);
    });

    it('passes a thrown error to onError', async () => {
      const onError = vi.fn();
      const queue = createJobQueue({ inline: true, onError });
      const failure = new Error('embed failed');
      queue.register('process_version', async () => {
        throw failure;
      });

      queue.enqueue(job('v1'));
      await queue.drain();

      expect(onError).toHaveBeenCalledWith(failure, job('v1'));
    });
  });
});

describe('resumePending', () => {
  it('re-queues every unfinished version as process_version and returns the count', async () => {
    const queue = createJobQueue();
    const seen: Job[] = [];
    queue.register('process_version', async (resumed) => {
      seen.push(resumed);
    });

    const count = await resumePending(queue, async () => [
      { userId: 'alice', versionId: 'v1' },
      { userId: 'bob', versionId: 'v2' },
    ]);
    await queue.drain();

    expect(count).toBe(2);
    expect(seen).toEqual([job('v1', 'alice'), job('v2', 'bob')]);
  });

  it('returns 0 when nothing is unfinished', async () => {
    const queue = createJobQueue();
    expect(await resumePending(queue, async () => [])).toBe(0);
  });
});
