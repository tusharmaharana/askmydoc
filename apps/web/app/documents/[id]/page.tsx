'use client';

import { use } from 'react';
import { addVersion } from '../../api';
import { useDocument } from '../../use-document';
import { PageLayout, PAGE_BODY } from '../../ui/page-layout';
import { UPLOAD_HINT } from '../../upload-rules';
import { useViewer } from '../../viewer/viewer-context';
import { UploadButton } from '../upload-button';
import { FilesTable } from './files-table';

const BACK = { href: '/documents', label: 'Back to documents' };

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
      <PageLayout title="This document doesn't exist" back={BACK}>
        <div className={`${PAGE_BODY} text-small text-muted`}>It may have been deleted.</div>
      </PageLayout>
    );
  }

  return (
    <PageLayout
      title={document?.title ?? ''}
      subtitle={document ? 'Answers come from the active file' : undefined}
      back={BACK}
      actions={document && <UploadButton label="Upload" onUpload={upload} />}
      aside={document && UPLOAD_HINT}
    >
      <div className={PAGE_BODY}>
        {failed && (
          <p role="alert" className="mb-4 text-small text-danger">
            Could not load this document.
          </p>
        )}
        {document && (
          <>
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
