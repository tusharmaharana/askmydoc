import { describe, expect, it, vi } from 'vitest';
import type { QueuedJobState } from './bull-job-queue';
import type { Job } from './job-queue';
import { rescanUnfinished, type RescanQueue } from './rescan';

function fakeQueue(states: Record<string, QueuedJobState>) {
  const enqueued: Job[] = [];
  const removed: string[] = [];
  const queue: RescanQueue = {
    async enqueue(job) {
      enqueued.push(job);
    },
    async getJobState(versionId) {
      return states[versionId];
    },
    async removeFinishedJob(versionId) {
      if (states[versionId] !== 'failed' && states[versionId] !== 'completed') return false;
      removed.push(versionId);
      delete states[versionId];
      return true;
    },
  };
  return { queue, enqueued, removed };
}

const unfinished =
  (...versionIds: string[]) =>
  async () =>
    versionIds.map((versionId) => ({ userId: `user-of-${versionId}`, versionId }));

describe('rescanUnfinished', () => {
  it('adds a job for an unfinished version that has none', async () => {
    const { queue, enqueued, removed } = fakeQueue({});

    expect(await rescanUnfinished(queue, unfinished('v1'))).toBe(1);

    expect(enqueued).toEqual([{ kind: 'process_version', userId: 'user-of-v1', versionId: 'v1' }]);
    expect(removed).toEqual([]);
  });

  it('removes a failed job and adds a new one', async () => {
    const { queue, enqueued, removed } = fakeQueue({ v1: 'failed' });

    expect(await rescanUnfinished(queue, unfinished('v1'))).toBe(1);

    expect(removed).toEqual(['v1']);
    expect(enqueued).toEqual([{ kind: 'process_version', userId: 'user-of-v1', versionId: 'v1' }]);
  });

  // removeOnComplete keeps no completed jobs, so one left for an unfinished version is an
  // anomaly; BullMQ would ignore a new job under its id and the version would never run.
  it('removes a completed job of an unfinished version and adds a new one', async () => {
    const { queue, enqueued, removed } = fakeQueue({ v1: 'completed' });

    expect(await rescanUnfinished(queue, unfinished('v1'))).toBe(1);

    expect(removed).toEqual(['v1']);
    expect(enqueued).toEqual([{ kind: 'process_version', userId: 'user-of-v1', versionId: 'v1' }]);
  });

  it('skips and logs a finished job that could not be removed, without adding one', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { queue, enqueued } = fakeQueue({ v1: 'failed' });
    // As if the job had been retried between the state read and the removal.
    queue.removeFinishedJob = async () => false;

    expect(await rescanUnfinished(queue, unfinished('v1'))).toBe(0);

    expect(enqueued).toEqual([]);
    expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('v1'));
    consoleWarn.mockRestore();
  });

  it.each<QueuedJobState>(['waiting', 'delayed', 'active'])(
    'leaves a %s job alone',
    async (state) => {
      const { queue, enqueued, removed } = fakeQueue({ v1: state });

      expect(await rescanUnfinished(queue, unfinished('v1'))).toBe(0);

      expect(enqueued).toEqual([]);
      expect(removed).toEqual([]);
    },
  );

  it('handles each version by its own job state', async () => {
    const { queue, enqueued } = fakeQueue({ running: 'active', broken: 'failed' });

    expect(await rescanUnfinished(queue, unfinished('lost', 'running', 'broken'))).toBe(2);

    expect(enqueued.map((job) => job.versionId)).toEqual(['lost', 'broken']);
  });
});
