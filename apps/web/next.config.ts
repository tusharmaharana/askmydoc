import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';
import { proxyHost } from './proxy-host';

// Next only reads .env files in apps/web, so API_HOST and API_PORT are taken from the repo's
// .env.local to stay in step with the api. Only those keys are read: no secrets reach Next.
// `next start` serves the rewrites baked in by `next build`: rebuild after changing either.
function apiEnv(key: 'API_HOST' | 'API_PORT'): string | undefined {
  if (process.env[key]) return process.env[key];
  const envFile = new URL('../../.env.local', import.meta.url);
  const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  return local[key];
}

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // The rewrite proxy gives up after 30 s by default, but /ask makes an embed call and a chat
  // call that may each take up to 120 s on a slow local model; 300 s covers both with headroom.
  experimental: { proxyTimeout: 300_000 },
  // Same origin for the browser, so the session cookie (spec A) needs no CORS. The target is
  // the API's own API_HOST, not a fixed localhost: localhost may resolve to ::1 while the API
  // binds 127.0.0.1 (its default), or the reverse, and either mismatch refuses every request.
  // A server redirect, not one in a page: the shell renders no page until the session check
  // ends, and Next passes the query through, so /?signin=failed still reaches the sign-in page.
  async redirects() {
    return [{ source: '/', destination: '/documents', permanent: false }];
  },
  async rewrites() {
    const target = `http://${proxyHost(apiEnv('API_HOST'))}:${apiEnv('API_PORT') || '4000'}`;
    return [{ source: '/api/:path*', destination: `${target}/api/:path*` }];
  },
};

export default nextConfig;
