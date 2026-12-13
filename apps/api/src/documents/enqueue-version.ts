import { setVersionStatus } from '@askmydoc/db';
import type { Response } from 'express';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';

const QUEUE_FAILED = 'could not queue processing';

/**
 * Queues processing of a freshly stored `pending` version. On an enqueue failure it marks the
 * version `failed` and answers 503 `queue_unavailable`, returning false; the caller must not
 * answer again.
 */
export async function enqueueVersion(
  deps: Pick<AppDeps, 'queue'>,
  res: Response,
  userId: string,
  versionId: string,
): Promise<boolean> {
  try {
    await deps.queue.enqueue({ kind: 'process_version', userId, versionId });
    return true;
  } catch (error) {
    // Not retried here, so no duplicate job; the failed version is visible and deletable.
    console.error(`could not queue version ${versionId}:`, error);
  }
  try {
    // A rejected add may still have stored the job, and the worker may already be running it:
    // only a version still `pending` is marked, so a run in progress or finished is left alone.
    await setVersionStatus(userId, versionId, 'failed', {
      error: QUEUE_FAILED,
      expectedStatus: 'pending',
    });
  } catch (error) {
    // The version stays `pending` with no job (or with the stored one); the boot rescan
    // (rescanUnfinished) enqueues a job for it on the next start, so it is not stuck.
    console.error(
      `could not mark version ${versionId} failed: ${error instanceof Error ? error.constructor.name : typeof error}`,
    );
  }
  sendError(res, 503, 'queue_unavailable', 'Processing could not be queued; try again');
  return false;
}
