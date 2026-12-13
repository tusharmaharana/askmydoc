import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import {
  createDocument,
  createDocumentWithVersion,
  getDocument,
  listDocuments,
  updateDocument,
} from './documents';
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
