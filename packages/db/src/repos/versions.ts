import type { ParsedPage } from '@askmydoc/core';
import { and, desc, eq, inArray, max, sql } from 'drizzle-orm';
import { documents, documentVersions } from '../schema';
import { withUser } from '../with-user';
import { notImplemented } from './not-implemented';

// Each runs inside withUser(userId, …), so another user's version is never found:
// callers answer 404, never 403. Track C implements the remaining stubs.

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
export async function createVersion(userId: string, input: NewVersion): Promise<Version | null> {
  return withUser(userId, async (tx) => {
    // Locking the document serializes concurrent uploads, so they don't race for one versionNo.
    const [document] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, input.documentId), eq(documents.userId, userId)))
      .for('update');
    if (!document) return null;
    const [latest] = await tx
      .select({ versionNo: max(documentVersions.versionNo) })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, document.id));
    const [version] = await tx
      .insert(documentVersions)
      .values({ ...input, userId, versionNo: (latest?.versionNo ?? 0) + 1 })
      .returning();
    return version!;
  });
}

/** One of the user's versions (including `storagePath` and `mime`), or null if not found. */
export async function getVersion(userId: string, versionId: string): Promise<Version | null> {
  return withUser(userId, async (tx) => {
    const [version] = await tx
      .select()
      .from(documentVersions)
      .where(and(eq(documentVersions.id, versionId), eq(documentVersions.userId, userId)));
    return version ?? null;
  });
}

/**
 * A document's versions for `GET /documents/:id`: the active one first, then newest first.
 * Opens `withUser(userId, …)` itself; [] if the document is not found for this user.
 */
export async function listVersions(
  userId: string,
  documentId: string,
): Promise<(Version & { isActive: boolean })[]> {
  return withUser(userId, async (tx) => {
    const isActive = sql<boolean>`${documents.activeVersionId} is not distinct from ${documentVersions.id}`;
    const rows = await tx
      .select({ version: documentVersions, isActive })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.userId, userId)))
      .orderBy(desc(isActive), desc(documentVersions.versionNo));
    return rows.map((row) => ({ ...row.version, isActive: row.isActive }));
  });
}

/** A version's stored extracted pages (`version_pages`) in page order, for re-chunking or re-embedding. */
export const getVersionPages =
  notImplemented<(userId: string, versionId: string) => Promise<ParsedPage[]>>('getVersionPages');

// A stale writer (a timed-out run, the final-failure hook, the upload route) must never
// move a version backwards: in particular `failed` never lands on `ready`, nor `ready` on `failed`.
const ALLOWED_FROM: Record<VersionStatus, VersionStatus[]> = {
  pending: [],
  processing: ['pending', 'processing'],
  ready: ['processing'],
  failed: ['pending', 'processing'],
};

/**
 * Sets a version's status, with its error (for `failed`) or warnings, but only on an
 * allowed transition: pending→processing, processing→processing, processing→ready,
 * pending|processing→failed. `details.expectedStatus` restricts the from-status further.
 * The error is cleared for any status but `failed`; warnings are kept unless new ones are
 * given. Opens `withUser(userId, …)` itself.
 * @returns false, writing nothing, if the version is not found for this user or the
 *   transition is refused.
 */
export async function setVersionStatus(
  userId: string,
  versionId: string,
  status: VersionStatus,
  details: { error?: string | null; warnings?: string[]; expectedStatus?: VersionStatus } = {},
): Promise<boolean> {
  const from = ALLOWED_FROM[status].filter(
    (allowed) => !details.expectedStatus || allowed === details.expectedStatus,
  );
  if (from.length === 0) return false;
  return withUser(userId, async (tx) => {
    const updated = await tx
      .update(documentVersions)
      .set({
        status,
        error: status === 'failed' ? (details.error ?? null) : null,
        ...(details.warnings && { warnings: details.warnings }),
      })
      .where(
        and(
          eq(documentVersions.id, versionId),
          eq(documentVersions.userId, userId),
          inArray(documentVersions.status, from),
        ),
      )
      .returning({ id: documentVersions.id });
    return updated.length > 0;
  });
}

/**
 * The pipeline's automatic activation: makes a `ready` version the document's active
 * version and bumps `updatedAt`, but only if the document has no active version or this
 * version's `versionNo` is higher than the active one's, so an older upload finishing late
 * never takes over from a newer one. Opens `withUser(userId, …)` itself.
 * @returns false, writing nothing, if the document or version is not found for this user,
 *   the version belongs to another document, it is not `ready`, or it is superseded.
 */
export async function activateVersion(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<boolean> {
  return withUser(userId, async (tx) => {
    // The row lock serializes concurrent activations, so each one sees the other's result.
    const [document] = await tx
      .select({ activeVersionId: documents.activeVersionId })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .for('update');
    if (!document) return false;
    const [candidate] = await tx
      .select({ versionNo: documentVersions.versionNo })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.id, versionId),
          eq(documentVersions.documentId, documentId),
          eq(documentVersions.userId, userId),
          eq(documentVersions.status, 'ready'),
        ),
      );
    if (!candidate) return false;
    if (document.activeVersionId) {
      const [active] = await tx
        .select({ versionNo: documentVersions.versionNo })
        .from(documentVersions)
        .where(eq(documentVersions.id, document.activeVersionId));
      if (active && active.versionNo >= candidate.versionNo) return false;
    }
    await tx
      .update(documents)
      .set({ activeVersionId: versionId, updatedAt: new Date() })
      .where(eq(documents.id, documentId));
    return true;
  });
}

/**
 * Deletes an inactive version with its pages and chunks. The active version is refused
 * (also enforced by a database trigger). A version still `pending` or `processing`
 * (including between job retries) is refused too, so a delete never races a running job:
 * the route answers 409 `processing`. Track C adds that outcome to
 * {@link DeleteVersionResult} and also removes the version's queue job. On success returns
 * the storage path so the caller deletes the file too.
 */
export const deleteVersion =
  notImplemented<(userId: string, versionId: string) => Promise<DeleteVersionResult>>(
    'deleteVersion',
  );
