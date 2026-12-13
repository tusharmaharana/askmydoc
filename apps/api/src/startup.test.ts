import { loadConfig, type AppConfig } from '@askmydoc/core';
import { closeConnections, getEmbeddingConfig } from '@askmydoc/db';
import { ownerDb } from '@askmydoc/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import {
  checkStartup,
  resolveFakeAuth,
  resolveHost,
  resolveWebOrigin,
  StartupError,
} from './startup';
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
    await expect(checkStartup(qwen)).resolves.toBeUndefined();
  });

  it('refuses a database embedded for qwen when the preset is openai, naming npm run reembed', async () => {
    await expect(checkStartup(openai)).rejects.toThrow(/npm run reembed/);
  });

  it.each([
    ['provider', { name: 'openai' as const }],
    ['model', { embedModel: 'nomic-embed-text' }],
    ['dim', { embedDim: 768 }],
  ])('refuses when only the %s differs', async (_, overrides) => {
    await expect(checkStartup(withPreset(overrides))).rejects.toThrow(/npm run reembed/);
  });

  it('refuses a preset that is not a known preset', async () => {
    const bogus = withPreset({ name: 'gemini' as never });
    await expect(checkStartup(bogus)).rejects.toThrow(/gemini/);
  });

  it('names npm run reembed when the row is missing but the column exists', async () => {
    const saved = (await getEmbeddingConfig())!;
    await ownerDb().execute(sql`delete from embedding_config`);
    try {
      await expect(checkStartup(qwen)).rejects.toThrow(/no embedding_config row.*npm run reembed/s);
    } finally {
      await ownerDb().execute(
        sql`insert into embedding_config (provider, model, dim) values (${saved.provider}, ${saved.model}, ${saved.dim})`,
      );
    }
  });

  it('names npm run migrate, not a raw Postgres error, when the database was never migrated', async () => {
    const rollback = new Error('rollback');
    await expect(
      ownerDb().transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '1s'`);
        await tx.execute(sql`drop table embedding_config`);
        const failure = await checkStartup(qwen, tx).catch((err: unknown) => err);
        expect(failure).toBeInstanceOf(StartupError);
        expect(failure).toHaveProperty(
          'message',
          expect.stringMatching(/no embedding_config table.*npm run migrate/s),
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    await expect(checkStartup(qwen)).resolves.toBeUndefined();
  });

  it('never writes embedding_config', async () => {
    const before = await getEmbeddingConfig();
    await checkStartup(openai).catch(() => {});
    expect(await getEmbeddingConfig()).toEqual(before);
  });
});

describe('resolveFakeAuth', () => {
  it.each([
    [{ NODE_ENV: 'test' }, true],
    [{ NODE_ENV: 'test', AUTH_MODE: 'fake' }, true],
    [{ NODE_ENV: 'development', AUTH_MODE: 'fake' }, true],
    [{ NODE_ENV: 'development' }, false],
    [{ NODE_ENV: 'production' }, false],
    [{}, false],
  ])('%j → fake auth %s', (env, expected) => {
    expect(resolveFakeAuth(env)).toBe(expected);
  });

  it.each([
    [{ NODE_ENV: 'production', AUTH_MODE: 'fake' }, /NODE_ENV=production/],
    [{ AUTH_MODE: 'fake' }, /unset NODE_ENV/],
    [{ NODE_ENV: 'staging', AUTH_MODE: 'fake' }, /NODE_ENV=staging/],
  ])('refuses AUTH_MODE=fake with %j', (env, message) => {
    expect(() => resolveFakeAuth(env)).toThrow(StartupError);
    expect(() => resolveFakeAuth(env)).toThrow(message);
  });

  it.each([
    '0.0.0.0',
    '192.168.1.20',
    '::',
    '[::1]',
    '::ffff:127.0.0.1',
    '127.0.0.1.evil',
    'localhost.',
    '127.1',
  ])('refuses fake auth when API_HOST=%s is not loopback', (host) => {
    const env = { NODE_ENV: 'development', AUTH_MODE: 'fake', API_HOST: host };
    expect(() => resolveFakeAuth(env)).toThrow(StartupError);
    expect(() => resolveFakeAuth(env)).toThrow(`not API_HOST=${host}.`);
    expect(() => resolveFakeAuth({ NODE_ENV: 'test', API_HOST: host })).toThrow(StartupError);
  });

  it.each(['127.0.0.1', '127.0.1.1', '::1', 'localhost', ' localhost ', ''])(
    'allows fake auth on the loopback host %j',
    (host) => {
      const env = { NODE_ENV: 'development', AUTH_MODE: 'fake', API_HOST: host };
      expect(resolveFakeAuth(env)).toBe(true);
    },
  );

  it.each(['0.0.0.0', '192.168.1.20'])('allows API_HOST=%s when fake auth is off', (host) => {
    expect(resolveFakeAuth({ NODE_ENV: 'development', API_HOST: host })).toBe(false);
    expect(resolveFakeAuth({ NODE_ENV: 'production', API_HOST: host })).toBe(false);
  });
});

describe('resolveHost', () => {
  it('defaults to 127.0.0.1 and trims API_HOST', () => {
    expect(resolveHost({})).toBe('127.0.0.1');
    expect(resolveHost({ API_HOST: '  ' })).toBe('127.0.0.1');
    expect(resolveHost({ API_HOST: ' 0.0.0.0 ' })).toBe('0.0.0.0');
  });
});

describe('resolveWebOrigin', () => {
  it('defaults to the Next.js dev origin, never the API port', () => {
    expect(resolveWebOrigin({})).toBe('http://localhost:3000');
    expect(resolveWebOrigin({ WEB_ORIGIN: ' ' })).toBe('http://localhost:3000');
  });

  it('uses WEB_ORIGIN, reduced to its origin', () => {
    expect(resolveWebOrigin({ WEB_ORIGIN: 'https://docs.example/' })).toBe('https://docs.example');
  });

  it('refuses a WEB_ORIGIN that is not a URL', () => {
    expect(() => resolveWebOrigin({ WEB_ORIGIN: 'localhost:3000' })).toThrow(StartupError);
  });
});
