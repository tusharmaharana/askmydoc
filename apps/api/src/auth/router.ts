import { Router } from 'express';
import type { AppDeps } from '../app';

// Mounted at /api/auth without requireUser; track A adds the routes.
export function createAuthRouter(_deps: AppDeps): Router {
  return Router();
}
