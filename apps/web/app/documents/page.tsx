'use client';

import { createDocument } from '../api';
import { useDocuments } from '../use-documents';
import { PageLayout } from '../ui/page-layout';
import { UPLOAD_HINT } from '../upload-rules';
import { DocumentsTable } from './documents-table';
import { UploadButton } from './upload-button';

export default function DocumentsPage() {
  const { documents, failed, refresh } = useDocuments();
  const empty = documents?.length === 0;

  async function upload(file: File) {
    await createDocument(file);
    await refresh();
  }

  return (
    <PageLayout
      title="Documents"
      subtitle="Only enabled documents are used to answer your questions."
      actions={
        !empty && (
          <>
            <UploadButton label="Upload document" onUpload={upload} />
            <p className="text-caption text-muted">{UPLOAD_HINT}</p>
          </>
        )
      }
    >
      <div className="px-8 py-6">
        {failed && (
          <p role="alert" className="text-small text-danger">
            Could not load your documents.
          </p>
        )}
        {empty && (
          <div className="rounded-lg border border-dashed border-rule bg-sheet p-8 text-center">
            <p className="font-serif text-heading">
              Upload your first document to start asking questions.
            </p>
            <p className="mt-1 text-small text-muted">
              PDF, Word (.docx), text or Markdown, up to 20 MB.
            </p>
            <div className="mt-4 flex justify-center">
              <UploadButton label="Upload document" onUpload={upload} />
            </div>
          </div>
        )}
        {documents && !empty && (
          <>
            <DocumentsTable documents={documents} refresh={refresh} />
          </>
        )}
      </div>
    </PageLayout>
  );
}
