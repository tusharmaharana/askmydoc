import { makeVersionActive } from '@askmydoc/db';
import { HttpError } from '../middleware/error-handler';
import { loadDocumentDetail } from './document-detail';
import { notFound, uuidParam } from './params';
import { documentRoute } from './route-errors';

export function activateVersionRoute() {
  return documentRoute(async (req, res) => {
    const { userId } = req;
    const documentId = uuidParam(req, 'id');
    const outcome = await makeVersionActive(userId, documentId, uuidParam(req, 'vid'));
    switch (outcome) {
      case 'activated': {
        const detail = await loadDocumentDetail(userId, documentId);
        if (!detail) throw notFound();
        res.json(detail);
        return;
      }
      case 'not_ready':
        throw new HttpError(409, 'conflict', 'Only a ready version can be made active');
      default:
        throw notFound();
    }
  });
}
