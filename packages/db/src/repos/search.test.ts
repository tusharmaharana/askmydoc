import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, type EmbeddedChunk } from './chunks-write';
import { createDocumentWithVersion } from './documents';
import { searchChunks } from './search';
import { getEmbeddingConfig } from './system';
import { activateVersion, createVersion, setVersionStatus } from './versions';

// Each test uses fresh random ids instead of truncating, so rows from other test runs
// against the same database can't collide with these.

let dim: number;
let query: number[];

beforeAll(async () => {
  dim = (await getEmbeddingConfig())!.dim;
  query = vec({ 0: 1 });
});

afterAll(closeConnections);

function vec(weights: Record<number, number>): number[] {
  return Array.from({ length: dim }, (_, i) => weights[i] ?? 0);
}

function chunk(ordinal: number, text: string, embedding: number[], page = 1): EmbeddedChunk {
  return { page, isTable: false, ordinal, text, embedding };
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${id}, 'search-test')`);
  return id;
}

function newVersionFields() {
  const id = randomUUID();
  return { id, filename: 'a.txt', mime: 'text/plain', sizeBytes: 1, storagePath: `u/${id}` };
}

async function readyVersion(userId: string, versionId: string, chunks: EmbeddedChunk[]) {
  await saveChunks(userId, versionId, chunks);
  await setVersionStatus(userId, versionId, 'processing');
  await setVersionStatus(userId, versionId, 'ready');
}

async function activeDocument(userId: string, title: string, chunks: EmbeddedChunk[]) {
  const { document, version } = await createDocumentWithVersion(userId, {
    title,
    version: newVersionFields(),
  });
  await readyVersion(userId, version.id, chunks);
  expect(await activateVersion(userId, document.id, version.id)).toBe(true);
  return { documentId: document.id, versionId: version.id };
}

describe('searchChunks', () => {
  it('returns the closest chunks first with score = 1 - cosine distance', async () => {
    const userId = await newUser();
    const { documentId, versionId } = await activeDocument(userId, 'Bikes', [
      chunk(0, 'orthogonal', vec({ 1: 1 })),
      chunk(1, 'exact', vec({ 0: 2 }), 3),
      chunk(2, 'halfway', vec({ 0: 1, 1: 1 })),
    ]);

    const hits = await searchChunks(userId, query, 'ignored', 10);

    expect(hits.map((hit) => hit.text)).toEqual(['exact', 'halfway', 'orthogonal']);
    expect(hits.map((hit) => hit.score)).toEqual([
      expect.closeTo(1, 5),
      expect.closeTo(Math.SQRT1_2, 5),
      expect.closeTo(0, 5),
    ]);
    expect(hits[0]).toEqual({
      chunkId: expect.any(String),
      documentId,
      documentTitle: 'Bikes',
      versionId,
      versionNo: 1,
      page: 3,
      isTable: false,
      text: 'exact',
      score: expect.closeTo(1, 5),
    });
  });

  it('returns at most limit hits', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'a', vec({ 0: 1 })),
      chunk(1, 'b', vec({ 0: 1, 1: 1 })),
      chunk(2, 'c', vec({ 1: 1 })),
    ]);

    expect((await searchChunks(userId, query, '', 2)).map((hit) => hit.text)).toEqual(['a', 'b']);
  });

  it('ignores queryText', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'chain lube', vec({ 1: 1 })),
      chunk(1, 'tyre pressure', vec({ 0: 1 })),
    ]);

    const hits = await searchChunks(userId, query, 'chain lube', 1);

    expect(hits.map((hit) => hit.text)).toEqual(['tyre pressure']);
  });

  it('never returns chunks of an inactive version', async () => {
    const userId = await newUser();
    const { documentId, versionId: oldVersionId } = await activeDocument(userId, 'Doc', [
      chunk(0, 'old version', vec({ 0: 1 })),
    ]);
    const newer = await createVersion(userId, { documentId, ...newVersionFields() });
    await readyVersion(userId, newer!.id, [chunk(0, 'new version', vec({ 1: 1 }))]);
    const pending = await createVersion(userId, { documentId, ...newVersionFields() });
    await saveChunks(userId, pending!.id, [chunk(0, 'unactivated version', vec({ 0: 1 }))]);

    expect((await searchChunks(userId, query, '', 10)).map((hit) => hit.text)).toEqual([
      'old version',
    ]);

    expect(await activateVersion(userId, documentId, newer!.id)).toBe(true);
    const hits = await searchChunks(userId, query, '', 10);
    expect(hits.map((hit) => [hit.text, hit.versionId, hit.versionNo])).toEqual([
      ['new version', newer!.id, 2],
    ]);
    expect(hits.map((hit) => hit.versionId)).not.toContain(oldVersionId);
  });

  it('never returns chunks of a document with no active version yet', async () => {
    const userId = await newUser();
    const { version } = await createDocumentWithVersion(userId, {
      title: 'Processing',
      version: newVersionFields(),
    });
    await readyVersion(userId, version.id, [chunk(0, 'not active yet', vec({ 0: 1 }))]);

    expect(await searchChunks(userId, query, '', 10)).toEqual([]);
  });

  it('never returns chunks of a disabled document', async () => {
    const userId = await newUser();
    const { documentId } = await activeDocument(userId, 'Disabled', [
      chunk(0, 'disabled', vec({ 0: 1 })),
    ]);
    await activeDocument(userId, 'Enabled', [chunk(0, 'enabled', vec({ 1: 1 }))]);
    await ownerDb().execute(sql`update documents set state = 'disabled' where id = ${documentId}`);

    expect((await searchChunks(userId, query, '', 10)).map((hit) => hit.text)).toEqual([
      'enabled',
    ]);
  });

  it("never returns another user's chunks", async () => {
    const userId = await newUser();
    const otherId = await newUser();
    await activeDocument(otherId, 'Theirs', [chunk(0, 'theirs', vec({ 0: 1 }))]);
    await activeDocument(userId, 'Mine', [chunk(0, 'mine', vec({ 1: 1 }))]);

    expect((await searchChunks(userId, query, '', 10)).map((hit) => hit.text)).toEqual(['mine']);
  });

  it('returns nothing for a user with no documents', async () => {
    expect(await searchChunks(await newUser(), query, '', 10)).toEqual([]);
  });
});
