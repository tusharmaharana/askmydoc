import type { Version, VersionStatus } from './versions';
import { notImplemented } from './not-implemented';

// Track C implements these. Each runs inside withUser(userId, …), so another user's
// document is never found: callers answer 404, never 403.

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
export const listDocuments =
  notImplemented<(userId: string) => Promise<DocumentListItem[]>>('listDocuments');

/** One of the user's documents, or null if it doesn't exist or belongs to someone else. */
export const getDocument =
  notImplemented<(userId: string, documentId: string) => Promise<Document | null>>('getDocument');

/** Creates an active document with no versions yet. */
export const createDocument =
  notImplemented<(userId: string, title: string) => Promise<Document>>('createDocument');

/** Renames a document and bumps `updatedAt`; null if not found for this user. */
export const renameDocument =
  notImplemented<(userId: string, documentId: string, title: string) => Promise<Document | null>>(
    'renameDocument',
  );

/** Enables or disables a document (disabled ones are never searched); null if not found. */
export const setDocumentState =
  notImplemented<
    (userId: string, documentId: string, state: DocumentState) => Promise<Document | null>
  >('setDocumentState');

/**
 * Deletes a document with all its versions, pages and chunks (cascade).
 * @returns the storage paths of its versions, so the caller can delete the stored
 *   files too (delete means gone); null if not found for this user.
 */
export const deleteDocument =
  notImplemented<
    (userId: string, documentId: string) => Promise<{ storagePaths: string[] } | null>
  >('deleteDocument');
