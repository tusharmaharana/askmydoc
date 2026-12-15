import { Router } from 'express';
import type { AppDeps } from '../app';
import { activateVersionRoute } from './activate-version';
import { addVersionRoute } from './add-version';
import { createDocumentRoute } from './create-document';
import { deleteDocumentRoute } from './delete-document';
import { deleteVersionRoute } from './delete-version';
import { getDocumentRoute } from './get-document';
import { getVersionFileRoute } from './get-version-file';
import { listDocumentsRoute } from './list-documents';
import { updateDocumentRoute } from './update-document';

// Mounted at /api/documents behind requireUser.
export function createDocumentsRouter(deps: AppDeps): Router {
  const router = Router();
  router.get('/', listDocumentsRoute());
  router.post('/', createDocumentRoute(deps));
  router.get('/:id', getDocumentRoute());
  router.patch('/:id', updateDocumentRoute());
  router.delete('/:id', deleteDocumentRoute(deps));
  router.post('/:id/versions', addVersionRoute(deps));
  router.post('/:id/versions/:vid/activate', activateVersionRoute());
  router.delete('/:id/versions/:vid', deleteVersionRoute(deps));
  router.get('/:id/versions/:vid/file', getVersionFileRoute(deps));
  return router;
}
