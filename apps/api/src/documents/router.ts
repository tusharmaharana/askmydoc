import { Router } from 'express';
import type { AppDeps } from '../app';

// Mounted at /api/documents behind requireUser; track C adds the routes.
export function createDocumentsRouter(_deps: AppDeps): Router {
  return Router();
}
