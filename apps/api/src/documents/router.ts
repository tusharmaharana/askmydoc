import { randomUUID } from 'node:crypto';
import {
  createDocumentWithVersion,
  listDocuments,
  setVersionStatus,
  type Document,
  type DocumentListItem,
  type Version,
} from '@askmydoc/db';
import {
  CreateDocumentFields,
  DocumentDetail,
  DocumentSummary,
  type VersionSummary,
} from '@askmydoc/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { sendError } from '../middleware/error-handler';
import { documentRoute } from './route-errors';
import { receiveUpload } from './upload';

const TITLE_MAX = 200;
const QUEUE_FAILED = 'could not queue processing';

function toVersionSummary(version: Version, isActive: boolean): VersionSummary {
  return {
    id: version.id,
    versionNo: version.versionNo,
    filename: version.filename,
    mime: version.mime,
    sizeBytes: version.sizeBytes,
    status: version.status,
    error: version.error,
    warnings: version.warnings,
    isActive,
    createdAt: version.createdAt.toISOString(),
  };
}

function toDocumentFields(document: Document) {
  return {
    id: document.id,
    title: document.title,
    state: document.state,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

function toDocumentSummary(item: DocumentListItem): DocumentSummary {
  return {
    ...toDocumentFields(item),
    activeVersion: item.activeVersion && toVersionSummary(item.activeVersion, true),
    latestStatus: item.latestStatus,
  };
}

// Counted in code points, so a cut never splits a surrogate pair.
function defaultTitle(filename: string): string {
  return Array.from(filename).slice(0, TITLE_MAX).join('');
}

// Mounted at /api/documents behind requireUser.
export function createDocumentsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get(
    '/',
    documentRoute(async (req, res) => {
      const documents = await listDocuments(req.userId);
      res.json(DocumentSummary.array().parse(documents.map(toDocumentSummary)));
    }),
  );

  router.post(
    '/',
    documentRoute(async (req, res) => {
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
        return sendError(
          res,
          503,
          'queue_unavailable',
          'Processing could not be queued; try again',
        );
      }

      const { document, version } = created;
      const detail: DocumentDetail = {
        ...toDocumentFields(document),
        activeVersion: null,
        latestStatus: version.status,
        versions: [toVersionSummary(version, false)],
      };
      res.status(201).json(DocumentDetail.parse(detail));
    }),
  );

  return router;
}
