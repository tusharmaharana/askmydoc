import { ModelError, ModelsUnavailableError } from '@askmydoc/core';
import type { ApiError, ErrorCode } from '@askmydoc/shared';
import type { ErrorRequestHandler, NextFunction, RequestHandler, Response } from 'express';
import { describeError } from './describe-error';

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
  // Its message can quote the prompt (document passages, the question), so only its class and code are logged.
  if (err instanceof ModelError) {
    console.error(`model error: ${describeError(err)}`);
    return new HttpError(
      503,
      'models_unavailable',
      'The model server answered with an error; try again later',
    );
  }
  return bodyParserError(err);
}

// Express's default handler prints the whole error (outside test runs), so it gets a clean one.
class ResponseAbortedError extends Error {
  override name = 'ResponseAbortedError';

  constructor() {
    super('response failed after headers were sent');
  }
}

/** Logs a failure after headers were sent by class and code only, then lets Express end the response. */
export function abortResponse(err: unknown, next: NextFunction): void {
  console.error(`response failed after headers were sent: ${describeError(err)}`);
  next(new ResponseAbortedError());
}

export const notFound: RequestHandler = (_req, res) => {
  sendError(res, 404, 'not_found', 'Not found');
};

/** Turns any thrown error into an `ApiError` body. Unknown errors are logged by class and code only and never leak details. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    if (err instanceof ResponseAbortedError) return next(err);
    return abortResponse(err, next);
  }
  const known = knownError(err);
  if (known) return sendError(res, known.status, known.code, known.message);
  // Messages, params, cause and stack can all carry user data (a Drizzle error quotes its params).
  console.error(`unhandled error: ${describeError(err)}`);
  sendError(res, 500, 'internal', 'Something went wrong');
};
