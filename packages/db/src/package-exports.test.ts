import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('@askmydoc/db exports', () => {
  it('resolves only the package entry point', () => {
    expect(require.resolve('@askmydoc/db')).toMatch(/packages\/db\/src\/index\.ts$/);
    for (const deep of [
      '@askmydoc/db/src/connection.ts',
      '@askmydoc/db/schema',
      '@askmydoc/db/src/schema',
    ]) {
      expect(() => require.resolve(deep)).toThrow(/not defined by "exports"/);
    }
  });
});
