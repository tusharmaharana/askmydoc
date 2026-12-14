import { isPresetName, openaiPreset, PRESET_NAMES, qwenLocalPreset, type Preset } from './presets';

const DEFAULT_LLAMA_PARSE_TIMEOUT_MS = 300_000;

export interface AppConfig {
  preset: Preset;
  /** Present only when `LLAMA_CLOUD_API_KEY` is set; without it PDFs are parsed locally. */
  llamaParse?: { apiKey: string; timeoutMs: number };
}

/** Thrown by `loadConfig` when the environment can't start the app; the message names the variable. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

function required(env: NodeJS.ProcessEnv, name: string, why: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required ${why}. Set it in .env.local.`);
  return value;
}

function readLlamaParseTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env.LLAMA_PARSE_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_LLAMA_PARSE_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(
      `LLAMA_PARSE_TIMEOUT_MS must be a positive whole number of milliseconds, got "${raw}".`,
    );
  }
  return value;
}

/**
 * Reads the model and parser configuration from `env` and fails fast if it can't run.
 * There is deliberately no `EMBED_DIM`: the embedding size always comes from the preset.
 */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const preset = loadPreset(env);
  const timeoutMs = readLlamaParseTimeoutMs(env);
  const apiKey = env.LLAMA_CLOUD_API_KEY?.trim();
  return apiKey ? { preset, llamaParse: { apiKey, timeoutMs } } : { preset };
}

function loadPreset(env: NodeJS.ProcessEnv): Preset {
  const presets = PRESET_NAMES.join(', ');
  const provider = required(env, 'MODEL_PROVIDER', `(one of: ${presets})`);
  if (!isPresetName(provider)) {
    throw new ConfigError(`MODEL_PROVIDER "${provider}" is not a known preset (one of: ${presets}).`);
  }

  switch (provider) {
    case 'qwen-local':
      return qwenLocalPreset(required(env, 'OLLAMA_BASE_URL', 'for MODEL_PROVIDER=qwen-local'));
    case 'openai':
      return openaiPreset(
        required(env, 'OPENAI_API_KEY', 'for MODEL_PROVIDER=openai'),
        env.OPENAI_CHAT_MODEL?.trim() || undefined,
      );
  }
}
