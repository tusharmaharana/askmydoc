import { deleteDocument } from '@askmydoc/db';
import type { AppDeps } from '../app';
import { HttpError } from '../middleware/error-handler';
import { cleanUpDeletedVersions } from './delete-cleanup';
import { notFound, uuidParam } from './params';
import { documentRoute } from './route-errors';

export function deleteDocumentRoute(deps: AppDeps) {
  return documentRoute(async (req, res) => {
    const result = await deleteDocument(req.userId, uuidParam(req, 'id'));
    switch (result.outcome) {
      case 'deleted':
        await cleanUpDeletedVersions(
          deps,
          result.versionIds.map((id, i) => ({ id, storagePath: result.storagePaths[i]! })),
        );
        res.status(204).end();
        return;
      case 'processing':
        throw new HttpError(
          409,
          'processing',
          'A version of this document is still processing; try again later',
        );
      default:
        throw notFound();
    }
  });
}
