import type { Embedder } from '@askmydoc/core';
import { pingDatabase } from '@askmydoc/db';
import type { HealthResponse, Reachability } from '@askmydoc/shared';
import type { RequestHandler } from 'express';
import type { AppDeps } from './app';

export interface HealthProbes {
  pingDatabase?: () => Promise<void>;
  /** A slow probe counts as down so /health stays fast; a cold Ollama model may need longer. */
  timeoutMs?: number;
}

const PROBE_TIMEOUT_MS = 5_000;

// Any failure counts as down: unreachable (ModelsUnavailableError), a model that isn't
// pulled (404, ModelError), a timeout, or anything unexpected.
async function reachability(
  probe: () => Promise<unknown>,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<Reachability> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  try {
    await Promise.race([probe(), timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

/** Embeds a short text to see whether the model server answers. */
export function modelsReachability(
  embedder: Embedder,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<Reachability> {
  return reachability(() => embedder.embed(['health check']), timeoutMs);
}

/** Probes the database and the embedding model. Never throws: failures are reported as `down`. */
export async function checkHealth(
  deps: Pick<AppDeps, 'config' | 'models'>,
  probes: HealthProbes = {},
): Promise<HealthResponse> {
  const [db, models] = await Promise.all([
    reachability(probes.pingDatabase ?? pingDatabase, probes.timeoutMs),
    modelsReachability(deps.models.embedder, probes.timeoutMs),
  ]);
  return { db, models, provider: deps.config.preset.name };
}

export function healthHandler(deps: AppDeps): RequestHandler {
  return async (_req, res) => {
    res.json(await checkHealth(deps));
  };
}
