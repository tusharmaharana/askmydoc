import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { markVersionFailedAfterRetries } from '@askmydoc/core';
import { afterAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { createDocument, createDocumentWithVersion } from './documents';
import {
  activateVersion,
  createVersion,
  getVersion,
  listVersions,
  setVersionStatus,
  type VersionStatus,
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

async function versionIn(userId: string, status: VersionStatus) {
  const { document, version } = await documentWithVersion(userId);
  await ownerDb().execute(
    sql`update document_versions set status = ${status}, warnings = '{old}', error = ${
      status === 'failed' ? 'old error' : null
    } where id = ${version.id}`,
  );
  return { document, version: (await getVersion(userId, version.id))! };
}

async function readyVersion(userId: string, versionId: string) {
  await setVersionStatus(userId, versionId, 'processing');
  await setVersionStatus(userId, versionId, 'ready');
}

const STATUSES: VersionStatus[] = ['pending', 'processing', 'ready', 'failed'];
const ALLOWED = new Set([
  'pending>processing',
  'processing>processing',
  'processing>ready',
  'pending>failed',
  'processing>failed',
]);
const TRANSITIONS = STATUSES.flatMap((from) => STATUSES.map((to) => [from, to] as const));

describe('setVersionStatus', () => {
  it.each(TRANSITIONS.filter(([from, to]) => ALLOWED.has(`${from}>${to}`)))(
    'allows %s -> %s',
    async (from, to) => {
      const userId = await newUser();
      const { version } = await versionIn(userId, from);

      expect(await setVersionStatus(userId, version.id, to, { error: 'boom' })).toBe(true);
      expect(await getVersion(userId, version.id)).toMatchObject({
        status: to,
        error: to === 'failed' ? 'boom' : null,
      });
    },
  );

  it.each(TRANSITIONS.filter(([from, to]) => !ALLOWED.has(`${from}>${to}`)))(
    'refuses %s -> %s and writes nothing',
    async (from, to) => {
      const userId = await newUser();
      const { version } = await versionIn(userId, from);

      expect(
        await setVersionStatus(userId, version.id, to, { error: 'boom', warnings: ['new'] }),
      ).toBe(false);
      expect(await getVersion(userId, version.id)).toEqual(version);
    },
  );

  it('with expectedStatus, writes only from that status', async () => {
    const userId = await newUser();
    const { version: pending } = await versionIn(userId, 'pending');
    const { version: processing } = await versionIn(userId, 'processing');
    const details = { error: 'queue failed', expectedStatus: 'pending' } as const;

    expect(await setVersionStatus(userId, processing.id, 'failed', details)).toBe(false);
    expect(await getVersion(userId, processing.id)).toEqual(processing);
    expect(await setVersionStatus(userId, pending.id, 'failed', details)).toBe(true);
    expect(await getVersion(userId, pending.id)).toMatchObject({
      status: 'failed',
      error: 'queue failed',
    });
  });

  it('with expectedStatus, still refuses a transition that is not allowed', async () => {
    const userId = await newUser();
    const { version } = await versionIn(userId, 'pending');

    expect(
      await setVersionStatus(userId, version.id, 'ready', { expectedStatus: 'pending' }),
    ).toBe(false);
    expect(await getVersion(userId, version.id)).toEqual(version);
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
    expect(await setVersionStatus(alice, randomUUID(), 'processing')).toBe(false);
    expect(await getVersion(alice, version.id)).toMatchObject({ status: 'pending', error: null });
  });
});

describe('markVersionFailedAfterRetries with the real setVersionStatus', () => {
  const job = (userId: string, versionId: string) => ({ kind: 'process_version' as const, userId, versionId });

  it('is a no-op on a version a timed-out run already made ready (#65)', async () => {
    const userId = await newUser();
    const { version } = await versionIn(userId, 'ready');

    await markVersionFailedAfterRetries({ setVersionStatus }, job(userId, version.id), new Error());

    expect(await getVersion(userId, version.id)).toEqual(version);
  });

  it('marks a processing version failed', async () => {
    const userId = await newUser();
    const { version } = await versionIn(userId, 'processing');

    await markVersionFailedAfterRetries({ setVersionStatus }, job(userId, version.id), new Error());

    expect(await getVersion(userId, version.id)).toMatchObject({ status: 'failed' });
  });
});

describe('activateVersion', () => {
  it("makes a ready version the document's active version", async () => {
    const userId = await newUser();
    const { document, version } = await documentWithVersion(userId);
    await readyVersion(userId, version.id);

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
    await readyVersion(userId, other.id);

    expect(await activateVersion(userId, document.id, other.id)).toBe(false);
    expect(await activeVersionId(document.id)).toBeNull();
  });

  it("returns false for another user's document or version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document, version } = await documentWithVersion(alice);
    await readyVersion(alice, version.id);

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
    await readyVersion(userId, v2!.id);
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
