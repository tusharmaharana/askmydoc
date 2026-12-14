import { createChunker } from '../chunker/create-chunker';
import type {
  ChunkDraft,
  Chunker,
  DocumentParser,
  Embedder,
  FileStore,
  ParsedDocument,
  ParsedPage,
} from '../interfaces';
import { ModelsUnavailableError } from '../models/openai-compatible';
import {
  EmptyDocumentError,
  ParserError,
  UnreadableFileError,
  UnsupportedTypeError,
} from '../parser/errors';
import type { Job } from '../queue/job-queue';

/** Processing status of a version, as stored by the versions repo. */
export type PipelineVersionStatus = 'pending' | 'processing' | 'ready' | 'failed';

/** The fields of a version row the pipeline needs; the db repo's `Version` satisfies it. */
export interface PipelineVersion {
  documentId: string;
  filename: string;
  mime: string;
  storagePath: string;
  status: PipelineVersionStatus;
}

/** A chunk with its embedding, as `saveChunks` stores it. */
export type EmbeddedChunk = ChunkDraft & { embedding: number[] };

/**
 * Everything `processVersion` needs. The repo functions have the signatures of the
 * `packages/db` repos of the same names, injected so `core` never imports `db`; each
 * runs inside `withUser(userId, …)`, so another user's version is never found.
 */
export interface ProcessVersionDeps {
  /** The user's version, or null if not found. */
  getVersion(userId: string, versionId: string): Promise<PipelineVersion | null>;
  /** @returns false if the version is not found for this user or the transition is refused. */
  setVersionStatus(
    userId: string,
    versionId: string,
    status: PipelineVersionStatus,
    details?: { error?: string | null; warnings?: string[] },
  ): Promise<boolean>;
  /** Replaces the version's pages; does nothing for a version not found for this user. */
  savePages(userId: string, versionId: string, pages: ParsedPage[]): Promise<void>;
  /** Replaces the version's chunks; does nothing for a version not found for this user. */
  saveChunks(userId: string, versionId: string, chunks: EmbeddedChunk[]): Promise<void>;
  /**
   * Activates the version only if the document has no active version or this one's
   * `versionNo` is higher than the active one's (highest version number wins).
   * @returns false, writing nothing, if the document or version is not found for this user,
   *   the version belongs to another document, it is not `ready`, it is superseded, or it is
   *   already the active version.
   */
  activateVersion(userId: string, documentId: string, versionId: string): Promise<boolean>;
  parser: DocumentParser;
  embedder: Embedder;
  files: FileStore;
  /** Defaults to {@link createChunker}, which `reembed` uses too, so both chunk alike. */
  chunker?: Chunker;
}

export type ProcessVersionJob = Extract<Job, { kind: 'process_version' }>;

/** The only message a non-permanent, non-model failure leaves the pipeline with. */
export const PROCESSING_FAILED = 'processing failed';
const MODEL_UNAVAILABLE = 'model unavailable';

/**
 * The `process_version` job: parses, chunks and embeds one version, then makes it the
 * document's active version. A version that is gone (or another user's) is left untouched.
 * A permanent file problem marks the version failed and returns. An unreachable model
 * throws {@link ModelsUnavailableError} so the queue retries; any other error is rethrown
 * as a generic `Error('processing failed')`, because database errors carry their query
 * parameters, i.e. the document's text, in their message. Its `reason` holds only the
 * original's class name and error code, for diagnosis.
 */
export async function processVersion(
  deps: ProcessVersionDeps,
  job: ProcessVersionJob,
): Promise<void> {
  try {
    await run(deps, job);
  } catch (error) {
    if (error instanceof ModelsUnavailableError) throw error;
    // No cause on purpose: the original's message may hold document text, and the queue logs it.
    throw Object.assign(new Error(PROCESSING_FAILED), { reason: diagnosticTag(error) });
  }
}

// Only the class name and an error code (SQLSTATE or errno), both fixed by code, never by
// the document: enough to tell a database fault from a disk fault in the logs.
function diagnosticTag(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name : typeof error;
  const code = errorCode(error) ?? errorCode(error instanceof Error ? error.cause : undefined);
  return code ? `${name} ${code}` : name;
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,16}$/.test(code) ? code : undefined;
}

/**
 * The queue's final-failure hook: after the last attempt, marks the version failed with
 * a fixed message ("model unavailable" for a model outage). The repo's guarded write makes
 * this a no-op on a version a timed-out run already made `ready`.
 */
export async function markVersionFailedAfterRetries(
  deps: Pick<ProcessVersionDeps, 'setVersionStatus'>,
  job: ProcessVersionJob,
  error: unknown,
): Promise<void> {
  const message = error instanceof ModelsUnavailableError ? MODEL_UNAVAILABLE : PROCESSING_FAILED;
  await deps.setVersionStatus(job.userId, job.versionId, 'failed', { error: message });
}

async function run(deps: ProcessVersionDeps, { userId, versionId }: ProcessVersionJob) {
  const version = await deps.getVersion(userId, versionId);
  // A failed version is not re-run (the user re-uploads). A ready one may come from a run
  // that died before activating it, and nothing else would ever activate it. A false from
  // activateVersion means this version did not become active (another or this one already
  // is active, or it is gone), so the run ends quietly either way.
  if (!version || version.status === 'failed') return;
  if (version.status === 'ready') {
    await deps.activateVersion(userId, version.documentId, versionId);
    return;
  }
  if (!(await deps.setVersionStatus(userId, versionId, 'processing'))) return;

  let parsed: ParsedDocument;
  try {
    parsed = await parse(deps, version);
  } catch (error) {
    if (!(error instanceof ParserError)) throw error;
    await deps.setVersionStatus(userId, versionId, 'failed', { error: permanentMessage(error) });
    return;
  }
  const { pages, warnings } = parsed;
  await deps.savePages(userId, versionId, pages);

  const drafts = (deps.chunker ?? createChunker()).chunk(pages);
  const embeddings = await deps.embedder.embed(drafts.map((draft) => draft.text));
  await deps.saveChunks(
    userId,
    versionId,
    drafts.map((draft, i) => ({ ...draft, embedding: embeddings[i]! })),
  );

  if (!(await deps.setVersionStatus(userId, versionId, 'ready', { warnings }))) return;
  await deps.activateVersion(userId, version.documentId, versionId);
}

async function parse(deps: ProcessVersionDeps, version: PipelineVersion): Promise<ParsedDocument> {
  let file: Buffer;
  try {
    file = await deps.files.get(version.storagePath);
  } catch (error) {
    // The file is stored before the row exists, so a missing file won't appear on a retry;
    // other I/O errors (EIO, EMFILE, …) may pass, so they go to the queue's retries.
    if (errorCode(error) === 'ENOENT') throw new UnreadableFileError();
    throw error;
  }
  return deps.parser.parse(file, version.mime, version.filename);
}

function permanentMessage(error: ParserError): string {
  if (error instanceof UnsupportedTypeError) return 'unsupported file type';
  if (error instanceof EmptyDocumentError) return 'document is empty';
  return 'could not read file';
}
