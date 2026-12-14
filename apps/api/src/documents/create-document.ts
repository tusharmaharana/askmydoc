import { randomUUID } from 'node:crypto';
import { createDocumentWithVersion } from '@askmydoc/db';
import { CreateDocumentFields } from '@askmydoc/shared';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';
import { toDocumentDetail } from './document-detail';
import { enqueueVersion } from './enqueue-version';
import { documentRoute } from './route-errors';
import { receiveUpload } from './upload';

const TITLE_MAX = 200;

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

    if (!(await enqueueVersion(deps, res, userId, versionId))) return;

    const { document, version } = created;
    res.status(201).json(toDocumentDetail(document, [{ ...version, isActive: false }]));
  });
}
