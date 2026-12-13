import { defineConfig } from 'vitest/config';
import { useTestDatabaseEnv } from '../../vitest.test-env.ts';

useTestDatabaseEnv();

export default defineConfig({
  test: {
    name: '@askmydoc/api',
    passWithNoTests: true,
    globalSetup: ['../../packages/db/src/test-global-setup.ts'],
    setupFiles: ['../../packages/db/src/test-database-guard.ts'],
    // Shares askmydoc_test with packages/db; see the root config for cross-project ordering.
    fileParallelism: false,
  },
});
