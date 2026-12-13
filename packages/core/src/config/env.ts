import { isPresetName, openaiPreset, PRESET_NAMES, qwenLocalPreset, type Preset } from './presets';

export interface AppConfig {
  preset: Preset;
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

/**
 * Reads the model configuration from `env` and fails fast if it can't run.
 * There is deliberately no `EMBED_DIM`: the embedding size always comes from the preset.
 */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const presets = PRESET_NAMES.join(', ');
  const provider = required(env, 'MODEL_PROVIDER', `(one of: ${presets})`);
  if (!isPresetName(provider)) {
    throw new ConfigError(`MODEL_PROVIDER "${provider}" is not a known preset (one of: ${presets}).`);
  }

  switch (provider) {
    case 'qwen-local':
      return {
        preset: qwenLocalPreset(required(env, 'OLLAMA_BASE_URL', 'for MODEL_PROVIDER=qwen-local')),
      };
    case 'openai':
      return {
        preset: openaiPreset(
          required(env, 'OPENAI_API_KEY', 'for MODEL_PROVIDER=openai'),
          env.OPENAI_CHAT_MODEL?.trim() || undefined,
        ),
      };
  }
}
