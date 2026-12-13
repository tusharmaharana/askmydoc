import { Queue, UnrecoverableError, Worker, type Job as StoredJob } from 'bullmq';
import { Redis } from 'ioredis';
import { ConfigError } from '../config/env';
import type { Job, JobHandler, JobQueue } from './job-queue';

export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const FAILED_JOB_RETENTION_SECONDS = 24 * 60 * 60;
const ATTEMPTS = 3;
const DEFAULT_BACKOFF_DELAY_MS = 5000;
const DRAIN_POLL_MS = 50;
const READY_WAIT_MS = 2000;
// BullMQ's event stream keeps job ids (version ids) for up to 10,000 entries by default; a short
// stream lets them age out soon and keeps removeJobs' scan of it cheap (delete means gone).
const EVENT_STREAM_MAX_LEN = 100;

/** The only fields stored in Redis for a job; the job kind is stored as the BullMQ job name. */
type StoredData = { userId: string; versionId: string };

/** Where a version's job is in the queue; `waiting` includes BullMQ's prioritized jobs. */
export type QueuedJobState = 'waiting' | 'delayed' | 'active' | 'completed' | 'failed';

// BullMQ stores an error's message as failedReason and its stack in the job, and handler errors
// can quote document text (isolation rule 3). The worker throws these fixed errors instead and
// keeps the original only in memory for onError and onFinalFailure.
class GenericJobError extends Error {
  constructor(
    message: 'job failed' | 'job timed out',
    readonly original: unknown,
  ) {
    super(message);
    // BullMQ recognises an UnrecoverableError by name, so wrapping must not turn it retryable.
    if (original instanceof UnrecoverableError) this.name = 'UnrecoverableError';
  }
}

/**
 * Connects to `url`, sends PING and disconnects; rejects if Redis does not answer within
 * `timeoutMs`. The API calls it at boot, because without Redis no upload can be queued.
 */
export async function pingRedis(url: string, timeoutMs = READY_WAIT_MS): Promise<void> {
  const client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  // Connection errors surface through connect() and ping(); without a listener ioredis also
  // reports them as unhandled.
  client.on('error', () => {});
  let timer: NodeJS.Timeout | undefined;
  try {
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis did not answer in time')), timeoutMs);
    });
    await Promise.race([client.connect().then(() => client.ping()), timedOut]);
  } finally {
    clearTimeout(timer);
    client.disconnect();
  }
}

/**
 * Reads `JOB_TIMEOUT_MS`: how long one attempt may run and the worker's lock duration.
 * Defaults to 10 minutes, so a slow model costs latency rather than failures.
 */
export function readJobTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env.JOB_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_JOB_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(
      `JOB_TIMEOUT_MS must be a positive whole number of milliseconds, got "${raw}".`,
    );
  }
  return value;
}

export interface BullJobQueueOptions {
  /** `REDIS_URL`. */
  url: string;
  /** Defaults to `jobs`. Tests pass a unique name. */
  queueName?: string;
  /** BullMQ key prefix; defaults to BullMQ's `bull`. */
  prefix?: string;
  /** Timeout for one attempt and the worker's lock duration; see `readJobTimeoutMs`. */
  jobTimeoutMs?: number;
  /** First retry delay; later ones double. Defaults to 5 s. */
  backoffDelayMs?: number;
  /** Called with the original error on every failed attempt. Defaults to logging it. */
  onError?: (error: unknown, job: Job) => void;
  /**
   * Called once when a job's last attempt fails, with the original error, so the caller can mark
   * the version failed. Not called for attempts that will be retried.
   */
  onFinalFailure?: (job: Job, error: unknown) => void | Promise<void>;
}

function logError(error: unknown, job: Job): void {
  console.error(`job ${job.kind} for version ${job.versionId} failed:`, error);
}

function toJob(stored: StoredJob<StoredData>): Job {
  return {
    kind: stored.name as Job['kind'],
    userId: stored.data.userId,
    versionId: stored.data.versionId,
  };
}

/**
 * `JobQueue` on Redis with BullMQ. The job id is the version id, so enqueuing a version that
 * already has a job does nothing. Call `register`, then `start` to run the worker (concurrency 1),
 * and `close` on shutdown.
 */
export class BullJobQueue implements JobQueue {
  private readonly handlers = new Map<Job['kind'], (job: Job) => Promise<void>>();
  private readonly queueConnection: Redis;
  private readonly queue: Queue<StoredData>;
  private workerConnection: Redis | undefined;
  private worker: Worker<StoredData> | undefined;
  private readonly jobTimeoutMs: number;
  private readonly pendingHooks = new Set<Promise<void>>();

  constructor(private readonly options: BullJobQueueOptions) {
    this.jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    // No offline queue, so enqueue rejects while Redis is down instead of waiting for it.
    this.queueConnection = new Redis(options.url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    this.queue = new Queue<StoredData>(options.queueName ?? 'jobs', {
      connection: this.queueConnection,
      prefix: options.prefix,
      streams: { events: { maxLen: EVENT_STREAM_MAX_LEN } },
    });
  }

  async enqueue(job: Job): Promise<void> {
    await this.waitForQueueConnection();
    const data: StoredData = { userId: job.userId, versionId: job.versionId };
    await this.queue.add(job.kind, data, {
      jobId: job.versionId,
      attempts: ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: this.options.backoffDelayMs ?? DEFAULT_BACKOFF_DELAY_MS,
      },
      removeOnComplete: true,
      removeOnFail: { age: FAILED_JOB_RETENTION_SECONDS },
      stackTraceLimit: 0,
    });
  }

  register<K extends Job['kind']>(kind: K, handler: JobHandler<K>): void {
    this.handlers.set(kind, handler as (job: Job) => Promise<void>);
  }

  /** Starts the worker. Jobs stored while it was stopped, and stalled ones, are picked up. */
  async start(): Promise<void> {
    if (this.worker) return;
    this.workerConnection = new Redis(this.options.url, { maxRetriesPerRequest: null });
    this.worker = new Worker<StoredData>(this.queue.name, (stored) => this.process(stored), {
      connection: this.workerConnection,
      prefix: this.options.prefix,
      concurrency: 1,
      lockDuration: this.jobTimeoutMs,
    });
    this.worker.on('failed', (stored, error) => {
      if (!stored) return;
      const hook = this.reportFailure(stored, error);
      this.pendingHooks.add(hook);
      void hook.finally(() => this.pendingHooks.delete(hook));
    });
    this.worker.on('error', (error) => console.error('job worker error:', error));
    await this.worker.waitUntilReady();
  }

  /**
   * Resolves when the queue has no waiting, delayed or active jobs and every `onFinalFailure`
   * hook has finished.
   */
  async drain(): Promise<void> {
    let idleChecks = 0;
    // The worker emits `failed` only after its own Redis reply arrives, which can come after
    // this connection already sees no active job; an idle second check covers that gap.
    while (idleChecks < 2) {
      await Promise.all(this.pendingHooks);
      const counts = await this.queue.getJobCounts('waiting', 'prioritized', 'delayed', 'active');
      const idle =
        this.pendingHooks.size === 0 && Object.values(counts).every((count) => count === 0);
      idleChecks = idle ? idleChecks + 1 : 0;
      if (idleChecks < 2) await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
    }
  }

  /** The state of the version's job, or `undefined` if BullMQ has none. Used by the boot rescan. */
  async getJobState(versionId: string): Promise<QueuedJobState | undefined> {
    const state = await this.queue.getJobState(versionId);
    switch (state) {
      case 'unknown':
        return undefined;
      case 'prioritized':
      case 'waiting-children':
        return 'waiting';
      default:
        return state;
    }
  }

  /**
   * Removes the version's job only if it has failed or completed, so the rescan can enqueue it
   * again; BullMQ ignores a new job under the id of one it still holds.
   */
  async removeFinishedJob(versionId: string): Promise<boolean> {
    const state = await this.getJobState(versionId);
    if (state !== 'failed' && state !== 'completed') return false;
    return (await this.queue.remove(versionId)) === 1;
  }

  /**
   * Removes failed jobs older than `olderThanMs` (default 24 h). BullMQ applies `removeOnFail`'s
   * age only when another job fails, so on a quiet queue a failed job's ids would outlive it.
   */
  async cleanFailedJobs(olderThanMs = FAILED_JOB_RETENTION_SECONDS * 1000): Promise<void> {
    // A limit of 0 means no limit in BullMQ's clean.
    await this.queue.clean(olderThanMs, 0, 'failed');
  }

  /**
   * Removes any job for the version, so a deleted version leaves nothing in Redis.
   * Returns whether one was removed: false when there was none or it is active, since BullMQ
   * won't remove a locked job.
   */
  async removeVersionJobs(versionId: string): Promise<boolean> {
    if ((await this.getJobState(versionId)) === undefined) return false;
    return (await this.queue.remove(versionId)) === 1;
  }

  /**
   * Removes the version's job, then every event-stream entry that names the version, so the id is
   * gone from Redis when this resolves. An active job stays, as in `removeVersionJobs`.
   */
  async removeJobs(versionId: string): Promise<void> {
    await this.removeVersionJobs(versionId);
    // Removing the job writes a `removed` event carrying its id, so the stream is purged last.
    const eventsKey = this.queue.toKey('events');
    const entries = await this.queueConnection.xrange(eventsKey, '-', '+');
    const matching = entries
      .filter(([, fields]) => fields.some((field) => field.includes(versionId)))
      .map(([id]) => id);
    if (matching.length > 0) await this.queueConnection.xdel(eventsKey, ...matching);
  }

  /** Stops the worker after its current job, waits for failure hooks and closes the connections. */
  async close(): Promise<void> {
    await this.worker?.close();
    await Promise.all(this.pendingHooks);
    await this.queue.close();
    for (const connection of [this.workerConnection, this.queueConnection]) {
      if (connection && connection.status !== 'end') connection.disconnect();
    }
  }

  // BullMQ waits indefinitely for a connection that has never been ready, so an upload would hang
  // while Redis is down; give it a short wait instead and then reject.
  private async waitForQueueConnection(): Promise<void> {
    const connection = this.queueConnection;
    if (connection.status === 'ready') return;
    let onReady: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        onReady = resolve;
        connection.once('ready', onReady);
        timer = setTimeout(() => reject(new Error('Redis is not reachable')), READY_WAIT_MS);
      });
    } finally {
      clearTimeout(timer);
      if (onReady) connection.removeListener('ready', onReady);
    }
  }

  private async process(stored: StoredJob<StoredData>): Promise<void> {
    const job = toJob(stored);
    let timer: NodeJS.Timeout | undefined;
    try {
      const handler = this.handlers.get(job.kind);
      if (!handler) throw new Error(`no handler registered for job kind "${job.kind}"`);
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new GenericJobError(
                'job timed out',
                new Error(`timed out after ${this.jobTimeoutMs} ms`),
              ),
            ),
          this.jobTimeoutMs,
        );
      });
      await Promise.race([handler(job), timedOut]);
    } catch (error) {
      if (error instanceof GenericJobError) throw error;
      throw new GenericJobError('job failed', error);
    } finally {
      clearTimeout(timer);
    }
  }

  private async reportFailure(stored: StoredJob<StoredData>, error: Error): Promise<void> {
    const job = toJob(stored);
    const original = error instanceof GenericJobError ? error.original : error;
    try {
      (this.options.onError ?? logError)(original, job);
      // finishedOn is set only once the job has really moved to failed, which also covers an
      // UnrecoverableError failing it before its last attempt.
      if (typeof stored.finishedOn === 'number') {
        await this.options.onFinalFailure?.(job, original);
      }
    } catch (hookError) {
      console.error(`failure hook for version ${job.versionId} threw:`, hookError);
    }
  }
}
