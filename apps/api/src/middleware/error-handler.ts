import { ModelError, ModelsUnavailableError } from '@askmydoc/core';
import type { ApiError, ErrorCode } from '@askmydoc/shared';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';

/** An error whose status, code and message are safe to send to the client as an `ApiError`. */
export class HttpError extends Error {
  override name = 'HttpError';

  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function sendError(res: Response, status: number, code: ErrorCode, message: string): void {
  const body: ApiError = { error: { code, message } };
  res.status(status).json(body);
}

// express.json() and other body parsers throw http-errors carrying a client status and a type.
function bodyParserError(err: unknown): HttpError | null {
  if (typeof err !== 'object' || err === null || !('type' in err) || !('status' in err)) {
    return null;
  }
  if (err.type === 'entity.too.large') {
    return new HttpError(413, 'payload_too_large', 'Request body is too large');
  }
  if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
    return new HttpError(400, 'validation', 'Request body could not be read');
  }
  return null;
}

function knownError(err: unknown): HttpError | null {
  if (err instanceof HttpError) return err;
  if (err instanceof ModelsUnavailableError) {
    return new HttpError(
      503,
      'models_unavailable',
      'The model server is unreachable; try again later',
    );
  }
  // A model that isn't pulled, or 5xx after retries: the client can't fix it, and /health
  // reports models: down for the same condition, so it is a 503 like an unreachable server.
  if (err instanceof ModelError) {
    console.error('model error:', err);
    return new HttpError(
      503,
      'models_unavailable',
      'The model server answered with an error; try again later',
    );
  }
  return bodyParserError(err);
}

export const notFound: RequestHandler = (_req, res) => {
  sendError(res, 404, 'not_found', 'Not found');
};

/** Turns any thrown error into an `ApiError` body. Unknown errors are logged and never leak details. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const known = knownError(err);
  if (known) return sendError(res, known.status, known.code, known.message);
  console.error('unhandled error:', err);
  sendError(res, 500, 'internal', 'Something went wrong');
};
