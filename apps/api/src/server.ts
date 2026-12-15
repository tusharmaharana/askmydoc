import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BullJobQueue,
  checkLlamaParseKey,
  createModels,
  createParser,
  LocalFileStore,
  loadConfig,
  markVersionFailedAfterRetries,
  pingRedis,
  processVersion,
  readJobTimeoutMs,
  rescanUnfinished,
  resumePending,
  type AppConfig,
  type BullJobQueueOptions,
  type Job,
  type JobQueue,
} from '@askmydoc/core';
import {
  activateVersion,
  closeConnections,
  findUnfinishedVersions,
  getVersion,
  saveChunks,
  savePages,
  setVersionStatus,
} from '@askmydoc/db';
import { createApp, type AppDeps } from './app';
import { createGithubClient } from './auth/github-client';
import { argon2Hasher } from './auth/password-hasher';
import { modelsReachability } from './health';
import {
  checkGithubEnv,
  checkStartup,
  resolveFakeAuth,
  resolveHost,
  resolveRedisUrl,
  resolveWebOrigin,
  StartupError,
} from './startup';

// fakeAuth is not an option: it always comes from env, through the same check that may refuse to start.
export interface ServerOptions extends Partial<Omit<AppDeps, 'config' | 'fakeAuth' | 'webOrigin'>> {
  env: NodeJS.ProcessEnv;
  port: number;
  /**
   * Registers the job handlers, before the worker starts and unfinished versions are re-enqueued,
   * so none is dropped. Defaults to the `process_version` pipeline.
   */
  registerJobHandlers?: (queue: JobQueue, deps: AppDeps) => void;
  /** Overrides for the `BullJobQueue` made when no `queue` is given; tests isolate theirs. */
  bullQueue?: Pick<BullJobQueueOptions, 'queueName' | 'prefix'>;
}

/** A listening API. `close` stops listening, then the job queue, then the database pools. */
export interface StartedServer {
  server: Server;
  queue: JobQueue;
  close(): Promise<void>;
}

const uploadsDir = fileURLToPath(new URL('../../../data/uploads', import.meta.url));
const DEFAULT_PORT = 4000;

function registerPipeline(queue: JobQueue, deps: AppDeps): void {
  const pipeline = {
    getVersion,
    setVersionStatus,
    savePages,
    saveChunks,
    activateVersion,
    parser: createParser({ llamaParse: deps.config.llamaParse && { ...deps.config.llamaParse } }),
    embedder: deps.models.embedder,
    files: deps.fileStore,
  };
  queue.register('process_version', (job) => processVersion(pipeline, job));
}

// The queue's default logger prints the whole error, whose message may quote document text
// (isolation rule 3); only the class name and the pipeline's `reason` tag are logged.
export function logJobFailure(error: unknown, job: Job): void {
  const name = error instanceof Error ? error.name : typeof error;
  const reason = (error as { reason?: unknown } | undefined)?.reason;
  const detail = typeof reason === 'string' ? `${name} (${reason})` : name;
  console.error(`job ${job.kind} for version ${job.versionId} failed: ${detail}`);
}

// A parse that may run as long as the whole attempt would leave no time to chunk and embed.
function checkLlamaParseTimeout(config: AppConfig, jobTimeoutMs: number): void {
  if (config.llamaParse && config.llamaParse.timeoutMs >= jobTimeoutMs) {
    throw new StartupError(
      `LLAMA_PARSE_TIMEOUT_MS (${config.llamaParse.timeoutMs}) must be below JOB_TIMEOUT_MS ` +
        `(${jobTimeoutMs}), so a parse leaves time to chunk and embed.`,
    );
  }
}

// The key is checked without delaying startup: without LlamaParse the API still serves text and
// local PDF parsing.
function warnOnLlamaParseKey(config: AppConfig): void {
  if (!config.llamaParse) return;
  void checkLlamaParseKey(config.llamaParse).then((result) => {
    if (result === 'rejected') {
      console.warn('!!! LlamaParse key rejected; PDFs fall back to local text, DOCX fails. !!!');
    } else if (result === 'unreachable') {
      console.warn(
        'LlamaParse is unreachable; until it is, PDFs fall back to local text and DOCX fails.',
      );
    }
  });
}

async function connectBullQueue(options: ServerOptions, jobTimeoutMs: number) {
  const url = resolveRedisUrl(options.env);
  try {
    await pingRedis(url);
  } catch {
    // The URL holds the Redis password, so it is not part of the message.
    throw new StartupError(
      'Redis is not reachable at REDIS_URL; uploads cannot be queued. Start it with `npm run dev`.',
    );
  }
  return new BullJobQueue({
    url,
    jobTimeoutMs,
    onError: logJobFailure,
    onFinalFailure: (job, error) => markVersionFailedAfterRetries({ setVersionStatus }, job, error),
    ...options.bullQueue,
  });
}

/**
 * Checks the configuration, starts the job queue, recovers unfinished jobs and starts listening.
 * Throws if it must not start, after closing the Redis and database connections it opened.
 */
export async function startServer(options: ServerOptions): Promise<StartedServer> {
  const config = loadConfig(options.env);
  const jobTimeoutMs = readJobTimeoutMs(options.env);
  checkLlamaParseTimeout(config, jobTimeoutMs);
  const fakeAuth = resolveFakeAuth(options.env);
  checkGithubEnv(options.env, fakeAuth);
  const webOrigin = resolveWebOrigin(options.env);

  let bull: BullJobQueue | undefined;
  try {
    await checkStartup(config);
    // Test runs are not exposed; anywhere else a forgotten AUTH_MODE=fake must be hard to miss.
    if (fakeAuth && options.env.NODE_ENV !== 'test') {
      console.warn(
        '!!! AUTH_MODE=fake: any client that reaches this API can act as any user with the ' +
          'x-test-user-id header. Local development only; never expose this server. !!!',
      );
    }
    const queue = options.queue ?? (bull = await connectBullQueue(options, jobTimeoutMs));

    const deps: AppDeps = {
      config,
      models: options.models ?? createModels(config.preset),
      queue,
      fileStore: options.fileStore ?? new LocalFileStore(uploadsDir),
      fakeAuth,
      github:
        options.github ??
        createGithubClient({
          clientId: options.env.GITHUB_CLIENT_ID ?? '',
          clientSecret: options.env.GITHUB_CLIENT_SECRET ?? '',
          redirectUri: `${webOrigin}/api/auth/github/callback`,
        }),
      passwords: options.passwords ?? argon2Hasher,
      webOrigin,
    };
    (options.registerJobHandlers ?? registerPipeline)(queue, deps);
    let resumed: number;
    if (bull) {
      await bull.start();
      resumed = await rescanUnfinished(bull, findUnfinishedVersions);
      await bull.cleanFailedJobs();
    } else {
      resumed = await resumePending(queue, findUnfinishedVersions);
    }
    if (resumed > 0) console.log(`Resumed ${resumed} unfinished version(s).`);

    const server = createApp(deps).listen(options.port, resolveHost(options.env));
    await once(server, 'listening');

    warnOnLlamaParseKey(config);
    // Model reachability is not a startup condition: warn and keep serving.
    void modelsReachability(deps.models.embedder).then((models) => {
      if (models === 'down') {
        console.warn(
          `Model server for ${config.preset.name} is unreachable; /api/health reports models: down.`,
        );
      }
    });
    const ownedQueue = bull;
    return {
      server,
      queue,
      async close() {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        // Failure hooks write the version's status, so the queue closes before the pools.
        await ownedQueue?.close();
        await closeConnections();
      },
    };
  } catch (error) {
    // The refusal's own error is the one to report; a failing cleanup must not replace it.
    await bull?.close().catch(() => {});
    await closeConnections().catch(() => {});
    throw error;
  }
}

async function main(): Promise<void> {
  const port = Number(process.env.API_PORT) || DEFAULT_PORT;
  const started = await startServer({ env: process.env, port });
  const { address } = started.server.address() as AddressInfo;
  console.log(`API listening on http://${address}:${port}`);
  const shutdown = () =>
    void started.close().catch((error: unknown) => console.error('shutdown failed:', error));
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
