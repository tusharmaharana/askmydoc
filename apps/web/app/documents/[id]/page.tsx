'use client';

import Link from 'next/link';
import { use } from 'react';
import { addVersion } from '../../api';
import { useDocument } from '../../use-document';
import { PageLayout } from '../../ui/page-layout';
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
      <PageLayout
        header={
          <>
            <h1 className="font-serif text-2xl font-semibold">This document doesn&apos;t exist</h1>
          </>
        }
      >
        <div className="px-8 py-6">
          <Link href="/documents" className="text-sm underline">
            Back to documents
          </Link>
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      header={
        <>
          <Breadcrumb current={document?.title} />
          {document && (
            <div className="flex max-w-4xl items-start justify-between gap-4">
              <TitleEditor documentId={id} title={document.title} onSaved={refresh} />
              <UploadButton label="Upload new version" onUpload={upload} />
            </div>
          )}
        </>
      }
    >
      <div className="max-w-4xl px-8 py-6">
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

function Breadcrumb({ current }: { current?: string }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-2 text-sm text-muted">
      <ol className="flex min-w-0 items-center gap-2">
        <li>
          <Link href="/documents" className="hover:text-ink hover:underline">
            Documents
          </Link>
        </li>
        {current && (
          <>
            <li aria-hidden="true">›</li>
            <li aria-current="page" className="truncate text-ink">
              {current}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}
