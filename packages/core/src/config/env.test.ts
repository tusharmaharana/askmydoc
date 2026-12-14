import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './env';

function configError(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  it('builds the qwen-local preset from OLLAMA_BASE_URL', () => {
    const { preset } = loadConfig({
      MODEL_PROVIDER: 'qwen-local',
      OLLAMA_BASE_URL: 'http://10.0.0.5:11434/v1',
    });
    expect(preset).toEqual({
      name: 'qwen-local',
      baseUrl: 'http://10.0.0.5:11434/v1',
      apiKey: 'ollama',
      chatModel: 'qwen3.5:9b',
      embedModel: 'qwen3-embedding:0.6b',
      embedDim: 1024,
    });
  });

  it('builds the openai preset from OPENAI_API_KEY', () => {
    const { preset } = loadConfig({ MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' });
    expect(preset).toEqual({
      name: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      chatModel: 'gpt-4o-mini',
      embedModel: 'text-embedding-3-small',
      embedDim: 1536,
    });
  });

  it('respects OPENAI_CHAT_MODEL for the openai preset only', () => {
    const openai = loadConfig({
      MODEL_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test',
      OPENAI_CHAT_MODEL: 'gpt-4o',
    });
    expect(openai.preset.chatModel).toBe('gpt-4o');
    expect(openai.preset.embedModel).toBe('text-embedding-3-small');
    expect(openai.preset.embedDim).toBe(1536);

    const qwen = loadConfig({
      MODEL_PROVIDER: 'qwen-local',
      OLLAMA_BASE_URL: 'http://localhost:11434/v1',
      OPENAI_CHAT_MODEL: 'gpt-4o',
    });
    expect(qwen.preset.chatModel).toBe('qwen3.5:9b');
  });

  it('rejects a missing MODEL_PROVIDER, naming the variable', () => {
    expect(configError({}).message).toContain('MODEL_PROVIDER');
  });

  it('rejects an unknown provider, naming the variable and the valid presets', () => {
    const { message } = configError({ MODEL_PROVIDER: 'gemini' });
    expect(message).toContain('MODEL_PROVIDER');
    expect(message).toContain('gemini');
    expect(message).toContain('qwen-local');
    expect(message).toContain('openai');
  });

  it('rejects qwen-local without OLLAMA_BASE_URL', () => {
    expect(configError({ MODEL_PROVIDER: 'qwen-local' }).message).toContain('OLLAMA_BASE_URL');
  });

  it('rejects openai without OPENAI_API_KEY', () => {
    expect(configError({ MODEL_PROVIDER: 'openai' }).message).toContain('OPENAI_API_KEY');
  });

  it('treats blank required variables as missing', () => {
    const { message } = configError({ MODEL_PROVIDER: 'qwen-local', OLLAMA_BASE_URL: '  ' });
    expect(message).toContain('OLLAMA_BASE_URL');
  });

  it('ignores EMBED_DIM: the dim always comes from the preset', () => {
    const qwen = loadConfig({
      MODEL_PROVIDER: 'qwen-local',
      OLLAMA_BASE_URL: 'http://localhost:11434/v1',
      EMBED_DIM: '768',
    });
    expect(qwen.preset.embedDim).toBe(1024);

    const openai = loadConfig({ MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'k', EMBED_DIM: '1024' });
    expect(openai.preset.embedDim).toBe(1536);
  });

  describe('LlamaParse', () => {
    const base = { MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' };

    it.each([undefined, '', '   '])('is off when LLAMA_CLOUD_API_KEY is %j', (key) => {
      expect(loadConfig({ ...base, LLAMA_CLOUD_API_KEY: key }).llamaParse).toBeUndefined();
    });

    it('is on with the default 5 minute parse timeout when the key is set', () => {
      expect(loadConfig({ ...base, LLAMA_CLOUD_API_KEY: ' llx-test ' }).llamaParse).toEqual({
        apiKey: 'llx-test',
        timeoutMs: 300_000,
      });
    });

    it('reads LLAMA_PARSE_TIMEOUT_MS', () => {
      const config = loadConfig({
        ...base,
        LLAMA_CLOUD_API_KEY: 'llx-test',
        LLAMA_PARSE_TIMEOUT_MS: '120000',
      });
      expect(config.llamaParse?.timeoutMs).toBe(120_000);
    });

    it.each(['abc', '0', '-5', '1.5'])('rejects LLAMA_PARSE_TIMEOUT_MS=%s', (value) => {
      const env = { ...base, LLAMA_CLOUD_API_KEY: 'llx-test', LLAMA_PARSE_TIMEOUT_MS: value };
      expect(configError(env).message).toContain('LLAMA_PARSE_TIMEOUT_MS');
    });
  });
});
