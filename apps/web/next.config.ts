import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { NextConfig } from 'next';

// Next only reads .env files in apps/web, so API_PORT is taken from the repo's .env.local
// to stay in step with the api. Only that one value is read: no secrets reach Next.
function apiPort(): string {
  if (process.env.API_PORT) return process.env.API_PORT;
  const envFile = new URL('../../.env.local', import.meta.url);
  const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  return local.API_PORT || '4000';
}

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Same origin for the browser, so the session cookie (spec A) needs no CORS.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `http://localhost:${apiPort()}/api/:path*` }];
  },
};

export default nextConfig;
