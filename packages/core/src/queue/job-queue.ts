/** A background job. `process_version` parses, chunks and embeds one uploaded version. */
export type Job = { kind: 'process_version'; userId: string; versionId: string };

export type JobHandler<K extends Job['kind']> = (job: Extract<Job, { kind: K }>) => Promise<void>;

/** In-process background job queue. Jobs live in memory; `resumePending` restores them after a restart. */
export interface JobQueue {
  /** Adds a job; it runs when a slot is free (or at once in inline mode). Never throws for handler failures. */
  enqueue(job: Job): void;
  /** Sets the handler for one job kind, replacing any earlier one. */
  register<K extends Job['kind']>(kind: K, handler: JobHandler<K>): void;
  /** Resolves once every enqueued job, including ones enqueued meanwhile, has finished. */
  drain(): Promise<void>;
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
    enqueue(job) {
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
    drain() {
      if (running === 0 && waiting.length === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
  };
}

/**
 * Re-enqueues a `process_version` job for every version left pending or processing by a restart.
 * `findUnfinished` is `findUnfinishedVersions()` from `packages/db/src/repos/system.ts` at boot.
 * Returns how many jobs were enqueued.
 */
export async function resumePending(
  queue: JobQueue,
  findUnfinished: () => Promise<{ userId: string; versionId: string }[]>,
): Promise<number> {
  const unfinished = await findUnfinished();
  for (const { userId, versionId } of unfinished) {
    queue.enqueue({ kind: 'process_version', userId, versionId });
  }
  return unfinished.length;
}
