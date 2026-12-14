import { listDocuments } from '@askmydoc/db';
import { documentRoute } from './route-errors';
import { toDocumentSummary } from './document-detail';

export function listDocumentsRoute() {
  return documentRoute(async (req, res) => {
    const documents = await listDocuments(req.userId);
    res.json(documents.map(toDocumentSummary));
  });
}
