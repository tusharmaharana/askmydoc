import { PRESET_NAMES, type AppConfig } from '@askmydoc/core';
import { getEmbeddingConfig, type EmbeddingConfig } from '@askmydoc/db';

/** Thrown when the API must not start; the message says what to fix. */
export class StartupError extends Error {
  override name = 'StartupError';
}

function checkAuthMode(env: NodeJS.ProcessEnv): void {
  if (env.AUTH_MODE === 'fake' && env.NODE_ENV === 'production') {
    throw new StartupError(
      'AUTH_MODE=fake lets anyone act as any user; it is refused with NODE_ENV=production.',
    );
  }
}

/**
 * Refuses to start on an unknown preset, fake auth in production, or a database embedded
 * with another provider, model or size. Only reads `embedding_config`: `migrate` and
 * `reembed` are the only writers.
 */
export async function checkStartup(
  config: AppConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const { preset } = config;
  if (!PRESET_NAMES.includes(preset.name)) {
    throw new StartupError(
      `Unknown model preset "${preset.name}" (one of: ${PRESET_NAMES.join(', ')}).`,
    );
  }
  checkAuthMode(env);

  const stored = await getEmbeddingConfig();
  if (!stored) {
    throw new StartupError(
      'The database has no embedding_config row; run `npm run migrate` first.',
    );
  }
  const expected: EmbeddingConfig = {
    provider: preset.name,
    model: preset.embedModel,
    dim: preset.embedDim,
  };
  if (
    stored.provider !== expected.provider ||
    stored.model !== expected.model ||
    stored.dim !== expected.dim
  ) {
    const describe = (c: EmbeddingConfig) => `${c.provider} ${c.model} (${c.dim} dims)`;
    throw new StartupError(
      `The database is embedded with ${describe(stored)}, but MODEL_PROVIDER selects ` +
        `${describe(expected)}. Stop the API and run \`npm run reembed\` to switch, ` +
        'or set MODEL_PROVIDER back.',
    );
  }
}
