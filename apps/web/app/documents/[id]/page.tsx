'use client';

import Link from 'next/link';
import { use } from 'react';
import { addVersion } from '../../api';
import { useDocument } from '../../use-document';
import { useViewer } from '../../viewer/viewer-context';
import { UploadButton } from '../upload-button';
import { FilesTable } from './files-table';
import { TitleEditor } from './title-editor';

export default function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { document, missing, failed, refresh } = useDocument(id);
  const { open } = useViewer();

  async function upload(file: File) {
    await addVersion(id, file);
    await refresh();
  }

  if (missing) {
    return (
      <section className="max-w-4xl">
        <h1 className="font-serif text-2xl font-semibold">This document doesn&apos;t exist</h1>
        <Link href="/documents" className="mt-4 inline-block text-sm underline">
          Back to documents
        </Link>
      </section>
    );
  }

  return (
    <section className="max-w-4xl">
      {failed && (
        <p role="alert" className="mb-4 text-sm text-danger">
          Could not load this document.
        </p>
      )}
      {document && (
        <>
          <div className="flex items-start justify-between gap-4">
            <TitleEditor documentId={id} title={document.title} onSaved={refresh} />
            <UploadButton label="Upload new version" onUpload={upload} />
          </div>
          <p className="mt-4 text-sm text-muted">Answers come from the active file</p>
          <FilesTable
            documentId={id}
            versions={document.versions}
            refresh={refresh}
            onOpenFile={(versionId) => open({ documentId: id, versionId })}
          />
        </>
      )}
    </section>
  );
}
