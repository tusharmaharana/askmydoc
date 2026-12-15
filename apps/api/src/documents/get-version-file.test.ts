import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJobQueue, FakeChatModel, FakeEmbedder, LocalFileStore } from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { ApiError, DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

const TEXT = 'Bikes must be locked to the rack. The bike rack is behind the kitchen.';
// Not valid UTF-8, so any text decoding along the way would change the bytes.
const PDF_BYTES = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x80, 0x0a]);

let started: StartedServer | undefined;
let uploadsRoot: string;
let files: LocalFileStore;

beforeEach(async () => {
  await truncateUserData();
  uploadsRoot = mkdtempSync(join(tmpdir(), 'askmydoc-uploads-'));
  files = new LocalFileStore(uploadsRoot);
});
afterEach(async () => {
  await started?.close();
  started = undefined;
  vi.restoreAllMocks();
});
afterAll(db.closeConnections);

async function start(): Promise<StartedServer> {
  started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models: { chat: new FakeChatModel(() => 'ok'), embedder: new FakeEmbedder(1024) },
    queue: createJobQueue({ inline: true }),
    fileStore: files,
  });
  return started;
}

async function readyDocument(s: StartedServer, userId: string) {
  const res = await request(s.server)
    .post('/api/documents')
    .set('x-test-user-id', userId)
    .attach('file', Buffer.from(TEXT), { filename: 'bike.txt', contentType: 'text/plain' });
  await s.queue.drain();
  const detail = DocumentDetail.parse(res.body);
  return { documentId: detail.id, v1: detail.versions[0]!.id };
}

// A pending version that was never processed: its file exists, so it is still viewable.
async function storedVersion(
  userId: string,
  documentId: string,
  { filename = 'bike-v2.pdf', mime = 'application/pdf', bytes = PDF_BYTES } = {},
) {
  const id = randomUUID();
  const storagePath = await files.put(userId, id, bytes);
  await db.createVersion(userId, {
    id,
    documentId,
    filename,
    mime,
    sizeBytes: bytes.length,
    storagePath,
  });
  return id;
}

function getFile(s: StartedServer, userId: string, documentId: string, versionId: string) {
  return request(s.server)
    .get(`/api/documents/${documentId}/versions/${versionId}/file`)
    .set('x-test-user-id', userId)
    .responseType('blob');
}

function expectNotFound(res: request.Response) {
  expect(res.status).toBe(404);
  expect(ApiError.parse(JSON.parse(Buffer.from(res.body).toString('utf8'))).error.code).toBe(
    'not_found',
  );
}

describe('GET /api/documents/:id/versions/:vid/file', () => {
  it('gives the owner the exact bytes with the stored mime and safe headers', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    const v2 = await storedVersion(userId, documentId);

    const pdf = await getFile(s, userId, documentId, v2);
    expect(pdf.status).toBe(200);
    expect(Buffer.compare(pdf.body as Buffer, PDF_BYTES)).toBe(0);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-length']).toBe(String(PDF_BYTES.length));
    expect(pdf.headers['content-disposition']).toBe(
      `inline; filename="bike-v2.pdf"; filename*=UTF-8''bike-v2.pdf`,
    );
    expect(pdf.headers['cache-control']).toBe('private, no-store');
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');

    const text = await getFile(s, userId, documentId, v1);
    expect(text.status).toBe(200);
    expect(Buffer.from(text.body).toString('utf8')).toBe(TEXT);
    expect(text.headers['content-type']).toBe('text/plain');
  });

  it('encodes a filename with quotes, backslashes, line breaks and non-ASCII safely', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId } = await readyDocument(s, userId);
    const v2 = await storedVersion(userId, documentId, {
      filename: 'Ré"sumé\\ (1)\r\nX-Evil: 1.pdf',
    });

    const res = await getFile(s, userId, documentId, v2);

    expect(res.status).toBe(200);
    expect(res.headers['x-evil']).toBeUndefined();
    expect(res.headers['content-disposition']).toBe(
      `inline; filename="R_sum_ (1)X-Evil: 1.pdf"; ` +
        `filename*=UTF-8''R%C3%A9%22sum%C3%A9%5C%20%281%29%0D%0AX-Evil%3A%201.pdf`,
    );
  });

  it("answers 404 for unknown ids, another document's version, another user's ids and non-uuid ids", async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const owner = randomUUID();
    const other = randomUUID();
    const { documentId, v1 } = await readyDocument(s, owner);
    const { documentId: otherDocument } = await readyDocument(s, owner);
    const { documentId: othersDocument } = await readyDocument(s, other);

    for (const [userId, id, vid] of [
      [owner, documentId, randomUUID()],
      [owner, randomUUID(), v1],
      [owner, otherDocument, v1],
      [other, documentId, v1],
      [other, othersDocument, v1],
      [owner, documentId, 'not-a-uuid'],
      [owner, 'not-a-uuid', v1],
    ] as const) {
      expectNotFound(await getFile(s, userId, id, vid));
    }
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('answers 404 once the version is deleted (rule 5)', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId } = await readyDocument(s, userId);
    const v2 = await storedVersion(userId, documentId);
    await db.setVersionStatus(userId, v2, 'failed');
    expect((await getFile(s, userId, documentId, v2)).status).toBe(200);

    const deleted = await request(s.server)
      .delete(`/api/documents/${documentId}/versions/${v2}`)
      .set('x-test-user-id', userId);
    expect(deleted.status).toBe(204);

    expectNotFound(await getFile(s, userId, documentId, v2));
  });

  it('answers 404 once the document is deleted (rule 5)', async () => {
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    expect((await getFile(s, userId, documentId, v1)).status).toBe(200);

    const deleted = await request(s.server)
      .delete(`/api/documents/${documentId}`)
      .set('x-test-user-id', userId);
    expect(deleted.status).toBe(204);

    expectNotFound(await getFile(s, userId, documentId, v1));
  });

  it('answers 404, not 500, when the stored file is missing', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const s = await start();
    const userId = randomUUID();
    const { documentId, v1 } = await readyDocument(s, userId);
    rmSync(join(uploadsRoot, userId, v1));

    expectNotFound(await getFile(s, userId, documentId, v1));
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('answers 401 without a user', async () => {
    const s = await start();
    const res = await request(s.server).get(
      `/api/documents/${randomUUID()}/versions/${randomUUID()}/file`,
    );
    expect(res.status).toBe(401);
  });
});
