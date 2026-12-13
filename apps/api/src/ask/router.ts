import { Router } from 'express';
import type { AppDeps } from '../app';

// Mounted at /api/ask behind requireUser; track D adds the routes.
export function createAskRouter(_deps: AppDeps): Router {
  return Router();
}
