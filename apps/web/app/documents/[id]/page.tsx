'use client';

import Link from 'next/link';
import { use } from 'react';
import { addVersion } from '../../api';
import { useDocument } from '../../use-document';
import { PageLayout } from '../../ui/page-layout';
import { useViewer } from '../../viewer/viewer-context';
import { UploadButton } from '../upload-button';
import { FilesTable } from './files-table';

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
      <PageLayout header={<Heading>This document doesn&apos;t exist</Heading>}>
        <div className="px-8 py-6 text-sm text-muted">It may have been deleted.</div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      header={
        <div className="flex items-center justify-between gap-4">
          <Heading>{document?.title ?? ''}</Heading>
          {document && <UploadButton label="Upload new version" onUpload={upload} />}
        </div>
      }
    >
      <div className="px-8 py-6">
        {failed && (
          <p role="alert" className="mb-4 text-sm text-danger">
            Could not load this document.
          </p>
        )}
        {document && (
          <>
            <p className="text-sm text-muted">Answers come from the active file</p>
            <FilesTable
              documentId={id}
              versions={document.versions}
              refresh={refresh}
              onOpenFile={(versionId) => open({ documentId: id, versionId })}
            />
          </>
        )}
      </div>
    </PageLayout>
  );
}

function Heading({ children }: { children: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Link
        href="/documents"
        aria-label="Back to documents"
        title="Back to documents"
        className="rounded-md px-2 py-1 text-xl text-muted hover:bg-sheet hover:text-ink"
      >
        <span aria-hidden="true">←</span>
      </Link>
      <h1 className="truncate font-serif text-2xl font-semibold">{children}</h1>
    </div>
  );
}
