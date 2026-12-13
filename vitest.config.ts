import { defineConfig } from 'vitest/config';
import { useTestDatabaseEnv } from './vitest.test-env.ts';

useTestDatabaseEnv();

export default defineConfig({
  test: { projects: ['apps/*', 'packages/*'] },
});
