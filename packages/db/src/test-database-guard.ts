// Runs before every DB test file: refuse to touch any database but askmydoc_test,
// whichever way Vitest was started.
for (const name of ['DATABASE_URL', 'DATABASE_URL_OWNER'] as const) {
  const url = process.env[name];
  const database = url ? new URL(url).pathname : '(not set)';
  if (database !== '/askmydoc_test') {
    throw new Error(`${name} must point at askmydoc_test for tests, got ${database}`);
  }
}
