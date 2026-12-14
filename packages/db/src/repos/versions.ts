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

/** Outcome of {@link makeVersionActive}. */
export type MakeVersionActiveResult = 'activated' | 'not_found' | 'wrong_document' | 'not_ready';

/** Outcome of {@link deleteVersion}. */
export type DeleteVersionResult =
  | { outcome: 'deleted'; storagePath: string }
  | { outcome: 'not_found' | 'wrong_document' | 'active' | 'processing' };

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
 *   the version belongs to another document, it is not `ready`, it is superseded, or it is
 *   already the active version.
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
 * The user's manual activation (rollback): makes any `ready` version of the document its
 * active version, with no version-number check, and bumps `updatedAt`. Works on a disabled
 * document, which stays disabled. Locks the document row like {@link activateVersion}, so the
 * two can't race. Opens `withUser(userId, …)` itself.
 * @returns `activated`, also for the already-active version (idempotent, writes nothing);
 *   `not_found` if the document or version is not found for this user; `wrong_document` if
 *   the version belongs to another document; `not_ready` if it is not `ready`. Only
 *   `activated` writes.
 */
export async function makeVersionActive(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<MakeVersionActiveResult> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .select({ activeVersionId: documents.activeVersionId })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .for('update');
    if (!document) return 'not_found';
    const [version] = await tx
      .select({ documentId: documentVersions.documentId, status: documentVersions.status })
      .from(documentVersions)
      .where(and(eq(documentVersions.id, versionId), eq(documentVersions.userId, userId)));
    if (!version) return 'not_found';
    if (version.documentId !== documentId) return 'wrong_document';
    if (version.status !== 'ready') return 'not_ready';
    if (document.activeVersionId === versionId) return 'activated';
    await tx
      .update(documents)
      .set({ activeVersionId: versionId, updatedAt: new Date() })
      .where(eq(documents.id, documentId));
    return 'activated';
  });
}

/**
 * Deletes an inactive version of a document; its pages and chunks go with it by cascade.
 * Locks the document row like {@link activateVersion}, so the two can't race. Opens
 * `withUser(userId, …)` itself.
 * @returns `deleted` with the storage path, for the caller to delete the file after commit;
 *   `not_found` if the document or version is not found for this user; `wrong_document` if
 *   the version belongs to another document; `active` for the active version (a database
 *   trigger also refuses it); `processing` for a `pending` or `processing` version (also
 *   between job retries), so a delete never races a running job. Only `deleted` writes.
 */
export async function deleteVersion(
  userId: string,
  documentId: string,
  versionId: string,
): Promise<DeleteVersionResult> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .select({ activeVersionId: documents.activeVersionId })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .for('update');
    if (!document) return { outcome: 'not_found' };
    const [version] = await tx
      .select({ documentId: documentVersions.documentId, status: documentVersions.status })
      .from(documentVersions)
      .where(and(eq(documentVersions.id, versionId), eq(documentVersions.userId, userId)));
    if (!version) return { outcome: 'not_found' };
    if (version.documentId !== documentId) return { outcome: 'wrong_document' };
    if (document.activeVersionId === versionId) return { outcome: 'active' };
    if (version.status === 'pending' || version.status === 'processing') {
      return { outcome: 'processing' };
    }
    // ready and failed are final, so the status read above can't go stale before this delete.
    const [deleted] = await tx
      .delete(documentVersions)
      .where(eq(documentVersions.id, versionId))
      .returning({ storagePath: documentVersions.storagePath });
    return { outcome: 'deleted', storagePath: deleted!.storagePath };
  });
}
