import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, type EmbeddedChunk } from './chunks-write';
import { createDocumentWithVersion } from './documents';
import { truncateUserData } from '../test-support';
import { type Tx, withUser } from '../with-user';
import {
  SearchFailedError,
  searchChunks,
  searchKeywordCandidates,
  searchVectorCandidates,
} from './search';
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

function texts({ hits }: { hits: { text: string }[] }): string[] {
  return hits.map((hit) => hit.text);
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
  it('returns the closest chunks first with their similarity and a fused score', async () => {
    const userId = await newUser();
    const { documentId, versionId } = await activeDocument(userId, 'Bikes', [
      chunk(0, 'orthogonal', vec({ 1: 1 })),
      chunk(1, 'exact', vec({ 0: 2 }), 3),
      chunk(2, 'halfway', vec({ 0: 1, 1: 1 })),
    ]);

    const { hits, bestSimilarity } = await searchChunks(userId, query, 'unmatched', 10);

    expect(hits.map((hit) => hit.text)).toEqual(['exact', 'halfway', 'orthogonal']);
    expect(hits.map((hit) => hit.similarity)).toEqual([
      expect.closeTo(1, 5),
      expect.closeTo(Math.SQRT1_2, 5),
      expect.closeTo(0, 5),
    ]);
    expect(hits.map((hit) => hit.score)).toEqual([1 / 61, 1 / 62, 1 / 63]);
    expect(bestSimilarity).toBeCloseTo(1, 5);
    expect(hits[0]).toEqual({
      chunkId: expect.any(String),
      documentId,
      documentTitle: 'Bikes',
      versionId,
      versionNo: 1,
      page: 3,
      isTable: false,
      text: 'exact',
      similarity: expect.closeTo(1, 5),
      score: 1 / 61,
    });
  });

  it('returns at most limit hits', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'a', vec({ 0: 1 })),
      chunk(1, 'b', vec({ 0: 1, 1: 1 })),
      chunk(2, 'c', vec({ 1: 1 })),
    ]);

    expect(texts(await searchChunks(userId, query, '', 2))).toEqual(['a', 'b']);
  });

  it('returns a keyword-only match through fusion', async () => {
    const userId = await newUser();
    const close = Array.from({ length: 25 }, (_, i) =>
      chunk(i + 1, `close neighbour ${i}`, vec({ 0: 1, 1: i / 100 })),
    );
    await activeDocument(userId, 'Doc', [
      chunk(0, 'torque spec for M8 bolts', vec({ 5: 1 })),
      ...close,
    ]);

    const { hits } = await searchChunks(userId, query, 'M8 torque', 3);

    expect(hits.map((hit) => hit.text)).toContain('torque spec for M8 bolts');
    expect(hits.find((hit) => hit.text.startsWith('torque'))!.similarity).toBeCloseTo(0, 5);
  });

  it('ranks a chunk in both lists above one in a single list', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'tyre pressure', vec({ 0: 1 })),
      chunk(1, 'chain lube', vec({ 0: 1, 1: 1 })),
    ]);

    const { hits } = await searchChunks(userId, query, 'chain', 2);

    expect(hits.map((hit) => [hit.text, hit.score])).toEqual([
      ['chain lube', 1 / 62 + 1 / 61],
      ['tyre pressure', 1 / 61],
    ]);
  });

  it('breaks fusion ties by similarity then chunk id', async () => {
    const userId = await newUser();
    const { versionId } = await activeDocument(userId, 'Doc', [
      chunk(0, 'oil', vec({ 0: 1, 1: 1 })),
      chunk(1, 'oil chain', vec({ 0: 1, 1: 1 })),
    ]);
    // Identical vectors rank by chunk id, so giving the better keyword match the larger id
    // swaps the two chunks' ranks between the lists and their fused scores tie.
    const [smaller, larger] = [randomUUID(), randomUUID()].sort();
    await ownerDb().execute(sql`
      update chunks set id = case text when 'oil' then ${smaller}::uuid else ${larger}::uuid end
      where version_id = ${versionId}`);

    const first = await searchChunks(userId, query, 'oil chain', 5);
    const second = await searchChunks(userId, query, 'oil chain', 5);

    expect(first.hits.map((hit) => hit.chunkId)).toEqual([smaller, larger]);
    expect(first.hits[0]!.score).toBe(first.hits[1]!.score);
    expect(second).toEqual(first);
  });

  it('treats tsquery syntax as text', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [chunk(0, "o'neil said b is x", vec({ 0: 1 }))]);

    const { hits } = await searchChunks(userId, query, "a & b | !c :* ('x') o'neil \\ <->", 5);

    expect(texts({ hits })).toEqual(["o'neil said b is x"]);
  });

  it.each(['is it?', '???'])('gives vector-only results for %j', async (queryText) => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'is it here', vec({ 0: 1, 1: 1 })),
      chunk(1, 'closest', vec({ 0: 1 })),
    ]);

    const { hits } = await searchChunks(userId, query, queryText, 5);

    expect(hits.map((hit) => [hit.text, hit.score])).toEqual([
      ['closest', 1 / 61],
      ['is it here', 1 / 62],
    ]);
  });

  it('returns up to limit hits beyond 20', async () => {
    const userId = await newUser();
    await activeDocument(
      userId,
      'Doc',
      Array.from({ length: 30 }, (_, i) => chunk(i, `filler ${i}`, vec({ 0: 1, 1: i / 30 }))),
    );

    expect((await searchChunks(userId, query, 'unmatched', 30)).hits).toHaveLength(30);
  });

  it('reports bestSimilarity over the vector candidates', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'brakes', vec({ 0: 1, 1: 1 })),
      chunk(1, 'gears', vec({ 0: 1, 1: 3 })),
    ]);

    const { bestSimilarity } = await searchChunks(userId, query, 'gears', 1);

    expect(bestSimilarity).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('never returns a null-embedding chunk that matches on keywords', async () => {
    const userId = await newUser();
    const { versionId } = await activeDocument(userId, 'Doc', [
      chunk(0, 'broken chain', vec({ 0: 1 })),
    ]);
    await ownerDb().execute(
      sql`update chunks set embedding = null where version_id = ${versionId}`,
    );

    expect(await searchChunks(userId, query, 'chain', 5)).toEqual({
      hits: [],
      bestSimilarity: null,
    });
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

    expect(texts(await searchChunks(userId, query, '', 10))).toEqual(['old version']);

    expect(await activateVersion(userId, documentId, newer!.id)).toBe(true);
    const { hits } = await searchChunks(userId, query, '', 10);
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

    expect(texts(await searchChunks(userId, query, 'not active', 10))).toEqual([]);
  });

  it('never returns chunks of a disabled document', async () => {
    const userId = await newUser();
    const { documentId } = await activeDocument(userId, 'Disabled', [
      chunk(0, 'disabled', vec({ 0: 1 })),
    ]);
    await activeDocument(userId, 'Enabled', [chunk(0, 'enabled', vec({ 1: 1 }))]);
    await ownerDb().execute(sql`update documents set state = 'disabled' where id = ${documentId}`);

    expect(texts(await searchChunks(userId, query, '', 10))).toEqual(['enabled']);
  });

  it("never returns another user's chunks", async () => {
    const userId = await newUser();
    const otherId = await newUser();
    await activeDocument(otherId, 'Theirs', [chunk(0, 'theirs', vec({ 0: 1 }))]);
    await activeDocument(userId, 'Mine', [chunk(0, 'mine', vec({ 1: 1 }))]);

    expect(texts(await searchChunks(userId, query, '', 10))).toEqual(['mine']);
  });

  it('user with no documents gets no hits and null bestSimilarity', async () => {
    expect(await searchChunks(await newUser(), query, 'how do I oil the chain?', 10)).toEqual({
      hits: [],
      bestSimilarity: null,
    });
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

  it('searches a question containing NUL as if the NUL were absent', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'chain lube', vec({ 1: 1 })),
      chunk(1, 'tyre pressure', vec({ 0: 1 })),
    ]);

    const result = await searchChunks(userId, query, 'chain\u0000 lube', 2);

    expect(result).toEqual(await searchChunks(userId, query, 'chain lube', 2));
    expect(texts(result)).toContain('chain lube');
  });

  describe('when a query fails', () => {
    const SENTINEL = 'zebrasentinelword';
    const EMBEDDING_MARK = 0.987654321;

    function ownProperties(error: unknown): string {
      return JSON.stringify(error, Object.getOwnPropertyNames(error));
    }

    async function failure(run: () => Promise<unknown>): Promise<unknown> {
      return run().then(
        () => expect.fail('search should have failed'),
        (error: unknown) => error,
      );
    }

    function expectClean(error: unknown, embedding: number[]) {
      expect(error).toBeInstanceOf(SearchFailedError);
      const err = error as SearchFailedError;
      expect(err.cause).toBeUndefined();
      for (const text of [err.message, String(err.stack), ownProperties(err)]) {
        expect(text).not.toContain(SENTINEL);
        expect(text).not.toContain(JSON.stringify(embedding));
        expect(text).not.toContain(String(EMBEDDING_MARK));
      }
    }

    it('throws an error naming only the class and Postgres code, without the question', async () => {
      const userId = await newUser();
      await activeDocument(userId, 'Doc', [chunk(0, 'a', vec({ 0: 1 }))]);
      const embedding = vec({ 0: EMBEDDING_MARK, 1: 0.5 });
      // Over 1 MB of distinct lexemes makes to_tsvector exceed the tsvector size limit, so
      // the keyword query (the one that binds both the question and the embedding) fails.
      const words = Array.from({ length: 150_000 }, (_, i) => `w${i.toString(36)}x`);
      const question = `${SENTINEL} ${words.join(' ')}`;

      const error = await failure(() => searchChunks(userId, embedding, question, 5));

      expectClean(error, embedding);
      expect((error as Error).message).toBe('search failed: DrizzleQueryError (54000)');
    });

    it('throws a clean error when the embedding has the wrong length', async () => {
      const userId = await newUser();
      await activeDocument(userId, 'Doc', [chunk(0, 'a', vec({ 0: 1 }))]);
      const embedding = vec({ 0: EMBEDDING_MARK }).slice(0, -1);

      const error = await failure(() => searchChunks(userId, embedding, SENTINEL, 5));

      expectClean(error, embedding);
      expect((error as Error).message).toMatch(/^search failed: DrizzleQueryError \(\w{5}\)$/);
    });

    it('keeps input validation errors as RangeError', async () => {
      await expect(searchChunks(await newUser(), query, SENTINEL, 0)).rejects.toThrow(RangeError);
    });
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

describe('searchKeywordCandidates', () => {
  function keywordTexts(userId: string, queryText: string): Promise<string[]> {
    return withUser(userId, async (tx) =>
      (await searchKeywordCandidates(tx, userId, query, queryText, 20)).map((hit) => hit.text),
    );
  }

  it('matches any word', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'oil the chain', vec({ 0: 1 })),
      chunk(1, 'bike storage', vec({ 0: 1 })),
      chunk(2, 'kitchen rules', vec({ 0: 1 })),
    ]);

    expect(await keywordTexts(userId, 'how often should I oil the bike chain')).toEqual([
      'oil the chain',
      'bike storage',
    ]);
  });

  it('ranks two distinct words above one repeated word', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [
      chunk(0, 'chain chain chain chain', vec({ 0: 1 })),
      chunk(1, 'chain oil', vec({ 0: 1 })),
    ]);

    expect(await keywordTexts(userId, 'chain oil')).toEqual([
      'chain oil',
      'chain chain chain chain',
    ]);
  });

  it('reports each candidate similarity', async () => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [chunk(0, 'chain', vec({ 0: 1, 1: 1 }))]);

    const [candidate] = await withUser(userId, (tx) =>
      searchKeywordCandidates(tx, userId, query, 'chain', 5),
    );

    expect(candidate!.similarity).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it.each(['is it?', '???', ''])('yields no candidates for %j', async (queryText) => {
    const userId = await newUser();
    await activeDocument(userId, 'Doc', [chunk(0, 'is it here?', vec({ 0: 1 }))]);

    expect(await keywordTexts(userId, queryText)).toEqual([]);
  });

  it('keyword search respects scope', async () => {
    const userId = await newUser();
    const otherId = await newUser();
    const { documentId } = await activeDocument(userId, 'Mine', [
      chunk(0, 'torque active', vec({ 0: 1 })),
    ]);
    const inactive = await createVersion(userId, { documentId, ...newVersionFields() });
    await readyVersion(userId, inactive!.id, [chunk(0, 'torque inactive', vec({ 0: 1 }))]);
    const disabled = await activeDocument(userId, 'Disabled', [
      chunk(0, 'torque disabled', vec({ 0: 1 })),
    ]);
    await ownerDb().execute(
      sql`update documents set state = 'disabled' where id = ${disabled.documentId}`,
    );
    await activeDocument(otherId, 'Theirs', [chunk(0, 'torque theirs', vec({ 0: 1 }))]);

    expect(await keywordTexts(userId, 'torque')).toEqual(['torque active']);
  });

  it('never returns a chunk with a null embedding', async () => {
    const userId = await newUser();
    const { versionId } = await activeDocument(userId, 'Doc', [chunk(0, 'broken', vec({ 0: 1 }))]);
    await ownerDb().execute(
      sql`update chunks set embedding = null where version_id = ${versionId}`,
    );

    expect(await keywordTexts(userId, 'broken')).toEqual([]);
  });
});
