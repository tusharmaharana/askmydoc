import type { Request } from 'express';
import { HttpError } from '../middleware/error-handler';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function notFound(): HttpError {
  return new HttpError(404, 'not_found', 'Not found');
}

/**
 * The route's uuid param. Anything else is answered 404 like a missing row, because Postgres
 * would reject it as a uuid and turn a lookup of a nonexistent id into a 500.
 */
export function uuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID.test(value)) throw notFound();
  return value;
}
