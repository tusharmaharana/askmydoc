import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, savePages } from './chunks-write';
import {
  createDocument,
  createDocumentWithVersion,
  deleteDocument,
  getDocument,
  listDocuments,
  updateDocument,
} from './documents';
import { getEmbeddingConfig } from './system';
import { activateVersion, createVersion, setVersionStatus } from './versions';

// Each test uses fresh random ids instead of truncating, so rows from other test runs
// against the same database can't collide with these.

async function newUser(): Promise<string> {
  const id = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${id}, 'docs-test')`);
  return id;
}

function upload(documentId = '') {
  const id = randomUUID();
  return {
    id,
    documentId,
    filename: 'notes.txt',
    mime: 'text/plain',
    sizeBytes: 12,
    storagePath: `user/${id}`,
  };
}

afterAll(closeConnections);

describe('createDocument', () => {
  it('creates an active document with no versions', async () => {
    const userId = await newUser();
    const doc = await createDocument(userId, 'Policy');
    expect(doc).toMatchObject({
      userId,
      title: 'Policy',
      state: 'active',
      activeVersionId: null,
    });
    expect(doc.createdAt).toBeInstanceOf(Date);
    expect(doc.updatedAt).toBeInstanceOf(Date);
  });
});

describe('createDocumentWithVersion', () => {
  it("creates the document and a pending v1 under the caller's version id", async () => {
    const userId = await newUser();
    const version = upload();
    const { document, version: created } = await createDocumentWithVersion(userId, {
      title: 'Notes',
      version,
    });

    expect(document).toMatchObject({
      userId,
      title: 'Notes',
      state: 'active',
      activeVersionId: null,
    });
    expect(created).toMatchObject({
      id: version.id,
      documentId: document.id,
      userId,
      versionNo: 1,
      filename: 'notes.txt',
      mime: 'text/plain',
      sizeBytes: 12,
      storagePath: version.storagePath,
      status: 'pending',
      error: null,
      warnings: [],
    });
  });

  it('writes nothing when the version insert fails', async () => {
    const userId = await newUser();
    const first = upload();
    await createDocumentWithVersion(userId, { title: 'First', version: first });

    await expect(
      createDocumentWithVersion(userId, { title: 'Duplicate id', version: first }),
    ).rejects.toThrow();

    const [row] = await ownerDb().execute<{ n: number }>(
      sql`select count(*)::int as n from documents where user_id = ${userId}`,
    );
    expect(row!.n).toBe(1);
  });
});

describe('listDocuments', () => {
  it("lists the user's documents newest first with active version and latest status", async () => {
    const userId = await newUser();
    const empty = await createDocument(userId, 'Empty');
    const { document: ready, version: v1 } = await createDocumentWithVersion(userId, {
      title: 'Ready',
      version: upload(),
    });
    await setVersionStatus(userId, v1.id, 'processing');
    await setVersionStatus(userId, v1.id, 'ready');
    await activateVersion(userId, ready.id, v1.id);
    const v2 = await createVersion(userId, upload(ready.id));
    await setVersionStatus(userId, v2!.id, 'failed', { error: 'could not read file' });
    const { document: pending } = await createDocumentWithVersion(userId, {
      title: 'Pending',
      version: upload(),
    });

    const list = await listDocuments(userId);

    expect(list.map((d) => d.title)).toEqual(['Pending', 'Ready', 'Empty']);
    const byId = new Map(list.map((d) => [d.id, d]));
    expect(byId.get(pending.id)).toMatchObject({ activeVersion: null, latestStatus: 'pending' });
    expect(byId.get(ready.id)).toMatchObject({
      activeVersionId: v1.id,
      activeVersion: { id: v1.id, versionNo: 1, status: 'ready', warnings: [] },
      latestStatus: 'failed',
    });
    expect(byId.get(empty.id)).toMatchObject({ activeVersion: null, latestStatus: null });
  });

  it("never lists another user's documents", async () => {
    const alice = await newUser();
    const bob = await newUser();
    await createDocumentWithVersion(alice, { title: 'Alice', version: upload() });

    expect(await listDocuments(bob)).toEqual([]);
  });
});

describe('getDocument', () => {
  it("returns the user's document", async () => {
    const userId = await newUser();
    const created = await createDocument(userId, 'Policy');

    expect(await getDocument(userId, created.id)).toEqual(created);
  });

  it("returns null for a missing document or another user's document", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const created = await createDocument(alice, 'Alice');

    expect(await getDocument(bob, created.id)).toBeNull();
    expect(await getDocument(alice, randomUUID())).toBeNull();
  });
});

describe('updateDocument', () => {
  it('applies title and state together and bumps updatedAt', async () => {
    const userId = await newUser();
    const created = await createDocument(userId, 'Old');
    const before = new Date('2020-01-01T00:00:00Z');
    await ownerDb().execute(
      sql`update documents set updated_at = ${before.toISOString()} where id = ${created.id}`,
    );

    const updated = await updateDocument(userId, created.id, { title: 'New', state: 'disabled' });

    expect(updated).toMatchObject({ id: created.id, title: 'New', state: 'disabled' });
    expect(updated!.updatedAt.getTime()).toBeGreaterThan(before.getTime());
    expect(await getDocument(userId, created.id)).toEqual(updated);
  });

  it('changes only the fields given', async () => {
    const userId = await newUser();
    const created = await createDocument(userId, 'Keep');

    const disabled = await updateDocument(userId, created.id, { state: 'disabled' });
    expect(disabled).toMatchObject({ title: 'Keep', state: 'disabled' });

    const renamed = await updateDocument(userId, created.id, { title: 'Renamed' });
    expect(renamed).toMatchObject({ title: 'Renamed', state: 'disabled' });
  });

  it("returns null and writes nothing for another user's document", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const created = await createDocument(alice, 'Alice');

    expect(await updateDocument(bob, created.id, { title: 'Bob', state: 'disabled' })).toBeNull();
    expect(await updateDocument(alice, randomUUID(), { title: 'Missing' })).toBeNull();
    expect(await getDocument(alice, created.id)).toEqual(created);
  });
});

describe('deleteDocument', () => {
  let dim: number;
  beforeAll(async () => {
    dim = (await getEmbeddingConfig())!.dim;
  });

  async function processed(userId: string, versionId: string, status: 'ready' | 'failed') {
    await setVersionStatus(userId, versionId, 'processing');
    await savePages(userId, versionId, [{ page: 1, markdown: 'page text' }]);
    await saveChunks(userId, versionId, [
      {
        page: 1,
        isTable: false,
        ordinal: 0,
        text: 'chunk text',
        embedding: Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0)),
      },
    ]);
    await setVersionStatus(userId, versionId, status, status === 'failed' ? { error: 'x' } : {});
  }

  // A ready active v1 and a failed v2, both with pages and chunks.
  async function documentWithTwoVersions(userId: string) {
    const { document, version: v1 } = await createDocumentWithVersion(userId, {
      title: 'Doc',
      version: upload(),
    });
    await processed(userId, v1.id, 'ready');
    await activateVersion(userId, document.id, v1.id);
    const v2 = (await createVersion(userId, upload(document.id)))!;
    await processed(userId, v2.id, 'failed');
    return { document, v1: v1.id, v2: v2.id };
  }

  async function rowCounts(documentId: string, versionIds: string[]) {
    const ids = sql.join(
      versionIds.map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const [row] = await ownerDb().execute<{
      documents: number;
      versions: number;
      pages: number;
      chunks: number;
    }>(sql`
      select
        (select count(*)::int from documents where id = ${documentId}) as documents,
        (select count(*)::int from document_versions
          where document_id = ${documentId} or id in (${ids})) as versions,
        (select count(*)::int from version_pages where version_id in (${ids})) as pages,
        (select count(*)::int from chunks where version_id in (${ids})) as chunks`);
    return row!;
  }

  it('deletes the document, its versions, pages and chunks, returning paths and ids (rule 5)', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await documentWithTwoVersions(userId);
    expect(await rowCounts(document.id, [v1, v2])).toEqual({
      documents: 1,
      versions: 2,
      pages: 2,
      chunks: 2,
    });

    const result = await deleteDocument(userId, document.id);

    expect(result.outcome).toBe('deleted');
    if (result.outcome !== 'deleted') return;
    expect([...result.versionIds].sort()).toEqual([v1, v2].sort());
    expect([...result.storagePaths].sort()).toEqual([`user/${v1}`, `user/${v2}`].sort());
    expect(await rowCounts(document.id, [v1, v2])).toEqual({
      documents: 0,
      versions: 0,
      pages: 0,
      chunks: 0,
    });
  });

  it('deletes a disabled document and one without versions', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await documentWithTwoVersions(userId);
    await updateDocument(userId, document.id, { state: 'disabled' });
    const empty = await createDocument(userId, 'Empty');

    expect(await deleteDocument(userId, document.id)).toMatchObject({ outcome: 'deleted' });
    expect(await deleteDocument(userId, empty.id)).toEqual({
      outcome: 'deleted',
      storagePaths: [],
      versionIds: [],
    });
    expect(await rowCounts(document.id, [v1, v2])).toMatchObject({ documents: 0, versions: 0 });
    expect(await getDocument(userId, empty.id)).toBeNull();
  });

  it.each(['pending', 'processing'] as const)(
    'refuses a document with a %s version and deletes nothing',
    async (status) => {
      const userId = await newUser();
      const { document, v1, v2 } = await documentWithTwoVersions(userId);
      const v3 = (await createVersion(userId, upload(document.id)))!;
      if (status === 'processing') await setVersionStatus(userId, v3.id, 'processing');

      expect(await deleteDocument(userId, document.id)).toEqual({ outcome: 'processing' });
      expect(await rowCounts(document.id, [v1, v2, v3.id])).toEqual({
        documents: 1,
        versions: 3,
        pages: 2,
        chunks: 2,
      });
    },
  );

  it("answers not_found for a missing id or another user's document and deletes nothing", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document, v1, v2 } = await documentWithTwoVersions(alice);

    expect(await deleteDocument(bob, document.id)).toEqual({ outcome: 'not_found' });
    expect(await deleteDocument(alice, randomUUID())).toEqual({ outcome: 'not_found' });
    expect(await rowCounts(document.id, [v1, v2])).toMatchObject({ documents: 1, versions: 2 });
  });

  it('never deletes a document while a version upload racing it is added', async () => {
    const userId = await newUser();
    const { document } = await documentWithTwoVersions(userId);

    const [created, deleted] = await Promise.all([
      createVersion(userId, upload(document.id)),
      deleteDocument(userId, document.id),
    ]);

    if (created) {
      expect(deleted).toEqual({ outcome: 'processing' });
      expect(await getDocument(userId, document.id)).not.toBeNull();
    } else {
      expect(deleted).toMatchObject({ outcome: 'deleted' });
    }
  });
});
