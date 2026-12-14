import { and, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { documents, documentVersions } from '../schema';
import { withUser } from '../with-user';
import type { NewVersion, Version, VersionStatus } from './versions';

// Each runs inside withUser(userId, …), so another user's document is never found:
// callers answer 404, never 403.

/** Whether a document is searched; disabled documents never are. */
export type DocumentState = 'active' | 'disabled';

/** A document row: one logical file with versions. */
export interface Document {
  id: string;
  userId: string;
  title: string;
  state: DocumentState;
  /** Null until a first version is activated. */
  activeVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A document with what the list view shows about its versions. */
export interface DocumentListItem extends Document {
  activeVersion: Version | null;
  /** Status of the newest version; null only when the document has no versions. */
  latestStatus: VersionStatus | null;
}

/** The user's documents, newest first. */
export async function listDocuments(userId: string): Promise<DocumentListItem[]> {
  const activeVersion = alias(documentVersions, 'active_version');
  return withUser(userId, async (tx) => {
    const rows = await tx
      .select({
        document: documents,
        activeVersion,
        latestStatus: sql<VersionStatus | null>`(
          select ${documentVersions.status} from ${documentVersions}
          where ${documentVersions.documentId} = ${documents.id}
          order by ${documentVersions.versionNo} desc limit 1)`,
      })
      .from(documents)
      .leftJoin(activeVersion, eq(activeVersion.id, documents.activeVersionId))
      .where(eq(documents.userId, userId))
      .orderBy(desc(documents.createdAt), desc(documents.id));
    return rows.map((row) => ({
      ...row.document,
      activeVersion: row.activeVersion,
      latestStatus: row.latestStatus,
    }));
  });
}

/**
 * One of the user's documents, or null if it doesn't exist or belongs to someone else.
 * Opens `withUser(userId, …)` itself.
 */
export async function getDocument(userId: string, documentId: string): Promise<Document | null> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
    return document ?? null;
  });
}

/** Creates an active document with no versions yet. */
export async function createDocument(userId: string, title: string): Promise<Document> {
  return withUser(userId, async (tx) => {
    const [document] = await tx.insert(documents).values({ userId, title }).returning();
    return document!;
  });
}

/**
 * Creates an active document and its `pending` version 1 in one transaction, so an upload
 * never leaves a document without its version. The version keeps the caller's `id`, under
 * which the file was already stored; `documentId` comes from the new document.
 */
export async function createDocumentWithVersion(
  userId: string,
  input: { title: string; version: Omit<NewVersion, 'documentId'> },
): Promise<{ document: Document; version: Version }> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .insert(documents)
      .values({ userId, title: input.title })
      .returning();
    const { id, filename, mime, sizeBytes, storagePath } = input.version;
    const [version] = await tx
      .insert(documentVersions)
      .values({
        id,
        documentId: document!.id,
        userId,
        versionNo: 1,
        filename,
        mime,
        sizeBytes,
        storagePath,
      })
      .returning();
    return { document: document!, version: version! };
  });
}

/**
 * Applies a new title and/or state (disabled documents are never searched) in one update,
 * so a PATCH with both fields never lands half-applied, and bumps `updatedAt`.
 * Opens `withUser(userId, …)` itself.
 * @returns the updated document; null if not found for this user.
 */
export async function updateDocument(
  userId: string,
  documentId: string,
  patch: { title?: string; state?: DocumentState },
): Promise<Document | null> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .update(documents)
      .set({
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.state !== undefined && { state: patch.state }),
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .returning();
    return document ?? null;
  });
}

/** Outcome of {@link deleteDocument}. */
export type DeleteDocumentResult =
  | { outcome: 'deleted'; storagePaths: string[]; versionIds: string[] }
  | { outcome: 'not_found' | 'processing' };

/**
 * Deletes a document with all its versions, pages and chunks (cascade; the active-version
 * trigger allows it because the document goes too). Locks the document row like
 * `createVersion` and `deleteVersion`, so no upload or version delete races it. Opens
 * `withUser(userId, …)` itself.
 * @returns `deleted` with its versions' storage paths and ids (in the same order), for the
 *   caller to delete the files and queue jobs after commit (delete means gone);
 *   `not_found` if not found for this user; `processing` while any version is `pending` or
 *   `processing` (also between job retries), so a delete never races a running job.
 *   Only `deleted` writes.
 */
export async function deleteDocument(
  userId: string,
  documentId: string,
): Promise<DeleteDocumentResult> {
  return withUser(userId, async (tx) => {
    const [document] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
      .for('update');
    if (!document) return { outcome: 'not_found' };
    const versions = await tx
      .select({
        id: documentVersions.id,
        storagePath: documentVersions.storagePath,
        status: documentVersions.status,
      })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId));
    if (versions.some((v) => v.status === 'pending' || v.status === 'processing')) {
      return { outcome: 'processing' };
    }
    await tx.delete(documents).where(eq(documents.id, documentId));
    return {
      outcome: 'deleted',
      storagePaths: versions.map((v) => v.storagePath),
      versionIds: versions.map((v) => v.id),
    };
  });
}
