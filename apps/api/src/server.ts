import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createJobQueue,
  createModels,
  LocalFileStore,
  loadConfig,
  resumePending,
  type JobQueue,
} from '@askmydoc/core';
import { closeConnections, findUnfinishedVersions } from '@askmydoc/db';
import { createApp, type AppDeps } from './app';
import { createGithubClient } from './auth/github-client';
import { modelsReachability } from './health';
import { checkStartup, resolveFakeAuth, resolveHost, resolveWebOrigin } from './startup';

// fakeAuth is not an option: it always comes from env, through the same check that may refuse to start.
export interface ServerOptions extends Partial<Omit<AppDeps, 'config' | 'fakeAuth' | 'webOrigin'>> {
  env: NodeJS.ProcessEnv;
  port: number;
  /** Registers the job handlers; runs before unfinished versions are re-enqueued, so none is dropped. */
  registerJobHandlers?: (queue: JobQueue) => void;
}

const uploadsDir = fileURLToPath(new URL('../../../data/uploads', import.meta.url));
const DEFAULT_PORT = 4000;

/** Checks the configuration, resumes unfinished jobs and starts listening. Throws if it must not start. */
export async function startServer(options: ServerOptions): Promise<Server> {
  const config = loadConfig(options.env);
  const fakeAuth = resolveFakeAuth(options.env);
  const webOrigin = resolveWebOrigin(options.env);
  await checkStartup(config);
  // Test runs are not exposed; anywhere else a forgotten AUTH_MODE=fake must be hard to miss.
  if (fakeAuth && options.env.NODE_ENV !== 'test') {
    console.warn(
      '!!! AUTH_MODE=fake: any client that reaches this API can act as any user with the ' +
        'x-test-user-id header. Local development only; never expose this server. !!!',
    );
  }

  const deps: AppDeps = {
    config,
    models: options.models ?? createModels(config.preset),
    // Concurrency 1 (the queue's default): embedding on one local GPU gains nothing from more.
    queue: options.queue ?? createJobQueue(),
    fileStore: options.fileStore ?? new LocalFileStore(uploadsDir),
    fakeAuth,
    github:
      options.github ??
      createGithubClient({
        clientId: options.env.GITHUB_CLIENT_ID ?? '',
        clientSecret: options.env.GITHUB_CLIENT_SECRET ?? '',
        redirectUri: `${webOrigin}/api/auth/github/callback`,
      }),
    webOrigin,
  };
  options.registerJobHandlers?.(deps.queue);
  const resumed = await resumePending(deps.queue, findUnfinishedVersions);
  if (resumed > 0) console.log(`Resumed ${resumed} unfinished version(s).`);

  const server = createApp(deps).listen(options.port, resolveHost(options.env));
  await once(server, 'listening');

  // Model reachability is not a startup condition: warn and keep serving.
  void modelsReachability(deps.models.embedder).then((models) => {
    if (models === 'down') {
      console.warn(
        `Model server for ${config.preset.name} is unreachable; /api/health reports models: down.`,
      );
    }
  });
  return server;
}

async function main(): Promise<void> {
  const port = Number(process.env.API_PORT) || DEFAULT_PORT;
  const server = await startServer({ env: process.env, port });
  const { address } = server.address() as AddressInfo;
  console.log(`API listening on http://${address}:${port}`);
  const shutdown = () => server.close(() => void closeConnections());
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    await closeConnections();
    process.exitCode = 1;
  });
}
