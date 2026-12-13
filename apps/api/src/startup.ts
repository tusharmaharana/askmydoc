import { isIPv4 } from 'node:net';
import { PRESET_NAMES, type AppConfig } from '@askmydoc/core';
import {
  getEmbeddingConfig,
  hasEmbeddingColumn,
  hasEmbeddingConfigTable,
  type Drizzle,
  type EmbeddingConfig,
  type Tx,
} from '@askmydoc/db';

/** Thrown when the API must not start; the message says what to fix. */
export class StartupError extends Error {
  override name = 'StartupError';
}

// Loopback only by default: the browser talks to the API through the Next.js rewrite on the
// same machine.
const DEFAULT_HOST = '127.0.0.1';

/** The interface the API listens on: `API_HOST`, or 127.0.0.1 when unset. */
export function resolveHost(env: NodeJS.ProcessEnv): string {
  return env.API_HOST?.trim() || DEFAULT_HOST;
}

const DEFAULT_WEB_ORIGIN = 'http://localhost:3000';

/** The web app's origin: `WEB_ORIGIN`, or the Next.js dev server when unset. */
export function resolveWebOrigin(env: NodeJS.ProcessEnv): string {
  const value = env.WEB_ORIGIN?.trim() || DEFAULT_WEB_ORIGIN;
  const url = URL.parse(value);
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new StartupError(`WEB_ORIGIN must be an http(s) URL such as ${DEFAULT_WEB_ORIGIN}.`);
  }
  return url.origin;
}

function isLoopback(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === 'localhost' || normalized === '::1') return true;
  return isIPv4(normalized) && normalized.startsWith('127.');
}

/**
 * Whether the API accepts the fake `x-test-user-id` header: always under NODE_ENV=test, and
 * with AUTH_MODE=fake only under NODE_ENV=development (`npm run dev` sets it). Any other
 * NODE_ENV, including none (`npm start`), refuses AUTH_MODE=fake, because the header lets
 * anyone who can reach the API act as any user. For the same reason fake auth refuses a
 * non-loopback `API_HOST`: other machines on the network could otherwise impersonate users.
 */
export function resolveFakeAuth(env: NodeJS.ProcessEnv): boolean {
  const fakeAuth = isFakeAuthAllowed(env);
  const host = resolveHost(env);
  if (fakeAuth && !isLoopback(host)) {
    throw new StartupError(
      `Fake auth lets anyone who can reach the API act as any user, so it is allowed only on a ` +
        `loopback API_HOST (127.0.0.1, ::1 or localhost), not API_HOST=${host}.`,
    );
  }
  return fakeAuth;
}

function isFakeAuthAllowed(env: NodeJS.ProcessEnv): boolean {
  if (env.NODE_ENV === 'test') return true;
  if (env.AUTH_MODE !== 'fake') return false;
  if (env.NODE_ENV === 'development') return true;
  throw new StartupError(
    `AUTH_MODE=fake lets anyone act as any user; it is allowed only with NODE_ENV=development ` +
      `(set by \`npm run dev\`) or test, not ${env.NODE_ENV ? `NODE_ENV=${env.NODE_ENV}` : 'an unset NODE_ENV'}.`,
  );
}

/** Refuses to start without the GitHub OAuth app's id and secret unless fake auth is on. */
export function checkGithubEnv(env: NodeJS.ProcessEnv, fakeAuth: boolean): void {
  if (fakeAuth) return;
  if (!env.GITHUB_CLIENT_ID?.trim() || !env.GITHUB_CLIENT_SECRET?.trim()) {
    throw new StartupError(
      'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be set for GitHub sign-in ' +
        '(or use AUTH_MODE=fake with NODE_ENV=development).',
    );
  }
}

/** `REDIS_URL`; refuses to start without it, because uploads could not be queued. */
export function resolveRedisUrl(env: NodeJS.ProcessEnv): string {
  const url = env.REDIS_URL?.trim();
  if (!url) {
    throw new StartupError('REDIS_URL is not set; uploads are queued in Redis (see .env.example).');
  }
  return url;
}

/**
 * Refuses to start on an unknown preset or a database embedded with another provider, model
 * or size. Only reads `embedding_config`: `migrate` and
 * `reembed` are the only writers. Tests pass `db` to check inside a rolled-back transaction;
 * it must be the owner connection or one of its transactions, because app_user cannot see
 * `embedding_config` in information_schema and would get the wrong message.
 */
export async function checkStartup(config: AppConfig, db?: Drizzle | Tx): Promise<void> {
  const { preset } = config;
  if (!PRESET_NAMES.includes(preset.name)) {
    throw new StartupError(
      `Unknown model preset "${preset.name}" (one of: ${PRESET_NAMES.join(', ')}).`,
    );
  }

  if (!(await hasEmbeddingConfigTable(db))) {
    throw new StartupError(
      'The database has no embedding_config table; run `npm run migrate` first.',
    );
  }
  const stored = await getEmbeddingConfig(db);
  if (!stored) {
    // migrate records the row only when it sizes the column itself, so on a database whose
    // column already exists only reembed (which rebuilds the vectors) can write it.
    throw new StartupError(
      (await hasEmbeddingColumn(db))
        ? 'The database has no embedding_config row, so the model its embeddings came from is ' +
            'unknown. Stop the API and run `npm run reembed` to rebuild them with MODEL_PROVIDER.'
        : 'The database has no embedding_config row; run `npm run migrate` first.',
    );
  }
  const expected: EmbeddingConfig = {
    provider: preset.name,
    model: preset.embedModel,
    dim: preset.embedDim,
  };
  if (
    stored.provider !== expected.provider ||
    stored.model !== expected.model ||
    stored.dim !== expected.dim
  ) {
    const describe = (c: EmbeddingConfig) => `${c.provider} ${c.model} (${c.dim} dims)`;
    throw new StartupError(
      `The database is embedded with ${describe(stored)}, but MODEL_PROVIDER selects ` +
        `${describe(expected)}. Stop the API and run \`npm run reembed\` to switch, ` +
        'or set MODEL_PROVIDER back.',
    );
  }
}
