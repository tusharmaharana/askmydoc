import { describe, expect, it, vi } from 'vitest';
import { createJobQueue, resumePending, type Job, type JobQueue } from './job-queue';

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

    await queue.enqueue(job('v1'));
    await queue.enqueue(job('v2'));
    await queue.enqueue(job('v3'));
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

    await queue.enqueue(job('v1'));
    await queue.enqueue(job('v2'));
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

    for (const id of ['v1', 'v2', 'v3', 'v4']) await queue.enqueue(job(id));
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

    await queue.enqueue(job('v1'));
    await queue.enqueue(job('v2'));
    await queue.drain();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure, job('v1'));
    expect(done).toEqual(['v2']);
  });

  it('reports a job with no registered handler to onError', async () => {
    const onError = vi.fn();
    const queue = createJobQueue({ onError });

    await queue.enqueue(job('v1'));
    await queue.drain();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    expect(onError.mock.calls[0]?.[1]).toEqual(job('v1'));
  });

  it('resolves drain immediately when the queue is empty', async () => {
    await expect(createJobQueue().drain()).resolves.toBeUndefined();
  });

  it('resolves enqueue once the job is stored, before it runs', async () => {
    const queue = createJobQueue();
    let ran = false;
    queue.register('process_version', async () => {
      await tick();
      ran = true;
    });

    await expect(queue.enqueue(job('v1'))).resolves.toBeUndefined();
    expect(ran).toBe(false);
    await queue.drain();
    expect(ran).toBe(true);
  });

  it('does not reject enqueue when the handler throws', async () => {
    const onError = vi.fn();
    const queue = createJobQueue({ onError });
    queue.register('process_version', async () => {
      throw new Error('parse failed');
    });

    await expect(queue.enqueue(job('v1'))).resolves.toBeUndefined();
    await queue.drain();

    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("removeJobs drops a version's waiting jobs and leaves the others", async () => {
    const queue = createJobQueue({ concurrency: 1 });
    const seen: string[] = [];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    queue.register('process_version', async ({ versionId }) => {
      seen.push(versionId);
      if (versionId === 'v1') await blocked;
    });

    await queue.enqueue(job('v1'));
    await queue.enqueue(job('v2'));
    await queue.enqueue(job('v3'));
    await queue.enqueue(job('v2'));
    await queue.removeJobs('v2');
    release();
    await queue.drain();

    expect(seen).toEqual(['v1', 'v3']);
  });

  it('resolves removeJobs when the version has no job', async () => {
    await expect(createJobQueue().removeJobs('missing')).resolves.toBeUndefined();
  });

  describe('inline mode', () => {
    it('starts the handler as soon as a job is enqueued', () => {
      const queue = createJobQueue({ inline: true });
      const started: string[] = [];
      queue.register('process_version', async ({ versionId }) => {
        started.push(versionId);
        await tick();
      });

      void queue.enqueue(job('v1'));
      void queue.enqueue(job('v2'));

      expect(started).toEqual(['v1', 'v2']);
    });

    it('makes the handler effects visible after drain', async () => {
      const queue = createJobQueue({ inline: true });
      const ready = new Set<string>();
      queue.register('process_version', async ({ versionId }) => {
        await tick();
        ready.add(versionId);
      });

      await queue.enqueue(job('v1'));
      expect(ready.has('v1')).toBe(false);
      await queue.drain();

      expect(ready.has('v1')).toBe(true);
    });

    it('does not reject enqueue when the handler throws', async () => {
      const onError = vi.fn();
      const queue = createJobQueue({ inline: true, onError });
      queue.register('process_version', async () => {
        throw new Error('embed failed');
      });

      await expect(queue.enqueue(job('v1'))).resolves.toBeUndefined();
      await queue.drain();

      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('passes a thrown error to onError', async () => {
      const onError = vi.fn();
      const queue = createJobQueue({ inline: true, onError });
      const failure = new Error('embed failed');
      queue.register('process_version', async () => {
        throw failure;
      });

      await queue.enqueue(job('v1'));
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

  it('awaits each enqueue before the next and before returning', async () => {
    const events: string[] = [];
    const queue: JobQueue = {
      async enqueue({ versionId }) {
        events.push(`store ${versionId}`);
        await tick();
        events.push(`stored ${versionId}`);
      },
      register() {},
      drain: async () => {},
      removeJobs: async () => {},
    };

    await resumePending(queue, async () => [
      { userId: 'alice', versionId: 'v1' },
      { userId: 'bob', versionId: 'v2' },
    ]);
    events.push('returned');

    expect(events).toEqual(['store v1', 'stored v1', 'store v2', 'stored v2', 'returned']);
  });

  it('rejects when a job cannot be stored', async () => {
    const failure = new Error('redis down');
    const queue: JobQueue = {
      enqueue: () => Promise.reject(failure),
      register() {},
      drain: async () => {},
      removeJobs: async () => {},
    };

    await expect(
      resumePending(queue, async () => [{ userId: 'alice', versionId: 'v1' }]),
    ).rejects.toBe(failure);
  });

  it('returns 0 when nothing is unfinished', async () => {
    const queue = createJobQueue();
    expect(await resumePending(queue, async () => [])).toBe(0);
  });
});
