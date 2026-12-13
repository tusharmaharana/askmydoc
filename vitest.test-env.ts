import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const testDatabaseName = 'askmydoc_test';

/**
 * Points DATABASE_URL and DATABASE_URL_OWNER at askmydoc_test. Every Vitest config
 * that can be run on its own calls this, because test processes inherit this env.
 * Only the two URLs are taken from .env.local, so API keys never reach tests.
 */
export function useTestDatabaseEnv(): void {
  const envFile = fileURLToPath(new URL('.env.local', import.meta.url));
  const localEnv = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  for (const name of ['DATABASE_URL', 'DATABASE_URL_OWNER'] as const) {
    const url = process.env[name] || localEnv[name];
    if (!url) continue;
    const parsed = new URL(url);
    parsed.pathname = `/${testDatabaseName}`;
    process.env[name] = parsed.toString();
  }
}
