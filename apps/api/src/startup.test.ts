import { loadConfig, type AppConfig } from '@askmydoc/core';
import { closeConnections, getEmbeddingConfig } from '@askmydoc/db';
import { afterAll, describe, expect, it } from 'vitest';
import { checkStartup } from './startup';
import { testEnv } from './test-deps';

afterAll(closeConnections);

const qwen = loadConfig(testEnv);
const openai = loadConfig({ MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' });

function withPreset(overrides: Partial<AppConfig['preset']>): AppConfig {
  return { preset: { ...qwen.preset, ...overrides } };
}

// The test database is migrated with qwen-local: qwen3-embedding:0.6b, 1024 dims.
describe('checkStartup', () => {
  it('passes when embedding_config matches the preset', async () => {
    await expect(checkStartup(qwen, { NODE_ENV: 'test' })).resolves.toBeUndefined();
  });

  it('refuses a database embedded for qwen when the preset is openai, naming npm run reembed', async () => {
    await expect(checkStartup(openai, { NODE_ENV: 'test' })).rejects.toThrow(/npm run reembed/);
  });

  it.each([
    ['provider', { name: 'openai' as const }],
    ['model', { embedModel: 'nomic-embed-text' }],
    ['dim', { embedDim: 768 }],
  ])('refuses when only the %s differs', async (_, overrides) => {
    await expect(checkStartup(withPreset(overrides), { NODE_ENV: 'test' })).rejects.toThrow(
      /npm run reembed/,
    );
  });

  it('refuses a preset that is not a known preset', async () => {
    const bogus = withPreset({ name: 'gemini' as never });
    await expect(checkStartup(bogus, { NODE_ENV: 'test' })).rejects.toThrow(/gemini/);
  });

  it('never writes embedding_config', async () => {
    const before = await getEmbeddingConfig();
    await checkStartup(openai, { NODE_ENV: 'test' }).catch(() => {});
    expect(await getEmbeddingConfig()).toEqual(before);
  });

  it('refuses AUTH_MODE=fake with NODE_ENV=production', async () => {
    await expect(checkStartup(qwen, { NODE_ENV: 'production', AUTH_MODE: 'fake' })).rejects.toThrow(
      /AUTH_MODE=fake/,
    );
  });

  it('allows AUTH_MODE=fake outside production', async () => {
    await expect(
      checkStartup(qwen, { NODE_ENV: 'development', AUTH_MODE: 'fake' }),
    ).resolves.toBeUndefined();
  });
});
