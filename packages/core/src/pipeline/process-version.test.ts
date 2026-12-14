import { describe, expect, it, vi } from 'vitest';
import { createChunker } from '../chunker/create-chunker';
import { FakeEmbedder } from '../fakes/embedder';
import type { Embedder, FileStore } from '../interfaces';
import { ModelError, ModelsUnavailableError } from '../models/openai-compatible';
import { FakeParser } from '../fakes/parser';
import { ParserError } from '../parser/errors';
import { TextParser } from '../parser/text-parser';
import type { Job } from '../queue/job-queue';
import {
  markVersionFailedAfterRetries,
  processVersion,
  type PipelineVersion,
  type ProcessVersionDeps,
} from './process-version';

const USER = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const DOCUMENT = '00000000-0000-4000-8000-000000000003';
const SECRET = 'the secret recipe is cinnamon';
const job: Extract<Job, { kind: 'process_version' }> = {
  kind: 'process_version',
  userId: USER,
  versionId: VERSION,
};

function version(overrides: Partial<PipelineVersion> = {}): PipelineVersion {
  return {
    documentId: DOCUMENT,
    filename: 'notes.txt',
    mime: 'text/plain',
    storagePath: `${USER}/${VERSION}`,
    status: 'pending',
    ...overrides,
  };
}

function setup({
  stored = version() as PipelineVersion | null,
  file = Buffer.from(`Chapter one.\n\n${SECRET}.`) as Buffer | Error,
  embedder = new FakeEmbedder(4) as Embedder,
  setStatusResult = true,
} = {}) {
  const repos = {
    getVersion: vi.fn<ProcessVersionDeps['getVersion']>(async () => stored),
    setVersionStatus: vi.fn<ProcessVersionDeps['setVersionStatus']>(async () => setStatusResult),
    savePages: vi.fn<ProcessVersionDeps['savePages']>(async () => {}),
    saveChunks: vi.fn<ProcessVersionDeps['saveChunks']>(async () => {}),
    activateVersion: vi.fn<ProcessVersionDeps['activateVersion']>(async () => true),
  };
  const files: FileStore = {
    put: vi.fn(),
    delete: vi.fn(),
    get: vi.fn(async () => {
      if (file instanceof Error) throw file;
      return file;
    }),
  };
  const deps: ProcessVersionDeps = { ...repos, parser: new TextParser(), embedder, files };
  const writes = [repos.setVersionStatus, repos.savePages, repos.saveChunks, repos.activateVersion];
  return { deps, repos, files, writes, run: () => processVersion(deps, job) };
}

function failingEmbedder(error: Error): Embedder {
  return { dim: 4, model: 'failing', embed: () => Promise.reject(error) };
}

function fsError(code: string): Error {
  return Object.assign(new Error(`${code}: open '${SECRET}'`), { code });
}

describe('processVersion', () => {
  it('tags the generic error with the original SQLSTATE, never its text', async () => {
    const { run, repos } = setup();
    const pgError = Object.assign(new Error(`duplicate key: ${SECRET}`), { code: '23505' });
    repos.saveChunks.mockRejectedValueOnce(
      Object.assign(new Error(`Failed query: ${SECRET}`), { cause: pgError }),
    );
    const thrown = (await run().catch((error: unknown) => error)) as Error & { reason?: string };
    expect(thrown.reason).toBe('Error 23505');
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain(SECRET);
  });

  it('takes a version from processing to ready and activates it', async () => {
    const { repos, run, deps, files } = setup();
    await run();

    expect(files.get).toHaveBeenCalledWith(`${USER}/${VERSION}`);
    const pages = [{ page: 1, markdown: `Chapter one.\n\n${SECRET}.` }];
    expect(repos.savePages).toHaveBeenCalledWith(USER, VERSION, pages);
    const drafts = createChunker().chunk(pages);
    const vectors = await deps.embedder.embed(drafts.map((d) => d.text));
    expect(repos.saveChunks).toHaveBeenCalledWith(
      USER,
      VERSION,
      drafts.map((d, i) => ({ ...d, embedding: vectors[i] })),
    );
    expect(repos.setVersionStatus.mock.calls).toEqual([
      [USER, VERSION, 'processing'],
      [USER, VERSION, 'ready', { warnings: [] }],
    ]);
    expect(repos.activateVersion).toHaveBeenCalledWith(USER, DOCUMENT, VERSION);
    expect(repos.setVersionStatus.mock.invocationCallOrder[1]).toBeLessThan(
      repos.activateVersion.mock.invocationCallOrder[0]!,
    );
  });

  it("stores the parser's warnings on the version when it becomes ready", async () => {
    const { deps, repos, run } = setup();
    const pages = [{ page: 1, markdown: 'Some text.' }];
    deps.parser = new FakeParser(pages, ['tables_degraded']);
    await run();
    expect(repos.setVersionStatus).toHaveBeenLastCalledWith(USER, VERSION, 'ready', {
      warnings: ['tables_degraded'],
    });
  });

  it('stores an empty warning list when the parser reports none', async () => {
    const { deps, repos, run } = setup();
    deps.parser = new FakeParser([{ page: 1, markdown: 'Some text.' }]);
    await run();
    expect(repos.setVersionStatus).toHaveBeenLastCalledWith(USER, VERSION, 'ready', {
      warnings: [],
    });
  });

  it("passes the job's userId as the first argument of every repo call", async () => {
    const { repos, run } = setup();
    await run();
    for (const repo of Object.values(repos)) {
      expect(repo).toHaveBeenCalled();
      for (const call of repo.mock.calls) expect(call[0]).toBe(USER);
    }
  });

  it('touches nothing when the version is gone or belongs to another user', async () => {
    const { run, writes, files } = setup({ stored: null });
    await expect(run()).resolves.toBeUndefined();
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(files.get).not.toHaveBeenCalled();
  });

  it('stops before reading the file when the status update finds no version', async () => {
    const { run, repos, files } = setup({ setStatusResult: false });
    await expect(run()).resolves.toBeUndefined();
    expect(repos.setVersionStatus).toHaveBeenCalledTimes(1);
    expect(files.get).not.toHaveBeenCalled();
    expect(repos.savePages).not.toHaveBeenCalled();
    expect(repos.saveChunks).not.toHaveBeenCalled();
    expect(repos.activateVersion).not.toHaveBeenCalled();
  });

  it('does not re-run a failed version', async () => {
    const { run, writes } = setup({ stored: version({ status: 'failed' }) });
    await run();
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it('finishes activation when a run died after marking the version ready', async () => {
    const { run, repos } = setup();
    repos.activateVersion.mockRejectedValueOnce(new Error('connection lost'));
    await expect(run()).rejects.toThrow('processing failed');

    repos.getVersion.mockResolvedValueOnce(version({ status: 'ready' }));
    repos.setVersionStatus.mockClear();
    repos.saveChunks.mockClear();
    await run();
    expect(repos.activateVersion).toHaveBeenLastCalledWith(USER, DOCUMENT, VERSION);
    expect(repos.activateVersion).toHaveBeenCalledTimes(2);
    expect(repos.setVersionStatus).not.toHaveBeenCalled();
    expect(repos.saveChunks).not.toHaveBeenCalled();
  });

  it.each(['pending', 'ready'] as const)(
    'stops without error when another version won activation (%s version)',
    async (status) => {
      const { run, repos } = setup({ stored: version({ status }) });
      repos.activateVersion.mockResolvedValue(false);

      await expect(run()).resolves.toBeUndefined();

      expect(repos.activateVersion).toHaveBeenCalledOnce();
      expect(repos.activateVersion).toHaveBeenCalledWith(USER, DOCUMENT, VERSION);
      expect(repos.setVersionStatus).not.toHaveBeenCalledWith(
        USER,
        VERSION,
        'failed',
        expect.anything(),
      );
    },
  );

  it('re-runs the whole pipeline for a version a crashed run left processing', async () => {
    const { run, repos } = setup({ stored: version({ status: 'processing' }) });
    await run();
    expect(repos.savePages).toHaveBeenCalled();
    expect(repos.saveChunks).toHaveBeenCalled();
    expect(repos.setVersionStatus).toHaveBeenLastCalledWith(USER, VERSION, 'ready', {
      warnings: [],
    });
    expect(repos.activateVersion).toHaveBeenCalledWith(USER, DOCUMENT, VERSION);
  });

  it.each([
    [
      'an unsupported type',
      { stored: version({ mime: 'application/pdf', filename: 'a.pdf' }) },
      'unsupported file type',
    ],
    ['an empty document', { file: Buffer.from('  \n ') }, 'document is empty'],
    ['an unreadable file', { file: Buffer.from([0xff, 0xfe, 0x00]) }, 'could not read file'],
    ['a missing file', { file: fsError('ENOENT') }, 'could not read file'],
  ])('marks %s failed at once without throwing', async (_, options, message) => {
    const { run, repos } = setup(options);
    await expect(run()).resolves.toBeUndefined();
    expect(repos.setVersionStatus).toHaveBeenLastCalledWith(USER, VERSION, 'failed', {
      error: message,
    });
    expect(repos.saveChunks).not.toHaveBeenCalled();
    expect(repos.activateVersion).not.toHaveBeenCalled();
  });

  it('stores the fixed message when a parser error carries document text', async () => {
    const { run, repos, deps } = setup();
    deps.parser = { parse: () => Promise.reject(new ParserError(`bad line: ${SECRET}`)) };
    const result = await run().then(
      () => 'resolved',
      (error: unknown) => error,
    );
    expect(result).toBe('resolved');
    expect(repos.setVersionStatus).toHaveBeenLastCalledWith(USER, VERSION, 'failed', {
      error: 'could not read file',
    });
    expect(JSON.stringify(repos.setVersionStatus.mock.calls)).not.toContain(SECRET);
  });

  it.each(['EIO', 'EMFILE'])(
    'retries a %s from the file store instead of failing',
    async (code) => {
      const { run, repos } = setup({ file: fsError(code) });
      const thrown = (await run().catch((error: unknown) => error)) as Error;
      expect(thrown.message).toBe('processing failed');
      expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain(SECRET);
      expect(repos.setVersionStatus.mock.calls).toEqual([[USER, VERSION, 'processing']]);
    },
  );

  it('throws so the queue retries when the model is unreachable, leaving the version processing', async () => {
    const { run, repos } = setup({
      embedder: failingEmbedder(new ModelsUnavailableError('Model server unreachable')),
    });
    await expect(run()).rejects.toBeInstanceOf(ModelsUnavailableError);
    expect(repos.setVersionStatus.mock.calls).toEqual([[USER, VERSION, 'processing']]);
    expect(repos.saveChunks).not.toHaveBeenCalled();
    expect(repos.activateVersion).not.toHaveBeenCalled();
  });

  it('replaces any other error with a generic one that carries no document text', async () => {
    const { run, repos, deps } = setup();
    const dbError = new Error(`Failed query: insert into chunks params: ${SECRET}`);
    repos.saveChunks.mockRejectedValueOnce(dbError);
    const thrown = await run().catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBe(dbError);
    expect((thrown as Error).message).toBe('processing failed');
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain(SECRET);
    expect((thrown as Error).cause).toBeUndefined();
    expect((thrown as { reason?: string }).reason).toBe('Error');

    await markVersionFailedAfterRetries(deps, job, thrown);
    for (const call of repos.setVersionStatus.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(SECRET);
    }
  });

  it('sanitizes model errors that may echo the input', async () => {
    const { run } = setup({
      embedder: failingEmbedder(new ModelError(`400: bad input ${SECRET}`)),
    });
    const thrown = (await run().catch((error: unknown) => error)) as Error;
    expect(thrown.message).toBe('processing failed');
  });

  it('sanitizes an error raised while storing a permanent failure', async () => {
    const { run, repos } = setup({ file: Buffer.from('') });
    repos.setVersionStatus
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error(`params: ${SECRET}`));
    const thrown = (await run().catch((error: unknown) => error)) as Error;
    expect(thrown.message).toBe('processing failed');
  });
});

describe('markVersionFailedAfterRetries', () => {
  it('marks the version failed with "model unavailable" after a model outage', async () => {
    const { deps, repos } = setup();
    await markVersionFailedAfterRetries(deps, job, new ModelsUnavailableError('down'));
    expect(repos.setVersionStatus).toHaveBeenCalledWith(USER, VERSION, 'failed', {
      error: 'model unavailable',
    });
  });

  it('marks the version failed with a generic message for any other error', async () => {
    const { deps, repos } = setup();
    await markVersionFailedAfterRetries(deps, job, new Error(SECRET));
    expect(repos.setVersionStatus).toHaveBeenCalledWith(USER, VERSION, 'failed', {
      error: 'processing failed',
    });
  });
});
