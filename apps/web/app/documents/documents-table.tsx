'use client';

import type { DocumentSummary } from '@askmydoc/shared';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { deleteDocument, errorText, updateDocument } from '../api';
import { formatWhen } from '../format';
import { ActionMenu } from '../ui/action-menu';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { CLICKABLE_ROW, openRow } from '../ui/clickable-row';
import { Pill } from '../ui/pill';
import { useToast } from '../ui/toast';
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
  const toast = useToast();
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
    try {
      await updateDocument(document.id, { state });
      await refresh();
      toast.success(`${state === 'active' ? 'Enabled' : 'Disabled'} ${document.title}.`);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await deleteDocument(deleting.id);
      if (viewer.target?.documentId === deleting.id) viewer.close();
      await refresh();
      toast.success(`Deleted ${deleting.title}.`);
    } catch (err) {
      toast.error(errorText(err));
    }
    setDeleting(null);
  }

  return (
    <>
      <table
        ref={table}
        className="mt-4 w-full border-collapse bg-sheet text-left font-serif text-body"
      >
        <thead className="text-muted">
          <tr className="border-b border-rule">
            <th className="px-3 py-2 font-medium">Name</th>
            <th className="px-3 py-2 font-medium">File</th>
            <th className="px-3 py-2 font-medium">Last updated</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="w-12 px-3 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {documents.map((document) => {
            const enabled = document.state === 'active';
            return (
              <tr
                key={document.id}
                data-row={document.id}
                onClick={openRow}
                className={`border-b border-rule ${CLICKABLE_ROW} ${enabled ? 'text-ink' : 'text-muted'}`}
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
                    <Link href={`/documents/${document.id}`} data-row-open className="font-medium">
                      {document.title}
                    </Link>
                  )}
                </td>
                <td className="px-3 py-2">{fileText(document)}</td>
                <td className="px-3 py-2">{formatWhen(document.updatedAt)}</td>
                <td className="px-3 py-2">
                  <Pill tone={enabled ? 'ink' : 'muted'}>{enabled ? 'Enabled' : 'Disabled'}</Pill>
                </td>
                <td className="px-3 py-2 text-right">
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
