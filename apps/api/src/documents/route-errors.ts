import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { describeError } from '../middleware/describe-error';
import { abortResponse, HttpError, sendError } from '../middleware/error-handler';

type AsyncRoute = (req: Request, res: Response) => Promise<unknown>;

/**
 * Runs a documents route and answers its unexpected errors itself, logging only the error
 * class and code: a Drizzle query error's message carries the query and its params (user
 * titles, filenames).
 */
export function documentRoute(handler: AsyncRoute): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (res.headersSent) return abortResponse(error, next);
      if (error instanceof HttpError) return next(error);
      console.error(`documents route failed: ${describeError(error)}`);
      sendError(res, 500, 'internal', 'Something went wrong');
    }
  };
}
