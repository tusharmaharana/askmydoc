import { documentRoute } from './route-errors';
import { loadDocumentDetail } from './document-detail';
import { notFound, uuidParam } from './params';

export function getDocumentRoute() {
  return documentRoute(async (req, res) => {
    const detail = await loadDocumentDetail(req.userId, uuidParam(req, 'id'));
    if (!detail) throw notFound();
    res.json(detail);
  });
}
