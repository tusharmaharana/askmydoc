import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { createDocument, createDocumentWithVersion } from './documents';
import {
  activateVersion,
  createVersion,
  getVersion,
  listVersions,
  setVersionStatus,
} from './versions';

// Each test uses fresh random ids instead of truncating, so rows from other test runs
// against the same database can't collide with these.

async function newUser(): Promise<string> {
  const id = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${id}, 'versions-test')`);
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

async function documentWithVersion(userId: string) {
  return createDocumentWithVersion(userId, { title: 'Doc', version: upload() });
}

async function activeVersionId(documentId: string): Promise<string | null> {
  const [row] = await ownerDb().execute<{ active_version_id: string | null }>(
    sql`select active_version_id from documents where id = ${documentId}`,
  );
  return row!.active_version_id;
}

afterAll(closeConnections);

describe('createVersion', () => {
  it('adds a pending version with the next version number', async () => {
    const userId = await newUser();
    const { document } = await documentWithVersion(userId);
    const input = upload(document.id);

    const v2 = await createVersion(userId, input);

    expect(v2).toMatchObject({ ...input, userId, versionNo: 2, status: 'pending', error: null });
  });

  it('starts at 1 for a document with no versions', async () => {
    const userId = await newUser();
    const document = await createDocument(userId, 'Doc');
    expect(await createVersion(userId, upload(document.id))).toMatchObject({ versionNo: 1 });
  });

  it("returns null for a missing document or another user's document", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document } = await documentWithVersion(alice);

    expect(await createVersion(alice, upload(randomUUID()))).toBeNull();
    expect(await createVersion(bob, upload(document.id))).toBeNull();
    const [row] = await ownerDb().execute<{ n: number }>(
      sql`select count(*)::int as n from document_versions where document_id = ${document.id}`,
    );
    expect(row!.n).toBe(1);
  });
});

describe('getVersion', () => {
  it("returns the user's version with its storage path and mime", async () => {
    const userId = await newUser();
    const { version } = await documentWithVersion(userId);
    expect(await getVersion(userId, version.id)).toEqual(version);
  });

  it("returns null for a missing version or another user's version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { version } = await documentWithVersion(alice);

    expect(await getVersion(alice, randomUUID())).toBeNull();
    expect(await getVersion(bob, version.id)).toBeNull();
  });
});

describe('setVersionStatus', () => {
  it('sets the status, and the error only for failed', async () => {
    const userId = await newUser();
    const { version } = await documentWithVersion(userId);

    expect(
      await setVersionStatus(userId, version.id, 'failed', { error: 'model unavailable' }),
    ).toBe(true);
    expect(await getVersion(userId, version.id)).toMatchObject({
      status: 'failed',
      error: 'model unavailable',
    });

    expect(await setVersionStatus(userId, version.id, 'processing')).toBe(true);
    expect(await getVersion(userId, version.id)).toMatchObject({
      status: 'processing',
      error: null,
    });
  });

  it('stores warnings, and keeps them when none are given', async () => {
    const userId = await newUser();
    const { version } = await documentWithVersion(userId);

    await setVersionStatus(userId, version.id, 'processing', { warnings: ['tables_degraded'] });
    await setVersionStatus(userId, version.id, 'ready');

    expect(await getVersion(userId, version.id)).toMatchObject({
      status: 'ready',
      warnings: ['tables_degraded'],
    });
  });

  it("returns false and changes nothing for another user's version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { version } = await documentWithVersion(alice);

    expect(await setVersionStatus(bob, version.id, 'failed', { error: 'x' })).toBe(false);
    expect(await setVersionStatus(alice, randomUUID(), 'ready')).toBe(false);
    expect(await getVersion(alice, version.id)).toMatchObject({ status: 'pending', error: null });
  });
});

describe('activateVersion', () => {
  it("makes a ready version the document's active version", async () => {
    const userId = await newUser();
    const { document, version } = await documentWithVersion(userId);
    await setVersionStatus(userId, version.id, 'ready');

    expect(await activateVersion(userId, document.id, version.id)).toBe(true);
    expect(await activeVersionId(document.id)).toBe(version.id);
  });

  it('refuses a version that is not ready', async () => {
    const userId = await newUser();
    const { document, version } = await documentWithVersion(userId);

    for (const status of ['pending', 'processing', 'failed'] as const) {
      await setVersionStatus(userId, version.id, status);
      expect(await activateVersion(userId, document.id, version.id)).toBe(false);
    }
    expect(await activeVersionId(document.id)).toBeNull();
  });

  it('refuses a version of another document', async () => {
    const userId = await newUser();
    const { document } = await documentWithVersion(userId);
    const { version: other } = await documentWithVersion(userId);
    await setVersionStatus(userId, other.id, 'ready');

    expect(await activateVersion(userId, document.id, other.id)).toBe(false);
    expect(await activeVersionId(document.id)).toBeNull();
  });

  it("returns false for another user's document or version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document, version } = await documentWithVersion(alice);
    await setVersionStatus(alice, version.id, 'ready');

    expect(await activateVersion(bob, document.id, version.id)).toBe(false);
    expect(await activateVersion(alice, randomUUID(), version.id)).toBe(false);
    expect(await activeVersionId(document.id)).toBeNull();
  });
});

describe('listVersions', () => {
  it('lists the active version first, then the rest newest first', async () => {
    const userId = await newUser();
    const { document, version: v1 } = await documentWithVersion(userId);
    const v2 = await createVersion(userId, upload(document.id));
    const v3 = await createVersion(userId, upload(document.id));
    await setVersionStatus(userId, v2!.id, 'ready');
    await activateVersion(userId, document.id, v2!.id);

    const versions = await listVersions(userId, document.id);

    expect(versions.map((v) => [v.versionNo, v.isActive])).toEqual([
      [2, true],
      [3, false],
      [1, false],
    ]);
    expect(versions[0]).toMatchObject({ id: v2!.id, documentId: document.id, userId });
    expect(versions.map((v) => v.id)).toEqual([v2!.id, v3!.id, v1.id]);
  });

  it('orders by version number when no version is active', async () => {
    const userId = await newUser();
    const { document } = await documentWithVersion(userId);
    await createVersion(userId, upload(document.id));

    const versions = await listVersions(userId, document.id);

    expect(versions.map((v) => [v.versionNo, v.isActive])).toEqual([
      [2, false],
      [1, false],
    ]);
  });

  it("returns [] for a missing document or another user's document", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document } = await documentWithVersion(alice);

    expect(await listVersions(bob, document.id)).toEqual([]);
    expect(await listVersions(alice, randomUUID())).toEqual([]);
  });
});
