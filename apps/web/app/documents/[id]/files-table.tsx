'use client';

import type { VersionSummary } from '@askmydoc/shared';
import { useRef, useState } from 'react';
import { activateVersion, deleteVersion, errorText } from '../../api';
import { formatSize, formatWhen } from '../../format';
import { ActionMenu, type MenuItem } from '../../ui/action-menu';
import { ConfirmDialog } from '../../ui/confirm-dialog';
import { CLICKABLE_ROW, openRow } from '../../ui/clickable-row';
import { Pill } from '../../ui/pill';
import { useToast } from '../../ui/toast';
import { useViewer } from '../../viewer/viewer-context';

// The pipeline stores a short English reason, not a code from the contract; anything unknown
// falls back to the generic line so internal error text never reaches the page.
const FAILURE_TEXT: Record<string, string> = {
  'document is empty': 'No text was found in this file.',
  'unsupported file type': "This file type isn't supported.",
  'could not read file': 'This file could not be read. It may be damaged.',
  'model unavailable': 'The language model was not reachable. Upload the file again.',
  'could not queue processing': 'The upload could not be queued for processing. Upload it again.',
};

function failureText(error: string | null): string {
  return (error && FAILURE_TEXT[error]) || 'This file could not be processed.';
}

function StatusPill({ version }: { version: VersionSummary }) {
  if (version.status === 'failed') return <Pill tone="refuse">Failed</Pill>;
  if (version.status !== 'ready') return <Pill tone="muted">Processing…</Pill>;
  return version.isActive ? <Pill tone="ink">Active</Pill> : <Pill tone="muted">Inactive</Pill>;
}

export function FilesTable({
  documentId,
  versions,
  refresh,
  onOpenFile,
}: {
  documentId: string;
  versions: VersionSummary[];
  refresh(): Promise<void>;
  onOpenFile(versionId: string): void;
}) {
  const [deleting, setDeleting] = useState<VersionSummary | null>(null);
  const toast = useToast();
  const viewer = useViewer();
  // A second select can arrive before the menu closes and re-renders.
  const activating = useRef(false);

  async function markActive(version: VersionSummary) {
    if (activating.current) return;
    activating.current = true;
    try {
      await activateVersion(documentId, version.id);
      await refresh();
      toast.success(`${version.filename} is now the active file.`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      activating.current = false;
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await deleteVersion(documentId, deleting.id);
      if (viewer.target?.versionId === deleting.id) viewer.close();
      await refresh();
      toast.success(`Deleted ${deleting.filename}.`);
    } catch (err) {
      toast.error(errorText(err));
    }
    setDeleting(null);
  }

  function menuItems(version: VersionSummary): MenuItem[] {
    const remove: MenuItem = {
      label: 'Delete',
      danger: true,
      onSelect: () => setDeleting(version),
    };
    if (version.status === 'failed') return [remove];
    if (version.status !== 'ready') return [];
    if (version.isActive) {
      return [{ ...remove, disabled: true, hint: "The active file can't be deleted" }];
    }
    return [{ label: 'Mark active', onSelect: () => void markActive(version) }, remove];
  }

  return (
    <>
      <table className="mt-4 w-full border-collapse bg-sheet text-left font-serif text-body">
        <thead className="text-muted">
          <tr className="border-b border-rule">
            <th className="px-3 py-2 font-medium">File</th>
            <th className="px-3 py-2 font-medium">Size</th>
            <th className="px-3 py-2 font-medium">Uploaded</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="w-12 px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => (
            <tr
              key={version.id}
              onClick={openRow}
              className={`border-b border-rule align-middle ${CLICKABLE_ROW}`}
            >
              <td className="px-3 py-2">
                <button
                  type="button"
                  onClick={() => onOpenFile(version.id)}
                  data-row-open
                  className="text-left font-medium"
                >
                  {version.filename}
                </button>
              </td>
              <td className="px-3 py-2">{formatSize(version.sizeBytes)}</td>
              <td className="px-3 py-2">{formatWhen(version.createdAt)}</td>
              <td className="px-3 py-2">
                <StatusPill version={version} />
                {version.status === 'failed' && (
                  <p className="mt-1 text-small text-muted">{failureText(version.error)}</p>
                )}
              </td>
              <td className="px-3 py-2 text-right">
                <ActionMenu label={`Actions for ${version.filename}`} items={menuItems(version)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ConfirmDialog
        open={deleting !== null}
        title="Delete file"
        body={
          <>
            Delete <em>{deleting?.filename}</em>? This can&apos;t be undone.
          </>
        }
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
