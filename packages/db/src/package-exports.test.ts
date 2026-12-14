import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('@askmydoc/db exports', () => {
  it('resolves only the package entry point and the test helpers', () => {
    expect(require.resolve('@askmydoc/db')).toMatch(/packages\/db\/src\/index\.ts$/);
    expect(require.resolve('@askmydoc/db/testing')).toMatch(/packages\/db\/src\/test-support\.ts$/);
    for (const deep of [
      '@askmydoc/db/src/connection.ts',
      '@askmydoc/db/schema',
      '@askmydoc/db/src/schema',
    ]) {
      expect(() => require.resolve(deep)).toThrow(/not defined by "exports"/);
    }
  });
});

describe('@askmydoc/db entry point', () => {
  it('exports no Drizzle tables', async () => {
    const { is } = await import('drizzle-orm');
    const { PgTable } = await import('drizzle-orm/pg-core');
    const entry: Record<string, unknown> = await import('./index');
    for (const [name, value] of Object.entries(entry)) {
      expect(is(value, PgTable), `${name} is a table`).toBe(false);
    }
    expect(Object.keys(entry)).toEqual(expect.arrayContaining(['withUser', 'ensureUser']));
    expect(Object.keys(entry)).not.toContain('truncateUserData');
  });

  it('keeps the raw connections and the embedding_config writer off the entry point', async () => {
    const entry: Record<string, unknown> = await import('./index');
    for (const internal of ['ownerDb', 'appDb', 'setEmbeddingConfig']) {
      expect(Object.keys(entry), internal).not.toContain(internal);
    }
    expect(Object.keys(entry)).toEqual(
      expect.arrayContaining(['getEmbeddingConfig', 'findUnfinishedVersions', 'pingDatabase']),
    );
  });

  it('exposes searchChunks but not the tx-first candidate helpers', async () => {
    const entry: Record<string, unknown> = await import('./index');
    expect(Object.keys(entry)).toContain('searchChunks');
    for (const helper of ['searchVectorCandidates', 'searchKeywordCandidates']) {
      expect(Object.keys(entry), helper).not.toContain(helper);
    }
  });

  it('gives tests the raw connections through ./testing', async () => {
    const testing: Record<string, unknown> = await import('./test-support');
    expect(Object.keys(testing)).toEqual(
      expect.arrayContaining(['ownerDb', 'appDb', 'truncateUserData']),
    );
  });
});
