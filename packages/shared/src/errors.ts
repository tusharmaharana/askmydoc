import { z } from 'zod';

/** Every machine-readable error code the API returns; clients branch on these, never on `message`. */
export const ErrorCode = z.enum([
  'unauthorized',
  'not_found',
  'conflict',
  // Distinct from `conflict` so clients can tell "try again later" from "not allowed".
  'processing',
  'validation',
  'payload_too_large',
  'unsupported_type',
  'models_unavailable',
  'queue_unavailable',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Body of every non-2xx response. `message` is for humans and never contains a stack trace. */
export const ApiError = z.object({
  error: z.object({ code: ErrorCode, message: z.string() }),
});
export type ApiError = z.infer<typeof ApiError>;
