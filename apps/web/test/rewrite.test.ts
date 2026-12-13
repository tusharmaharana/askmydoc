import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo, Server } from 'node:net';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createApp, testDeps } from '@askmydoc/api/testing';
import { HealthResponse } from '@askmydoc/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const webDir = fileURLToPath(new URL('..', import.meta.url));
const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');

let api: Server;
let web: ChildProcess | undefined;
let webUrl: string;

async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

async function waitUntilServing(url: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    try {
      await fetch(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`Next dev server did not start at ${url}`);
}

beforeAll(async () => {
  api = createApp(testDeps()).listen(0);
  await once(api, 'listening');
  const apiPort = (api.address() as AddressInfo).port;
  const webPort = await freePort();
  webUrl = `http://localhost:${webPort}`;
  web = spawn(process.execPath, [nextBin, 'dev', '--port', String(webPort)], {
    cwd: webDir,
    // Its own build dir, so the smoke test can run beside a developer's `npm run dev`.
    env: { ...process.env, API_PORT: String(apiPort), NEXT_DIST_DIR: '.next-test' },
    stdio: 'ignore',
  });
  await waitUntilServing(webUrl, Date.now() + 90_000);
});

afterAll(async () => {
  if (web && web.exitCode === null) {
    web.kill('SIGTERM');
    await once(web, 'exit');
  }
  api?.close();
});

describe('web shell on the api with fakes', () => {
  it('proxies /api/health to the api through the rewrite', async () => {
    const res = await fetch(`${webUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(await res.json())).toEqual({
      db: 'down',
      models: 'up',
      provider: 'qwen-local',
    });
  });

  it('serves the home page that shows the health status', async () => {
    const res = await fetch(webUrl);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('AskMyDoc');
    expect(html).toContain('Service status');
  });
});
