import type { FileStore, JobQueue } from '@askmydoc/core';

export interface DeletedVersion {
  id: string;
  storagePath: string;
}

/**
 * Removes what lives outside Postgres for versions whose rows a delete has committed: every
 * file first, then each version's queue jobs. A failure is logged with the version id only
 * (a storage path holds the user id, an error message may quote either) and never thrown:
 * the rows are gone, so the data is already unreachable.
 */
export async function cleanUpDeletedVersions(
  deps: { fileStore: Pick<FileStore, 'delete'>; queue: Pick<JobQueue, 'removeJobs'> },
  versions: DeletedVersion[],
): Promise<void> {
  for (const version of versions) {
    try {
      await deps.fileStore.delete(version.storagePath);
    } catch {
      console.error(`could not delete the file of deleted version ${version.id}`);
    }
  }
  for (const version of versions) {
    try {
      await deps.queue.removeJobs(version.id);
    } catch {
      console.error(`could not remove the queue jobs of deleted version ${version.id}`);
    }
  }
}
