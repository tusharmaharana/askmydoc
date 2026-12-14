import { randomUUID } from 'node:crypto';
import { createVersion } from '@askmydoc/db';
import type { AppDeps } from '../app';
import { loadDocumentDetail } from './document-detail';
import { enqueueVersion } from './enqueue-version';
import { notFound, uuidParam } from './params';
import { documentRoute } from './route-errors';
import { receiveUpload } from './upload';

export function addVersionRoute(deps: AppDeps) {
  return documentRoute(async (req, res) => {
    const { userId } = req;
    // Read the body before answering, so a rejected id never leaves the upload half-sent.
    const { file, mime } = await receiveUpload(req, res);
    const documentId = uuidParam(req, 'id');

    const versionId = randomUUID();
    const storagePath = await deps.fileStore.put(userId, versionId, file.buffer);
    let version: Awaited<ReturnType<typeof createVersion>>;
    try {
      version = await createVersion(userId, {
        id: versionId,
        documentId,
        filename: file.originalname,
        mime,
        sizeBytes: file.size,
        storagePath,
      });
    } catch (error) {
      // No row points at the file, so nothing would ever delete it (delete means gone).
      await deps.fileStore.delete(storagePath);
      throw error;
    }
    if (!version) {
      await deps.fileStore.delete(storagePath);
      throw notFound();
    }

    if (!(await enqueueVersion(deps, res, userId, versionId))) return;

    // The document may have been deleted since; its versions went with it.
    const detail = await loadDocumentDetail(userId, documentId);
    if (!detail) throw notFound();
    res.status(201).json(detail);
  });
}
