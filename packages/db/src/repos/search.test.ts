import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, type EmbeddedChunk } from './chunks-write';
import { createDocumentWithVersion } from './documents';
import { truncateUserData } from '../test-support';
import { type Tx, withUser } from '../with-user';
import { searchChunks, searchVectorCandidates } from './search';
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

    expect((await searchChunks(userId, query, '', 10)).map((hit) => hit.text)).toEqual(['enabled']);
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

  it.each([0, 51, 2.5])('rejects limit %s', async (limit) => {
    await expect(searchChunks(await newUser(), query, '', limit)).rejects.toThrow(RangeError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects a query embedding containing %s',
    async (bad) => {
      const embedding = vec({ 0: 1, 1: bad });
      await expect(searchChunks(await newUser(), embedding, '', 5)).rejects.toThrow(RangeError);
    },
  );

  it('rejects a query embedding of the wrong length', async () => {
    const userId = await newUser();
    // Postgres checks vector dimensions only when it compares against a row.
    await activeDocument(userId, 'Doc', [chunk(0, 'a', vec({ 0: 1 }))]);

    await expect(searchChunks(userId, query.slice(1), '', 5)).rejects.toThrow();
  });
});

describe('searchVectorCandidates', () => {
  // Wraps tx so the test can EXPLAIN the exact query searchVectorCandidates sent.
  function recordingTx(tx: Tx, statements: SQL[]): Tx {
    return new Proxy(tx, {
      get(target, property) {
        if (property === 'execute') {
          return (query: SQL) => {
            statements.push(query);
            return target.execute(query);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  it('returns in-scope chunks even when more than ef_search closer chunks are out of scope', async () => {
    // Truncating gives the HNSW index an empty graph. Chunks left by earlier runs at these
    // same positions are duplicates the graph links poorly, which can leave this run's
    // chunks unreachable or reachable, whatever the iterative scan setting.
    await truncateUserData();
    const userId = await newUser();
    const otherId = await newUser();
    // Out-of-scope chunks lie between the query and the in-scope chunk, so all 60 are closer
    // and stay linked to it in the graph. Exact duplicates of the query would not do: HNSW
    // links duplicates poorly, so a search reaches only a few of them and finds the in-scope
    // chunk within ef_search even without iterative scan.
    let placed = 0;
    const closer = (count: number) =>
      Array.from({ length: count }, (_, i) => {
        placed += 1;
        return chunk(i, `out of scope ${placed}`, vec({ 0: 1, 1: (0.2 * placed) / 61 }));
      });
    const { documentId } = await activeDocument(userId, 'Mine', [
      chunk(0, 'in scope', vec({ 0: 1, 1: 0.2 })),
    ]);
    const inactive = await createVersion(userId, { documentId, ...newVersionFields() });
    await readyVersion(userId, inactive!.id, closer(40));
    const disabled = await activeDocument(userId, 'Disabled', closer(10));
    await ownerDb().execute(
      sql`update documents set state = 'disabled' where id = ${disabled.documentId}`,
    );
    await activeDocument(otherId, 'Theirs', closer(10));

    const { hits, plan } = await withUser(userId, async (tx) => {
      // Rules out every plan but the HNSW index, so the test exercises its ef_search cut-off.
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_sort = off`);
      const statements: SQL[] = [];
      const hits = await searchVectorCandidates(recordingTx(tx, statements), userId, query, 5);
      const plan = await tx.execute(sql`explain ${statements.at(-1)!}`);
      return { hits, plan: JSON.stringify(plan) };
    });

    expect(plan).toContain('chunks_embedding_idx');
    expect(hits.map((hit) => hit.text)).toEqual(['in scope']);
  });

  it('returns vector candidates in distance order', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'fourth', vec({ 0: 1, 1: 1 })),
      chunk(1, 'first', vec({ 0: 1 })),
      chunk(2, 'fifth', vec({ 0: 1, 1: 2 })),
      chunk(3, 'third', vec({ 0: 1, 1: 0.5 })),
      chunk(4, 'second', vec({ 0: 1, 1: 0.2 })),
    ]);

    const candidates = await withUser(userId, (tx) => searchVectorCandidates(tx, userId, query, 5));

    expect(candidates.map((hit) => hit.text)).toEqual([
      'first',
      'second',
      'third',
      'fourth',
      'fifth',
    ]);
    const similarities = candidates.map((hit) => hit.similarity);
    expect(similarities[0]).toBeCloseTo(1, 5);
    expect(similarities).toEqual([...similarities].sort((a, b) => b - a));
  });

  it('never returns a chunk with a null embedding', async () => {
    const userId = await newUser();
    const { versionId } = await activeDocument(userId, 'Doc', [chunk(0, 'broken', vec({ 0: 1 }))]);
    await ownerDb().execute(
      sql`update chunks set embedding = null where version_id = ${versionId}`,
    );

    expect(await withUser(userId, (tx) => searchVectorCandidates(tx, userId, query, 5))).toEqual(
      [],
    );
  });
});
