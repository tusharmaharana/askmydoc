import { Router } from 'express';
import type { AppDeps } from '../app';
import { createDocumentRoute } from './create-document';
import { deleteVersionRoute } from './delete-version';
import { getDocumentRoute } from './get-document';
import { listDocumentsRoute } from './list-documents';
import { updateDocumentRoute } from './update-document';

// Mounted at /api/documents behind requireUser.
export function createDocumentsRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', listDocumentsRoute());
  router.post('/', createDocumentRoute(deps));
  router.get('/:id', getDocumentRoute());
  router.patch('/:id', updateDocumentRoute());
  router.delete('/:id/versions/:vid', deleteVersionRoute(deps));
  return router;
}
