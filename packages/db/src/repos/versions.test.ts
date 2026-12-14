import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import {
  EmptyDocumentError,
  FakeEmbedder,
  FakeParser,
  LocalFileStore,
  markVersionFailedAfterRetries,
  processVersion,
  type DocumentParser,
  type ProcessVersionDeps,
} from '@askmydoc/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, savePages } from './chunks-write';
import { createDocument, createDocumentWithVersion } from './documents';
import { getEmbeddingConfig } from './system';
import {
  activateVersion,
  createVersion,
  deleteVersion,
  getVersion,
  listVersions,
  makeVersionActive,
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

async function twoReadyVersions(userId: string) {
  const { document, version: v1 } = await documentWithVersion(userId);
  const v2 = (await createVersion(userId, upload(document.id)))!;
  await readyVersion(userId, v1.id);
  await readyVersion(userId, v2.id);
  return { document, v1: v1.id, v2: v2.id };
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

    expect(await setVersionStatus(userId, version.id, 'ready', { expectedStatus: 'pending' })).toBe(
      false,
    );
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
  const job = (userId: string, versionId: string) => ({
    kind: 'process_version' as const,
    userId,
    versionId,
  });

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

  it.each(['pending', 'processing', 'failed'] as const)('refuses a %s version', async (status) => {
    const userId = await newUser();
    const { document, version } = await versionIn(userId, status);

    expect(await activateVersion(userId, document.id, version.id)).toBe(false);
    expect(await activeVersionId(document.id)).toBeNull();
  });

  it('replaces an active version with a higher-numbered ready one', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v1);

    expect(await activateVersion(userId, document.id, v2)).toBe(true);
    expect(await activeVersionId(document.id)).toBe(v2);
  });

  it('refuses a lower-numbered version while a newer one is active (R3)', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v2);
    const [before] = await ownerDb().execute<{ updated_at: string }>(
      sql`select updated_at::text from documents where id = ${document.id}`,
    );

    expect(await activateVersion(userId, document.id, v1)).toBe(false);
    expect(await activeVersionId(document.id)).toBe(v2);
    const [after] = await ownerDb().execute<{ updated_at: string }>(
      sql`select updated_at::text from documents where id = ${document.id}`,
    );
    expect(after!.updated_at).toBe(before!.updated_at);
  });

  it('lets the higher version win when two activations race', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);

    await Promise.all([
      activateVersion(userId, document.id, v2),
      activateVersion(userId, document.id, v1),
    ]);

    expect(await activeVersionId(document.id)).toBe(v2);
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

describe('processVersion with the real repos: highest version number wins (#67)', () => {
  const files = new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-versions-')));
  let dim: number;

  beforeAll(async () => {
    dim = (await getEmbeddingConfig())!.dim;
  });

  function deps(parser: DocumentParser = new FakeParser([{ page: 1, markdown: 'notes' }])) {
    return {
      getVersion,
      setVersionStatus,
      savePages,
      saveChunks,
      activateVersion,
      parser,
      embedder: new FakeEmbedder(dim),
      files,
    } satisfies ProcessVersionDeps;
  }

  const run = (userId: string, versionId: string, parser?: DocumentParser) =>
    processVersion(deps(parser), { kind: 'process_version', userId, versionId });

  async function storedUpload(userId: string, documentId = '') {
    const input = upload(documentId);
    return { ...input, storagePath: await files.put(userId, input.id, Buffer.from('notes')) };
  }

  async function documentWithTwoVersions(userId: string) {
    const { document, version: v1 } = await createDocumentWithVersion(userId, {
      title: 'Doc',
      version: await storedUpload(userId),
    });
    const v2 = (await createVersion(userId, await storedUpload(userId, document.id)))!;
    return { documentId: document.id, v1: v1.id, v2: v2.id };
  }

  it('activates the first version of a document with no active version', async () => {
    const userId = await newUser();
    const { documentId, v1 } = await documentWithTwoVersions(userId);

    await run(userId, v1);

    expect(await activeVersionId(documentId)).toBe(v1);
  });

  it('keeps the newer version active when an older one finishes after it', async () => {
    const userId = await newUser();
    const { documentId, v1, v2 } = await documentWithTwoVersions(userId);

    await run(userId, v2);
    await run(userId, v1);

    expect(await getVersion(userId, v1)).toMatchObject({ status: 'ready' });
    expect(await activeVersionId(documentId)).toBe(v2);
  });

  it('lets a redelivered job for a newer ready version take over from an older active one', async () => {
    const userId = await newUser();
    const { documentId, v1, v2 } = await documentWithTwoVersions(userId);
    await run(userId, v1);
    await readyVersion(userId, v2);

    await run(userId, v2);

    expect(await activeVersionId(documentId)).toBe(v2);
  });

  it('leaves a newer active version alone on a redelivered job for an older ready version', async () => {
    const userId = await newUser();
    const { documentId, v1, v2 } = await documentWithTwoVersions(userId);
    await readyVersion(userId, v1);
    await run(userId, v2);

    await expect(run(userId, v1)).resolves.toBeUndefined();

    expect(await activeVersionId(documentId)).toBe(v2);
  });

  it('activates a redelivered ready version when the document has no active version', async () => {
    const userId = await newUser();
    const { documentId, v1 } = await documentWithTwoVersions(userId);
    await readyVersion(userId, v1);

    await run(userId, v1);

    expect(await activeVersionId(documentId)).toBe(v1);
  });

  it('keeps the previous version active when a new version fails', async () => {
    const userId = await newUser();
    const { documentId, v1, v2 } = await documentWithTwoVersions(userId);
    await run(userId, v1);
    const failingParser: DocumentParser = { parse: () => Promise.reject(new EmptyDocumentError()) };

    await run(userId, v2, failingParser);

    expect(await getVersion(userId, v2)).toMatchObject({ status: 'failed' });
    expect(await activeVersionId(documentId)).toBe(v1);
  });
});

async function versionExists(versionId: string): Promise<boolean> {
  const rows = await ownerDb().execute(
    sql`select 1 from document_versions where id = ${versionId}`,
  );
  return rows.length > 0;
}

describe('deleteVersion', () => {
  it.each(['ready', 'failed'] as const)(
    'deletes an inactive %s version and returns its storage path',
    async (status) => {
      const userId = await newUser();
      const { document, v1, v2 } = await twoReadyVersions(userId);
      await activateVersion(userId, document.id, v2);
      if (status === 'failed') {
        await ownerDb().execute(
          sql`update document_versions set status = 'failed' where id = ${v1}`,
        );
      }

      expect(await deleteVersion(userId, document.id, v1)).toEqual({
        outcome: 'deleted',
        storagePath: `user/${v1}`,
      });
      expect(await versionExists(v1)).toBe(false);
      expect(await activeVersionId(document.id)).toBe(v2);
    },
  );

  it('refuses the active version and deletes nothing', async () => {
    const userId = await newUser();
    const { document, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v2);

    expect(await deleteVersion(userId, document.id, v2)).toEqual({ outcome: 'active' });
    expect(await versionExists(v2)).toBe(true);
  });

  it.each(['pending', 'processing'] as const)(
    'refuses a %s version and deletes nothing',
    async (status) => {
      const userId = await newUser();
      const { document, version } = await versionIn(userId, status);

      expect(await deleteVersion(userId, document.id, version.id)).toEqual({
        outcome: 'processing',
      });
      expect(await versionExists(version.id)).toBe(true);
    },
  );

  it('answers wrong_document for a version of another document', async () => {
    const userId = await newUser();
    const { document } = await documentWithVersion(userId);
    const { version: other } = await versionIn(userId, 'failed');

    expect(await deleteVersion(userId, document.id, other.id)).toEqual({
      outcome: 'wrong_document',
    });
    expect(await versionExists(other.id)).toBe(true);
  });

  it("answers not_found for a missing id or another user's document and version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document, version } = await versionIn(alice, 'failed');
    const { document: bobs } = await documentWithVersion(bob);

    expect(await deleteVersion(alice, document.id, randomUUID())).toEqual({ outcome: 'not_found' });
    expect(await deleteVersion(alice, randomUUID(), version.id)).toEqual({ outcome: 'not_found' });
    expect(await deleteVersion(bob, document.id, version.id)).toEqual({ outcome: 'not_found' });
    expect(await deleteVersion(bob, bobs.id, version.id)).toEqual({ outcome: 'not_found' });
    expect(await versionExists(version.id)).toBe(true);
  });

  it('never deletes a version that an activation racing it makes active', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v1);

    const [activated, deleted] = await Promise.all([
      activateVersion(userId, document.id, v2),
      deleteVersion(userId, document.id, v2),
    ]);

    if (activated) {
      expect(deleted).toEqual({ outcome: 'active' });
      expect(await activeVersionId(document.id)).toBe(v2);
    } else {
      expect(deleted).toMatchObject({ outcome: 'deleted' });
      expect(await activeVersionId(document.id)).toBe(v1);
    }
  });
});

describe('makeVersionActive', () => {
  it('rolls back: activates v1 while v2 is active, with no version-number check', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v2);

    expect(await makeVersionActive(userId, document.id, v1)).toBe('activated');
    expect(await activeVersionId(document.id)).toBe(v1);
  });

  it('answers activated for the already-active version', async () => {
    const userId = await newUser();
    const { document, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v2);

    expect(await makeVersionActive(userId, document.id, v2)).toBe('activated');
    expect(await activeVersionId(document.id)).toBe(v2);
  });

  it('works on a disabled document and leaves it disabled', async () => {
    const userId = await newUser();
    const { document, v1, v2 } = await twoReadyVersions(userId);
    await activateVersion(userId, document.id, v2);
    await ownerDb().execute(sql`update documents set state = 'disabled' where id = ${document.id}`);

    expect(await makeVersionActive(userId, document.id, v1)).toBe('activated');
    expect(await activeVersionId(document.id)).toBe(v1);
    const [row] = await ownerDb().execute<{ state: string }>(
      sql`select state from documents where id = ${document.id}`,
    );
    expect(row!.state).toBe('disabled');
  });

  it.each(['pending', 'processing', 'failed'] as const)(
    'answers not_ready for a %s version and changes nothing',
    async (status) => {
      const userId = await newUser();
      const { document, version } = await versionIn(userId, status);

      expect(await makeVersionActive(userId, document.id, version.id)).toBe('not_ready');
      expect(await activeVersionId(document.id)).toBeNull();
    },
  );

  it('answers wrong_document for a version of another document', async () => {
    const userId = await newUser();
    const { document } = await documentWithVersion(userId);
    const { version: other } = await documentWithVersion(userId);
    await readyVersion(userId, other.id);

    expect(await makeVersionActive(userId, document.id, other.id)).toBe('wrong_document');
    expect(await activeVersionId(document.id)).toBeNull();
  });

  it("answers not_found for a missing id or another user's document and version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const { document, version } = await documentWithVersion(alice);
    await readyVersion(alice, version.id);
    const { document: bobs } = await documentWithVersion(bob);

    expect(await makeVersionActive(alice, document.id, randomUUID())).toBe('not_found');
    expect(await makeVersionActive(alice, randomUUID(), version.id)).toBe('not_found');
    expect(await makeVersionActive(bob, document.id, version.id)).toBe('not_found');
    expect(await makeVersionActive(bob, bobs.id, version.id)).toBe('not_found');
    expect(await activeVersionId(document.id)).toBeNull();
  });
});
