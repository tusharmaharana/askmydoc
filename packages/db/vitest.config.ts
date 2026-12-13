import { defineConfig } from 'vitest/config';
import { useTestDatabaseEnv } from '../../vitest.test-env.ts';

useTestDatabaseEnv();

export default defineConfig({
  test: {
    name: '@askmydoc/db',
    passWithNoTests: true,
    globalSetup: ['./src/test-global-setup.ts'],
    setupFiles: ['./src/test-database-guard.ts'],
    // DB test files share one database (askmydoc_test), so they must not run concurrently.
    fileParallelism: false,
  },
});
