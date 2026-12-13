import type { QueuedJobState } from './bull-job-queue';
import type { JobQueue } from './job-queue';

/** What the boot rescan needs from a queue that can report its jobs; `BullJobQueue` has it. */
export interface RescanQueue extends Pick<JobQueue, 'enqueue'> {
  /** The state of the version's job, or `undefined` if the queue has none. */
  getJobState(versionId: string): Promise<QueuedJobState | undefined>;
  /** Removes the version's job only if it has failed or completed; returns whether one was removed. */
  removeFinishedJob(versionId: string): Promise<boolean>;
}

/**
 * The boot-time safety net, run after the worker starts: for every `pending` or `processing`
 * version, adds a job if the queue has none, replaces a failed or completed one (Postgres is the
 * record of status, and no completed job is kept, so one left over would block the version
 * forever), and leaves a waiting, delayed or active job alone, so a lost Redis or a
 * failed-but-unrecorded job is recovered and nothing runs twice.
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
    if (state === 'failed' || state === 'completed') await queue.removeFinishedJob(versionId);
    else if (state !== undefined) continue;
    await queue.enqueue({ kind: 'process_version', userId, versionId });
    added += 1;
  }
  return added;
}
