import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { HttpError, sendError } from '../middleware/error-handler';

type AsyncRoute = (req: Request, res: Response) => Promise<unknown>;

function errorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (
      'code' in current &&
      (typeof current.code === 'string' || typeof current.code === 'number')
    ) {
      return String(current.code);
    }
  }
  return undefined;
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The error's class and code only, e.g. `DrizzleQueryError (code 23505)`: messages and
 * attached details (query params, a queue command's job data) can carry user data.
 */
export function describeError(error: unknown): string {
  const code = errorCode(error);
  return `${errorClass(error)}${code === undefined ? '' : ` (code ${code})`}`;
}

/**
 * Runs a documents route and answers its unexpected errors itself. The shared error handler
 * logs the whole error, and a Drizzle query error's message carries the query and its params
 * (user titles, filenames), so here only the error class and code are logged.
 */
export function documentRoute(handler: AsyncRoute): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof HttpError || res.headersSent) return next(error);
      console.error(`documents route failed: ${describeError(error)}`);
      sendError(res, 500, 'internal', 'Something went wrong');
    }
  };
}
