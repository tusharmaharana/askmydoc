import { randomUUID } from 'node:crypto';
import { createDocumentWithVersion, setVersionStatus } from '@askmydoc/db';
import { CreateDocumentFields } from '@askmydoc/shared';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';
import { toDocumentDetail } from './document-detail';
import { documentRoute } from './route-errors';
import { receiveUpload } from './upload';

const TITLE_MAX = 200;
const QUEUE_FAILED = 'could not queue processing';

// Counted in code points, so a cut never splits a surrogate pair.
function defaultTitle(filename: string): string {
  return Array.from(filename).slice(0, TITLE_MAX).join('');
}

export function createDocumentRoute(deps: AppDeps) {
  return documentRoute(async (req, res) => {
    const { userId } = req;
    const { file, mime } = await receiveUpload(req, res);
    const fields = CreateDocumentFields.safeParse(req.body ?? {});
    if (!fields.success) {
      return sendError(res, 400, 'validation', 'title must be 1 to 200 characters');
    }

    const versionId = randomUUID();
    const storagePath = await deps.fileStore.put(userId, versionId, file.buffer);
    let created: Awaited<ReturnType<typeof createDocumentWithVersion>>;
    try {
      created = await createDocumentWithVersion(userId, {
        title: fields.data.title ?? defaultTitle(file.originalname),
        version: {
          id: versionId,
          filename: file.originalname,
          mime,
          sizeBytes: file.size,
          storagePath,
        },
      });
    } catch (error) {
      // No row points at the file, so nothing would ever delete it (delete means gone).
      await deps.fileStore.delete(storagePath);
      throw error;
    }

    try {
      await deps.queue.enqueue({ kind: 'process_version', userId, versionId });
    } catch (error) {
      // Not retried here, so no duplicate job; the failed version is visible and deletable.
      console.error(`could not queue version ${versionId}:`, error);
      await setVersionStatus(userId, versionId, 'failed', { error: QUEUE_FAILED });
      return sendError(res, 503, 'queue_unavailable', 'Processing could not be queued; try again');
    }

    const { document, version } = created;
    res.status(201).json(toDocumentDetail(document, [{ ...version, isActive: false }]));
  });
}
