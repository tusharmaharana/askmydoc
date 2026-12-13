import { Queue, Worker, type Job as StoredJob, type JobState } from 'bullmq';
import { Redis } from 'ioredis';
import { ConfigError } from '../config/env';
import type { Job, JobHandler, JobQueue } from './job-queue';

export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const FAILED_JOB_RETENTION_SECONDS = 24 * 60 * 60;
const ATTEMPTS = 3;
const DEFAULT_BACKOFF_DELAY_MS = 5000;
const DRAIN_POLL_MS = 50;
const READY_WAIT_MS = 2000;

/** The only fields stored in Redis for a job; the job kind is stored as the BullMQ job name. */
type StoredData = { userId: string; versionId: string };

// BullMQ stores an error's message as failedReason and its stack in the job, and handler errors
// can quote document text (isolation rule 3). The worker throws these fixed errors instead and
// keeps the original only in memory for onError and onFinalFailure.
class GenericJobError extends Error {
  constructor(
    message: 'job failed' | 'job timed out',
    readonly original: unknown,
  ) {
    super(message);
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
      if (stored) void this.reportFailure(stored, error);
    });
    this.worker.on('error', (error) => console.error('job worker error:', error));
    await this.worker.waitUntilReady();
  }

  /** Resolves when the queue has no waiting, delayed or active jobs. */
  async drain(): Promise<void> {
    for (;;) {
      const counts = await this.queue.getJobCounts('waiting', 'prioritized', 'delayed', 'active');
      if (Object.values(counts).every((count) => count === 0)) return;
      await new Promise((resolve) => setTimeout(resolve, DRAIN_POLL_MS));
    }
  }

  /** The state of the version's job, or `undefined` if BullMQ has none. Used by the boot rescan. */
  async getJobState(versionId: string): Promise<JobState | undefined> {
    const state = await this.queue.getJobState(versionId);
    return state === 'unknown' ? undefined : state;
  }

  /** Removes the version's job only if it has failed, so the rescan can enqueue it again. */
  async removeFailedJob(versionId: string): Promise<boolean> {
    if ((await this.getJobState(versionId)) !== 'failed') return false;
    return (await this.queue.remove(versionId)) === 1;
  }

  /** Removes any job for the version, so a deleted version leaves nothing in Redis. */
  async removeVersionJobs(versionId: string): Promise<void> {
    await this.queue.remove(versionId);
  }

  /** Stops the worker after its current job and closes the Redis connections. */
  async close(): Promise<void> {
    await this.worker?.close();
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
      if (stored.attemptsMade >= (stored.opts.attempts ?? 1)) {
        await this.options.onFinalFailure?.(job, original);
      }
    } catch (hookError) {
      console.error(`failure hook for version ${job.versionId} threw:`, hookError);
    }
  }
}
