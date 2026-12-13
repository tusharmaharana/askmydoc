import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@askmydoc/web',
    // An empty DATABASE_URL makes the api's database probe report down instead of
    // connecting, so web tests never touch askmydoc_test.
    env: { DATABASE_URL: '' },
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
