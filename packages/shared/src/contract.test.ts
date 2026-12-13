import { describe, expect, it } from 'vitest';
import {
  ApiError,
  AskBody,
  AskResponse,
  Citation,
  CreateDocumentFields,
  DocumentDetail,
  DocumentSummary,
  HealthResponse,
  MAX_UPLOAD_BYTES,
  Me,
  RenameDocumentBody,
  SetDocumentStateBody,
  SUPPORTED_MIME,
  VersionSummary,
  resolveMime,
} from './index';

const docId = '0b6f3a3e-6a3c-4c1e-9f1a-2d4e5f6a7b8c';
const versionId = '1c7a4b4f-7b4d-4d2f-8a2b-3e5f6a7b8c9d';
const now = '2026-12-13T10:00:00.000Z';

const version = {
  id: versionId,
  versionNo: 1,
  filename: 'policy.pdf',
  mime: 'application/pdf',
  sizeBytes: 1234,
  status: 'ready',
  error: null,
  warnings: ['tables_degraded'],
  isActive: true,
  createdAt: now,
};

const summary = {
  id: docId,
  title: 'Policy',
  state: 'active',
  activeVersion: version,
  latestStatus: 'ready',
  createdAt: now,
  updatedAt: now,
};

const citation = {
  documentId: docId,
  documentTitle: 'Policy',
  versionId,
  versionNo: 1,
  page: 3,
  quote: 'The limit is 20.',
};

describe('contract schemas', () => {
  it.each([
    ['VersionSummary', VersionSummary, version],
    ['DocumentSummary', DocumentSummary, summary],
    [
      'DocumentSummary without an active version',
      DocumentSummary,
      { ...summary, activeVersion: null, latestStatus: 'failed' },
    ],
    ['DocumentDetail', DocumentDetail, { ...summary, versions: [version] }],
    ['RenameDocumentBody', RenameDocumentBody, { title: 'New name' }],
    ['SetDocumentStateBody', SetDocumentStateBody, { state: 'disabled' }],
    ['CreateDocumentFields', CreateDocumentFields, { title: 'Policy' }],
    ['CreateDocumentFields without title', CreateDocumentFields, {}],
    ['AskBody', AskBody, { question: 'What is the limit?' }],
    ['Citation', Citation, citation],
    [
      'AskResponse answered',
      AskResponse,
      { answer: 'The limit is 20.', citations: [citation], refused: false },
    ],
    [
      'AskResponse refused',
      AskResponse,
      { answer: '', citations: [], refused: true, reason: 'no_evidence' },
    ],
    ['ApiError', ApiError, { error: { code: 'not_found', message: 'Document not found' } }],
    ['HealthResponse', HealthResponse, { db: 'up', models: 'down', provider: 'qwen-local' }],
    ['Me', Me, { id: docId, login: 'octocat', name: null, avatarUrl: 'https://example.com/a.png' }],
  ] as const)('parses a valid %s', (_name, schema, sample) => {
    expect(schema.safeParse(sample).success).toBe(true);
  });

  it.each(['', '   '])('treats a blank upload title %j as absent', (title) => {
    expect(CreateDocumentFields.parse({ title })).toEqual({ title: undefined });
    const withoutTitle: CreateDocumentFields = {};
    expect(withoutTitle.title ?? 'default.pdf').toBe('default.pdf');
  });

  it('trims an upload title and still rejects one over 200 characters', () => {
    expect(CreateDocumentFields.parse({ title: '  Policy ' })).toEqual({ title: 'Policy' });
    expect(CreateDocumentFields.safeParse({ title: 'x'.repeat(201) }).success).toBe(false);
  });

  it('still rejects an empty rename', () => {
    expect(RenameDocumentBody.safeParse({ title: '' }).success).toBe(false);
  });

  it('rejects an empty question', () => {
    expect(AskBody.safeParse({ question: '' }).success).toBe(false);
  });

  it('rejects a question over 2000 characters', () => {
    expect(AskBody.safeParse({ question: 'a'.repeat(2000) }).success).toBe(true);
    expect(AskBody.safeParse({ question: 'a'.repeat(2001) }).success).toBe(false);
  });

  it('accepts queue_unavailable, returned when an upload cannot be queued', () => {
    const body = { error: { code: 'queue_unavailable', message: 'Try again later' } };
    expect(ApiError.parse(body)).toEqual(body);
  });

  it('accepts processing, returned when a document is still being processed', () => {
    const body = { error: { code: 'processing', message: 'Still processing, try again later' } };
    expect(ApiError.parse(body)).toEqual(body);
  });

  it('rejects an unknown error code', () => {
    expect(ApiError.safeParse({ error: { code: 'teapot', message: 'x' } }).success).toBe(false);
  });

  it('rejects a refusal that carries citations', () => {
    const result = AskResponse.safeParse({
      answer: '',
      citations: [citation],
      refused: true,
      reason: 'no_evidence',
    });
    expect(result.success).toBe(false);
  });

  it('rejects an answer without citations that is not a refusal', () => {
    const result = AskResponse.safeParse({ answer: 'Maybe 20.', citations: [], refused: false });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown document state and version status', () => {
    expect(SetDocumentStateBody.safeParse({ state: 'archived' }).success).toBe(false);
    expect(VersionSummary.safeParse({ ...version, status: 'done' }).success).toBe(false);
  });
});

describe('upload limits', () => {
  it('caps uploads at 20 MB', () => {
    expect(MAX_UPLOAD_BYTES).toBe(20 * 1024 * 1024);
  });

  it('supports pdf, docx, txt and markdown', () => {
    expect(SUPPORTED_MIME).toEqual(
      expect.arrayContaining([
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
        'text/markdown',
        'text/x-markdown',
      ]),
    );
  });
});

describe('resolveMime', () => {
  it('decides an empty mime by extension', () => {
    expect(resolveMime('', 'notes.md')).toBe('text/markdown');
    expect(resolveMime('', 'Report.PDF')).toBe('application/pdf');
    expect(resolveMime('', 'letter.docx')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(resolveMime('', 'a.txt')).toBe('text/plain');
  });

  it('decides an unknown mime by extension', () => {
    expect(resolveMime('application/octet-stream', 'notes.md')).toBe('text/markdown');
  });

  it('keeps a supported mime and normalises markdown aliases', () => {
    expect(resolveMime('application/pdf', 'scan')).toBe('application/pdf');
    expect(resolveMime('text/x-markdown', 'notes.md')).toBe('text/markdown');
    expect(resolveMime('text/plain; charset=utf-8', 'a.txt')).toBe('text/plain');
  });

  it('returns null for an unsupported file', () => {
    expect(resolveMime('', 'a.exe')).toBeNull();
    expect(resolveMime('application/x-msdownload', 'a.exe')).toBeNull();
    expect(resolveMime('', 'README')).toBeNull();
  });
});
