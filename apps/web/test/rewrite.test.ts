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

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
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

interface Stack {
  api: Server;
  web: ChildProcess;
  url: string;
}

// Each stack shares one build dir, so the stacks run one after another, never side by side.
async function startStack(apiHost: string): Promise<Stack> {
  const api = createApp(testDeps()).listen(0, apiHost);
  await once(api, 'listening');
  const apiPort = (api.address() as AddressInfo).port;
  const webPort = await freePort();
  const url = `http://127.0.0.1:${webPort}`;
  const web = spawn(
    process.execPath,
    [nextBin, 'dev', '-H', '127.0.0.1', '--port', String(webPort)],
    {
      cwd: webDir,
      // Its own build dir, so the smoke test can run beside a developer's `npm run dev`.
      env: {
        ...process.env,
        API_HOST: apiHost,
        API_PORT: String(apiPort),
        NEXT_DIST_DIR: '.next-test',
      },
      stdio: 'ignore',
    },
  );
  await waitUntilServing(url, Date.now() + 90_000);
  return { api, web, url };
}

async function stopStack(stack: Stack | undefined): Promise<void> {
  if (!stack) return;
  if (stack.web.exitCode === null) {
    stack.web.kill('SIGTERM');
    await once(stack.web, 'exit');
  }
  stack.api.close();
}

describe('web shell on the api with fakes', () => {
  let stack: Stack | undefined;
  beforeAll(async () => {
    stack = await startStack('127.0.0.1');
  });
  afterAll(() => stopStack(stack));

  it('proxies /api/health to the api through the rewrite', async () => {
    const res = await fetch(`${stack!.url}/api/health`);
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(await res.json())).toEqual({
      db: 'down',
      models: 'up',
      provider: 'qwen-local',
    });
  });

  it('serves the app shell, which checks the session in the browser', async () => {
    const res = await fetch(`${stack!.url}/documents`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('AskMyDoc');
    expect(html).toContain('Loading…');
  });

  it('redirects / to /documents, keeping the query', async () => {
    const res = await fetch(`${stack!.url}/?signin=failed`, { redirect: 'manual' });
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('/documents?signin=failed');
  });
});

// Next parses rewrite destinations as path patterns, so a bracketed IPv6 host such as [::1]
// breaks every request at the framework level; only an end-to-end request catches that.
describe('web proxy to an api listening on ::1', () => {
  let stack: Stack | undefined;
  beforeAll(async () => {
    stack = await startStack('::1');
  });
  afterAll(() => stopStack(stack));

  it('reaches /api/health through the rewrite', async () => {
    const res = await fetch(`${stack!.url}/api/health`);
    expect(res.status).toBe(200);
    expect(HealthResponse.parse(await res.json()).models).toBe('up');
  });
});
