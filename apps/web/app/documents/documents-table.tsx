'use client';

import type { DocumentSummary } from '@askmydoc/shared';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { deleteDocument, errorText, updateDocument } from '../api';
import { formatWhen } from '../format';
import { ActionMenu } from '../ui/action-menu';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Pill } from '../ui/pill';
import { useViewer } from '../viewer/viewer-context';
import { RenameField } from './rename-field';

const FILE_TYPE: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'text/plain': 'Text',
  'text/markdown': 'Markdown',
};

function fileText(document: DocumentSummary): string {
  const mime = document.activeVersion?.mime;
  const type = mime ? FILE_TYPE[mime] : undefined;
  const status = document.latestStatus;
  const progress =
    status === 'pending' || status === 'processing'
      ? 'processing…'
      : status === 'failed'
        ? 'failed'
        : undefined;
  return [type, progress].filter(Boolean).join(' · ');
}

export function DocumentsTable({
  documents,
  refresh,
}: {
  documents: DocumentSummary[];
  refresh(): Promise<void>;
}) {
  const [deleting, setDeleting] = useState<DocumentSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const lastRenamed = useRef<string | null>(null);
  const table = useRef<HTMLTableElement>(null);
  const viewer = useViewer();

  // The input replaces the row's link while renaming; focus goes back to that row's menu.
  useEffect(() => {
    if (renaming) {
      lastRenamed.current = renaming;
      return;
    }
    const id = lastRenamed.current;
    lastRenamed.current = null;
    if (id)
      table.current?.querySelector<HTMLElement>(`[data-row="${id}"] [aria-haspopup]`)?.focus();
  }, [renaming, documents]);

  async function setState(document: DocumentSummary, state: DocumentSummary['state']) {
    setError(null);
    try {
      await updateDocument(document.id, { state });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setError(null);
    try {
      await deleteDocument(deleting.id);
      if (viewer.target?.documentId === deleting.id) viewer.close();
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
    setDeleting(null);
  }

  return (
    <>
      {error && (
        <p role="alert" className="mt-2 text-small text-danger">
          {error}
        </p>
      )}
      <table ref={table} className="mt-4 w-full border-collapse bg-sheet text-left text-small">
        <thead className="text-muted">
          <tr className="border-b border-rule">
            <th className="px-3 py-2 font-medium">Name</th>
            <th className="px-3 py-2 font-medium">File</th>
            <th className="px-3 py-2 font-medium">Last updated</th>
            <th className="px-3 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {documents.map((document) => {
            const enabled = document.state === 'active';
            return (
              <tr
                key={document.id}
                data-row={document.id}
                className={`border-b border-rule ${enabled ? 'text-ink' : 'text-muted'}`}
              >
                <td className="px-3 py-2">
                  {renaming === document.id ? (
                    <RenameField
                      documentId={document.id}
                      title={document.title}
                      onSaved={refresh}
                      onDone={() => setRenaming(null)}
                    />
                  ) : (
                    <Link
                      href={`/documents/${document.id}`}
                      className="font-serif font-medium hover:underline"
                    >
                      {document.title}
                    </Link>
                  )}
                </td>
                <td className="px-3 py-2">{fileText(document)}</td>
                <td className="px-3 py-2">{formatWhen(document.updatedAt)}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <Pill tone={enabled ? 'ink' : 'muted'}>{enabled ? 'Enabled' : 'Disabled'}</Pill>
                    <ActionMenu
                      label={`Actions for ${document.title}`}
                      items={[
                        { label: 'Rename', onSelect: () => setRenaming(document.id) },
                        {
                          label: enabled ? 'Disable' : 'Enable',
                          onSelect: () => void setState(document, enabled ? 'disabled' : 'active'),
                        },
                        { label: 'Delete', danger: true, onSelect: () => setDeleting(document) },
                      ]}
                    />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ConfirmDialog
        open={deleting !== null}
        title="Delete document"
        body={
          <>
            Delete <em>{deleting?.title}</em> and all its files? This can&apos;t be undone.
          </>
        }
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}
