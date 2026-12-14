import { deleteVersion } from '@askmydoc/db';
import type { AppDeps } from '../app';
import { HttpError } from '../middleware/error-handler';
import { cleanUpDeletedVersions } from './delete-cleanup';
import { notFound, uuidParam } from './params';
import { documentRoute } from './route-errors';

export function deleteVersionRoute(deps: AppDeps) {
  return documentRoute(async (req, res) => {
    const versionId = uuidParam(req, 'vid');
    const result = await deleteVersion(req.userId, uuidParam(req, 'id'), versionId);
    switch (result.outcome) {
      case 'deleted':
        await cleanUpDeletedVersions(deps, [{ id: versionId, storagePath: result.storagePath }]);
        res.status(204).end();
        return;
      case 'active':
        throw new HttpError(
          409,
          'conflict',
          'The active version cannot be deleted; activate another version first',
        );
      case 'processing':
        throw new HttpError(409, 'processing', 'This version is still processing; try again later');
      default:
        throw notFound();
    }
  });
}
