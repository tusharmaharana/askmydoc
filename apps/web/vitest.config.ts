import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: '@askmydoc/web',
    // Empty URLs make the api's database probe report down and any owner-connection call
    // (e.g. ensureUser behind fake auth) fail instead of connecting, so web tests never
    // touch askmydoc_test, which they neither guard, migrate nor truncate.
    env: { DATABASE_URL: '', DATABASE_URL_OWNER: '' },
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
