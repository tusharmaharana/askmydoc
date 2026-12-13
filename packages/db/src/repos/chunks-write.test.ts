import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { saveChunks, savePages, type EmbeddedChunk } from './chunks-write';
import { createDocumentWithVersion } from './documents';
import { getEmbeddingConfig } from './system';

// Each test uses fresh random ids instead of truncating, so rows from other test runs
// against the same database can't collide with these.

let dim: number;

beforeAll(async () => {
  dim = (await getEmbeddingConfig())!.dim;
});

afterAll(closeConnections);

async function newUser(): Promise<string> {
  const id = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${id}, 'chunks-write-test')`);
  return id;
}

async function newVersion(userId: string): Promise<string> {
  const id = randomUUID();
  const { version } = await createDocumentWithVersion(userId, {
    title: 'Doc',
    version: { id, filename: 'a.txt', mime: 'text/plain', sizeBytes: 1, storagePath: `u/${id}` },
  });
  return version.id;
}

function chunk(ordinal: number, text: string, length = dim): EmbeddedChunk {
  return {
    page: 1,
    isTable: false,
    ordinal,
    text,
    embedding: Array.from({ length }, (_, i) => (i === ordinal % length ? 1 : 0)),
  };
}

async function storedPages(versionId: string) {
  return ownerDb().execute<{ user_id: string; page: number; markdown: string }>(
    sql`select user_id, page, markdown from version_pages where version_id = ${versionId} order by page`,
  );
}

async function storedChunks(versionId: string) {
  return ownerDb().execute<{ user_id: string; ordinal: number; text: string; dims: number }>(
    sql`select user_id, ordinal, text, vector_dims(embedding) as dims from chunks
        where version_id = ${versionId} order by ordinal`,
  );
}

describe('savePages', () => {
  it("stores the version's pages under the user", async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);

    await savePages(userId, versionId, [
      { page: 1, markdown: 'one' },
      { page: 2, markdown: 'two' },
    ]);

    expect(await storedPages(versionId)).toEqual([
      { user_id: userId, page: 1, markdown: 'one' },
      { user_id: userId, page: 2, markdown: 'two' },
    ]);
  });

  it('replaces the pages a re-run would duplicate', async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);
    await savePages(userId, versionId, [
      { page: 1, markdown: 'old one' },
      { page: 2, markdown: 'old two' },
    ]);

    await savePages(userId, versionId, [{ page: 1, markdown: 'new one' }]);

    expect(await storedPages(versionId)).toEqual([
      { user_id: userId, page: 1, markdown: 'new one' },
    ]);
  });

  it("writes nothing for a missing version or another user's version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const versionId = await newVersion(alice);
    await savePages(alice, versionId, [{ page: 1, markdown: 'alice' }]);

    await expect(savePages(bob, versionId, [{ page: 1, markdown: 'bob' }])).resolves.toBe(
      undefined,
    );
    await expect(savePages(bob, randomUUID(), [{ page: 1, markdown: 'bob' }])).resolves.toBe(
      undefined,
    );

    expect(await storedPages(versionId)).toEqual([{ user_id: alice, page: 1, markdown: 'alice' }]);
  });
});

describe('saveChunks', () => {
  it("stores the version's chunks with their embeddings", async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);

    await saveChunks(userId, versionId, [chunk(0, 'first'), chunk(1, 'second')]);

    expect(await storedChunks(versionId)).toEqual([
      { user_id: userId, ordinal: 0, text: 'first', dims: dim },
      { user_id: userId, ordinal: 1, text: 'second', dims: dim },
    ]);
  });

  it('replaces the chunks a re-run would duplicate', async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);
    await saveChunks(userId, versionId, [chunk(0, 'a'), chunk(1, 'b')]);

    await saveChunks(userId, versionId, [chunk(0, 'a'), chunk(1, 'b')]);

    expect(await storedChunks(versionId)).toHaveLength(2);
  });

  it('rejects an embedding whose length is not embedding_config.dim, keeping the old chunks', async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);
    await saveChunks(userId, versionId, [chunk(0, 'kept')]);

    await expect(
      saveChunks(userId, versionId, [chunk(0, 'ok'), chunk(1, 'secret text', dim - 1)]),
    ).rejects.toThrow(`embedding has ${dim - 1} dimensions; embedding_config.dim is ${dim}`);

    expect(await storedChunks(versionId)).toEqual([
      { user_id: userId, ordinal: 0, text: 'kept', dims: dim },
    ]);
  });

  it("writes nothing for a missing version or another user's version", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const versionId = await newVersion(alice);
    await saveChunks(alice, versionId, [chunk(0, 'alice')]);

    await expect(saveChunks(bob, versionId, [chunk(0, 'bob')])).resolves.toBe(undefined);
    await expect(saveChunks(bob, randomUUID(), [chunk(0, 'bob')])).resolves.toBe(undefined);

    expect(await storedChunks(versionId)).toEqual([
      { user_id: alice, ordinal: 0, text: 'alice', dims: dim },
    ]);
  });

  it('stores chunks across several insert batches', async () => {
    const userId = await newUser();
    const versionId = await newVersion(userId);
    const many = Array.from({ length: 1200 }, (_, i) => chunk(i, `chunk ${i}`));

    await saveChunks(userId, versionId, many);

    expect(await storedChunks(versionId)).toHaveLength(1200);
  });
});
