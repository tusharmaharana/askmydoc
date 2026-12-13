import type { ParsedPage } from '@askmydoc/core';
import { notImplemented } from './not-implemented';

// Track C implements these. Each runs inside withUser(userId, …), so another user's
// version is never found: callers answer 404, never 403.

/** Processing status of a version; only a `ready` version can be active. */
export type VersionStatus = 'pending' | 'processing' | 'ready' | 'failed';

/** A version row: one upload of a document. */
export interface Version {
  id: string;
  documentId: string;
  userId: string;
  /** 1, 2, … per document. */
  versionNo: number;
  filename: string;
  /** Canonical mime type; with `storagePath`, what the pipeline needs to read the file. */
  mime: string;
  sizeBytes: number;
  /** The opaque path `FileStore.put` returned. */
  storagePath: string;
  status: VersionStatus;
  /** Why processing failed; null unless `status` is `failed`. */
  error: string | null;
  /** Non-fatal processing notes, e.g. `tables_degraded`. */
  warnings: string[];
  createdAt: Date;
}

/**
 * A new upload. `id` is chosen by the caller because the file is stored under it
 * (`FileStore.put(userId, versionId, …)`) before the row exists.
 */
export interface NewVersion {
  id: string;
  documentId: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  storagePath: string;
}

/** Outcome of {@link deleteVersion}. */
export type DeleteVersionResult =
  { outcome: 'deleted'; storagePath: string } | { outcome: 'not_found' } | { outcome: 'active' };

/** Adds a `pending` version with the document's next `versionNo`; null if the document is not found. */
export const createVersion =
  notImplemented<(userId: string, input: NewVersion) => Promise<Version | null>>('createVersion');

/** One of the user's versions (including `storagePath` and `mime`), or null if not found. */
export const getVersion =
  notImplemented<(userId: string, versionId: string) => Promise<Version | null>>('getVersion');

/** A document's versions for `GET /documents/:id`: the active one first, then newest first. */
export const listVersions =
  notImplemented<
    (userId: string, documentId: string) => Promise<(Version & { isActive: boolean })[]>
  >('listVersions');

/** A version's stored extracted pages (`version_pages`) in page order, for re-chunking or re-embedding. */
export const getVersionPages =
  notImplemented<(userId: string, versionId: string) => Promise<ParsedPage[]>>('getVersionPages');

/**
 * Sets a version's status, with its error (for `failed`) or warnings.
 * @returns false if the version is not found for this user.
 */
export const setVersionStatus =
  notImplemented<
    (
      userId: string,
      versionId: string,
      status: VersionStatus,
      details?: { error?: string | null; warnings?: string[] },
    ) => Promise<boolean>
  >('setVersionStatus');

/**
 * Makes a `ready` version of the document its active version.
 * @returns false if the document or version is not found for this user, the version
 *   belongs to another document, or it is not `ready`.
 */
export const activateVersion =
  notImplemented<(userId: string, documentId: string, versionId: string) => Promise<boolean>>(
    'activateVersion',
  );

/**
 * Deletes an inactive version with its pages and chunks. The active version is refused
 * (also enforced by a database trigger). On success returns the storage path so the
 * caller deletes the file too.
 */
export const deleteVersion =
  notImplemented<(userId: string, versionId: string) => Promise<DeleteVersionResult>>(
    'deleteVersion',
  );
