import { defineConfig } from 'vitest/config';
import { useTestDatabaseEnv } from './vitest.test-env.ts';

useTestDatabaseEnv();

// Projects whose tests share askmydoc_test (packages/db, apps/api) set fileParallelism: false
// and keep the default sequence.groupOrder; Vitest then runs all their files in one
// single-worker group, so DB test files never overlap across projects either.
// packages/db/src/test-isolation.test.ts pins those settings.
export default defineConfig({
  test: { projects: ['apps/*', 'packages/*'] },
});
