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
});
