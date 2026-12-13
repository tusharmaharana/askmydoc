export type PresetName = 'qwen-local' | 'openai';

/** A model provider: chat and embeddings always come from the same preset. */
export interface Preset {
  name: PresetName;
  /** OpenAI-compatible API root, e.g. `http://host:11434/v1`. */
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  embedModel: string;
  /** Size of `chunks.embedding`; fixed per preset, never a user setting. */
  embedDim: number;
}

export const PRESET_NAMES: readonly PresetName[] = ['qwen-local', 'openai'];

export function isPresetName(value: string): value is PresetName {
  return (PRESET_NAMES as readonly string[]).includes(value);
}

export function qwenLocalPreset(ollamaBaseUrl: string): Preset {
  return {
    name: 'qwen-local',
    baseUrl: ollamaBaseUrl,
    // Ollama ignores the key, but the openai SDK refuses to run without one.
    apiKey: 'ollama',
    chatModel: 'qwen3.5:9b',
    embedModel: 'qwen3-embedding:0.6b',
    embedDim: 1024,
  };
}

export function openaiPreset(apiKey: string, chatModel = 'gpt-4o-mini'): Preset {
  return {
    name: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey,
    chatModel,
    embedModel: 'text-embedding-3-small',
    embedDim: 1536,
  };
}
