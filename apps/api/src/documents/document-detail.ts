import {
  getDocument,
  listVersions,
  type Document,
  type DocumentListItem,
  type Version,
} from '@askmydoc/db';
import { DocumentDetail, DocumentSummary, type VersionSummary } from '@askmydoc/shared';

export type VersionWithActive = Version & { isActive: boolean };

export function toVersionSummary({ isActive, ...version }: VersionWithActive): VersionSummary {
  return {
    id: version.id,
    versionNo: version.versionNo,
    filename: version.filename,
    mime: version.mime,
    sizeBytes: version.sizeBytes,
    status: version.status,
    error: version.error,
    warnings: version.warnings,
    isActive,
    createdAt: version.createdAt.toISOString(),
  };
}

function toDocumentFields(document: Document) {
  return {
    id: document.id,
    title: document.title,
    state: document.state,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

export function toDocumentSummary(item: DocumentListItem): DocumentSummary {
  return DocumentSummary.parse({
    ...toDocumentFields(item),
    activeVersion:
      item.activeVersion && toVersionSummary({ ...item.activeVersion, isActive: true }),
    latestStatus: item.latestStatus,
  });
}

/** `versions` in the order the response lists them: active first, then newest first. */
export function toDocumentDetail(
  document: Document,
  versions: VersionWithActive[],
): DocumentDetail {
  const active = versions.find((version) => version.isActive);
  const newest = versions.reduce<VersionWithActive | undefined>(
    (latest, version) => (!latest || version.versionNo > latest.versionNo ? version : latest),
    undefined,
  );
  return DocumentDetail.parse({
    ...toDocumentFields(document),
    activeVersion: active ? toVersionSummary(active) : null,
    latestStatus: newest?.status ?? null,
    versions: versions.map(toVersionSummary),
  });
}

/** The caller's document with all its versions, or null if it isn't theirs or doesn't exist. */
export async function loadDocumentDetail(
  userId: string,
  documentId: string,
): Promise<DocumentDetail | null> {
  const document = await getDocument(userId, documentId);
  if (!document) return null;
  return toDocumentDetail(document, await listVersions(userId, documentId));
}
