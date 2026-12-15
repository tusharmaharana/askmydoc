'use client';

import { createDocument } from '../api';
import { useDocuments } from '../use-documents';
import { PageLayout } from '../ui/page-layout';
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
      header={
        <div className="flex max-w-4xl items-start justify-between gap-4">
          <h1 className="font-serif text-2xl font-semibold">Documents</h1>
          {!empty && <UploadButton label="Upload document" onUpload={upload} />}
        </div>
      }
    >
      <div className="max-w-4xl px-8 py-6">
        {failed && (
          <p role="alert" className="text-sm text-danger">
            Could not load your documents.
          </p>
        )}
        {empty && (
          <div className="rounded-lg border border-dashed border-rule bg-sheet p-8 text-center">
            <p className="font-serif text-lg">
              Upload your first document to start asking questions.
            </p>
            <p className="mt-1 text-sm text-muted">
              PDF, Word (.docx), text or Markdown, up to 20 MB.
            </p>
            <div className="mt-4 flex justify-center">
              <UploadButton label="Upload document" onUpload={upload} />
            </div>
          </div>
        )}
        {documents && !empty && (
          <>
            <p className="text-sm text-muted">
              Only enabled documents are used to answer your questions.
            </p>
            <DocumentsTable documents={documents} refresh={refresh} />
          </>
        )}
      </div>
    </PageLayout>
  );
}
