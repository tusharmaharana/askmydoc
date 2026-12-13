import type { QueuedJobState } from './bull-job-queue';
import type { JobQueue } from './job-queue';

/** What the boot rescan needs from a queue that can report its jobs; `BullJobQueue` has it. */
export interface RescanQueue extends Pick<JobQueue, 'enqueue'> {
  /** The state of the version's job, or `undefined` if the queue has none. */
  getJobState(versionId: string): Promise<QueuedJobState | undefined>;
  /** Removes the version's job only if it has failed; returns whether one was removed. */
  removeFailedJob(versionId: string): Promise<boolean>;
}

/**
 * The boot-time safety net, run after the worker starts: for every `pending` or `processing`
 * version, adds a job if the queue has none, replaces a failed one, and leaves any other job
 * alone, so a lost Redis or a failed-but-unrecorded job is recovered and nothing runs twice.
 * `findUnfinished` is `findUnfinishedVersions()` from `packages/db/src/repos/system.ts`.
 * Returns how many jobs were added.
 */
export async function rescanUnfinished(
  queue: RescanQueue,
  findUnfinished: () => Promise<{ userId: string; versionId: string }[]>,
): Promise<number> {
  let added = 0;
  for (const { userId, versionId } of await findUnfinished()) {
    const state = await queue.getJobState(versionId);
    if (state === 'failed') await queue.removeFailedJob(versionId);
    else if (state !== undefined) continue;
    await queue.enqueue({ kind: 'process_version', userId, versionId });
    added += 1;
  }
  return added;
}
