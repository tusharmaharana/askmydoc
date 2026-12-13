import { z } from 'zod';

/** Largest accepted upload, in bytes (20 MB). */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TXT = 'text/plain';
const MD = 'text/markdown';

/** Mime types accepted on upload. `text/x-markdown` is an alias some browsers send for `.md`. */
export const SUPPORTED_MIME = [PDF, DOCX, TXT, MD, 'text/x-markdown'] as const;
export type SupportedMime = (typeof SUPPORTED_MIME)[number];

/** Canonical mime types stored on a version; aliases are normalised to these. */
export type CanonicalMime = typeof PDF | typeof DOCX | typeof TXT | typeof MD;

const CANONICAL_BY_MIME: Record<string, CanonicalMime> = {
  [PDF]: PDF,
  [DOCX]: DOCX,
  [TXT]: TXT,
  [MD]: MD,
  'text/x-markdown': MD,
};

const CANONICAL_BY_EXTENSION: Record<string, CanonicalMime> = {
  pdf: PDF,
  docx: DOCX,
  txt: TXT,
  md: MD,
};

/**
 * Decides the canonical mime of an upload. A supported mime wins; an empty or unknown
 * one (browsers often send `''` or `application/octet-stream` for Markdown) is decided
 * by the filename's extension. Returns null when the file is unsupported.
 */
export function resolveMime(mime: string, filename: string): CanonicalMime | null {
  const essence = (mime.split(';')[0] ?? '').trim().toLowerCase();
  const byMime = CANONICAL_BY_MIME[essence];
  if (byMime) return byMime;
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return null;
  return CANONICAL_BY_EXTENSION[filename.slice(dot + 1).toLowerCase()] ?? null;
}

/** Whether a document is searched. Disabled documents are never searched. */
export const DocumentState = z.enum(['active', 'disabled']);
export type DocumentState = z.infer<typeof DocumentState>;

/** Processing status of a version; only a `ready` version can be active. */
export const VersionStatus = z.enum(['pending', 'processing', 'ready', 'failed']);
export type VersionStatus = z.infer<typeof VersionStatus>;

/** One uploaded version of a document. Timestamps are ISO 8601 strings. */
export const VersionSummary = z.object({
  id: z.uuid(),
  versionNo: z.int().positive(),
  filename: z.string(),
  mime: z.string(),
  sizeBytes: z.int().nonnegative(),
  status: VersionStatus,
  /** Why processing failed; null unless `status` is `failed`. */
  error: z.string().nullable(),
  /** Non-fatal processing notes, e.g. `tables_degraded`. */
  warnings: z.array(z.string()),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type VersionSummary = z.infer<typeof VersionSummary>;

/** An item of `GET /api/documents`. */
export const DocumentSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  state: DocumentState,
  /** Null until a first version reaches `ready`. */
  activeVersion: VersionSummary.nullable(),
  /**
   * Status of the newest version, so a list can show "processing" or "failed" for an
   * upload that is not (yet) active. Null only for a document with no versions.
   */
  latestStatus: VersionStatus.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DocumentSummary = z.infer<typeof DocumentSummary>;

/** `GET /api/documents/:id`, and the response of create, upload and update calls. */
export const DocumentDetail = DocumentSummary.extend({
  /** Every version, the active one first, then newest first. */
  versions: z.array(VersionSummary),
});
export type DocumentDetail = z.infer<typeof DocumentDetail>;

const Title = z.string().trim().min(1).max(200);

/**
 * Non-file multipart fields of `POST /api/documents`; the title defaults to the filename.
 * A blank title counts as absent, because HTML and multipart forms send `''` for an empty field.
 */
export const CreateDocumentFields = z.object({
  title: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    Title.optional(),
  ),
});
export type CreateDocumentFields = z.infer<typeof CreateDocumentFields>;

/** `PATCH /api/documents/:id` body to rename. */
export const RenameDocumentBody = z.object({ title: Title });
export type RenameDocumentBody = z.infer<typeof RenameDocumentBody>;

/** `PATCH /api/documents/:id` body to enable or disable. */
export const SetDocumentStateBody = z.object({ state: DocumentState });
export type SetDocumentStateBody = z.infer<typeof SetDocumentStateBody>;
