import { z } from 'zod';

/** Reachability of a dependency at the time of the request. */
export const Reachability = z.enum(['up', 'down']);
export type Reachability = z.infer<typeof Reachability>;

/**
 * `GET /api/health`. Always HTTP 200 while the process is alive: a down database or
 * model is reported here rather than failing the request.
 */
export const HealthResponse = z.object({
  db: Reachability,
  models: Reachability,
  /** Name of the configured model preset, e.g. `qwen-local`. */
  provider: z.string().min(1),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
