/** A background job. `process_version` parses, chunks and embeds one uploaded version. */
export type Job = { kind: 'process_version'; userId: string; versionId: string };

export type JobHandler<K extends Job['kind']> = (job: Extract<Job, { kind: K }>) => Promise<void>;

/** Background job queue. `createJobQueue` is the in-process implementation. */
export interface JobQueue {
  /**
   * Stores a job to run when a slot is free (or at once in inline mode). Resolves once the job is
   * stored and rejects if it can't be, so a caller never reports success with no job queued.
   * Handler failures never reject it; they go to the queue's error reporting.
   */
  enqueue(job: Job): Promise<void>;
  /** Sets the handler for one job kind, replacing any earlier one. */
  register<K extends Job['kind']>(kind: K, handler: JobHandler<K>): void;
  /** Resolves once every enqueued job, including ones enqueued meanwhile, has finished. */
  drain(): Promise<void>;
  /**
   * Removes every job the version still has in the queue, and anything the queue stored about it,
   * so a deleted version leaves nothing behind once this resolves. A running job is not stopped;
   * callers refuse to delete a version while it is processing.
   */
  removeJobs(versionId: string): Promise<void>;
}

export interface JobQueueOptions {
  /** Jobs run at once. Defaults to 1 so embedding doesn't overload a single local GPU. */
  concurrency?: number;
  /** Test mode: run each handler as soon as it's enqueued, ignoring `concurrency`. */
  inline?: boolean;
  /** Called with the error when a handler throws or no handler is registered; the queue keeps going. */
  onError?: (error: unknown, job: Job) => void;
}

function logError(error: unknown, job: Job): void {
  console.error(`job ${job.kind} for version ${job.versionId} failed:`, error);
}

/**
 * In-process queue. Jobs live in memory, so `enqueue` resolves at once;
 * `resumePending` restores them after a restart.
 */
export function createJobQueue(options: JobQueueOptions = {}): JobQueue {
  const { concurrency = 1, inline = false, onError = logError } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }

  const handlers = new Map<Job['kind'], (job: Job) => Promise<void>>();
  const waiting: Job[] = [];
  let running = 0;
  let idleWaiters: (() => void)[] = [];

  async function run(job: Job): Promise<void> {
    try {
      const handler = handlers.get(job.kind);
      if (!handler) throw new Error(`no handler registered for job kind "${job.kind}"`);
      await handler(job);
    } catch (error) {
      try {
        onError(error, job);
      } catch {
        // A faulty onError hook must not stall the queue or leave drain() hanging.
      }
    }
  }

  function settleIfIdle(): void {
    if (running > 0 || waiting.length > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function start(job: Job): void {
    running += 1;
    void run(job).then(() => {
      running -= 1;
      pump();
      settleIfIdle();
    });
  }

  function pump(): void {
    while (running < concurrency && waiting.length > 0) {
      start(waiting.shift() as Job);
    }
  }

  return {
    async enqueue(job) {
      if (inline) {
        start(job);
        return;
      }
      waiting.push(job);
      pump();
    },
    register(kind, handler) {
      handlers.set(kind, handler as (job: Job) => Promise<void>);
    },
    async removeJobs(versionId) {
      const kept = waiting.filter((job) => job.versionId !== versionId);
      waiting.splice(0, waiting.length, ...kept);
      settleIfIdle();
    },
    drain() {
      if (running === 0 && waiting.length === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
  };
}

/**
 * Re-enqueues a `process_version` job for every version left pending or processing by a restart.
 * `findUnfinished` is `findUnfinishedVersions()` from `packages/db/src/repos/system.ts` at boot.
 * Each job is stored before the next is added; rejects if one can't be.
 * Returns how many jobs were enqueued.
 */
export async function resumePending(
  queue: JobQueue,
  findUnfinished: () => Promise<{ userId: string; versionId: string }[]>,
): Promise<number> {
  const unfinished = await findUnfinished();
  for (const { userId, versionId } of unfinished) {
    await queue.enqueue({ kind: 'process_version', userId, versionId });
  }
  return unfinished.length;
}
