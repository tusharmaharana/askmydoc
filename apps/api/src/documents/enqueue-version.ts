import { setVersionStatus } from '@askmydoc/db';
import type { Response } from 'express';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';
import { describeError } from '../middleware/describe-error';

const QUEUE_FAILED = 'could not queue processing';

/**
 * Queues processing of a freshly stored `pending` version. On an enqueue failure it marks the
 * version `failed` only while it is still `pending`, answers 503 `queue_unavailable` and
 * returns false; the caller must not answer again.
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
    // Not retried here, so a job the rejected add may still have stored is never duplicated.
    // A queue error can carry the command's args, i.e. the job data with the userId.
    console.error(`could not queue version ${versionId}: ${describeError(error)}`);
  }
  try {
    // A rejected add may still have stored the job, and the worker may already be running it:
    // only a version still `pending` is marked, so a run in progress or finished is left alone.
    await setVersionStatus(userId, versionId, 'failed', {
      error: QUEUE_FAILED,
      expectedStatus: 'pending',
    });
  } catch (error) {
    // The version stays `pending` with no job (or with the stored one); the boot resume of
    // unfinished versions (rescanUnfinished / resumePending) queues it on the next start.
    console.error(`could not mark version ${versionId} failed: ${describeError(error)}`);
  }
  sendError(res, 503, 'queue_unavailable', 'Processing could not be queued; try again');
  return false;
}
