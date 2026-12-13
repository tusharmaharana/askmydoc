import { randomUUID } from 'node:crypto';
import { FakeChunker, FakeEmbedder, type Embedder } from '@askmydoc/core';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from './connection';
import { reembed } from './reembed';
import { getEmbeddingConfig, setEmbeddingConfig } from './repos/system';
import { truncateUserData } from './test-support';

const qwenConfig = { provider: 'qwen-local', model: 'qwen3-embedding:0.6b', dim: 1024 };
const db = () => ownerDb();

async function embeddingColumnType(): Promise<string> {
  const [row] = await db().execute<{ type: string }>(sql`
    select format_type(atttypid, atttypmod) as type from pg_attribute
    where attrelid = 'chunks'::regclass and attname = 'embedding'`);
  return row!.type;
}

async function embeddingIndexDef(): Promise<string | undefined> {
  const [row] = await db().execute<{ indexdef: string }>(sql`
    select indexdef from pg_indexes where indexname = 'chunks_embedding_idx'`);
  return row?.indexdef;
}

async function chunkRows() {
  return db().execute<{ version_id: string; ordinal: number; text: string; embedding: string }>(
    sql`select version_id, ordinal, text, embedding::text as embedding from chunks
        order by version_id, ordinal`,
  );
}

// Puts askmydoc_test back to what the global setup migrated, so later test files can
// keep writing 1024-dim vectors whatever happened here.
async function restoreQwenSchema(): Promise<void> {
  await truncateUserData();
  await db().transaction(async (tx) => {
    await tx.execute(sql`drop index if exists chunks_embedding_idx`);
    await tx.execute(sql`alter table chunks alter column embedding type vector(1024) using null`);
    await tx.execute(
      sql`create index chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops)`,
    );
    await setEmbeddingConfig(qwenConfig, tx);
  });
}

async function seedVersion(
  userId: string,
  status: string,
  pages: string[],
  oldEmbedder: Embedder,
): Promise<string> {
  const documentId = randomUUID();
  const versionId = randomUUID();
  await db().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Doc')`,
  );
  await db().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${versionId}, ${documentId}, ${userId}, 1, 'a.md', 'text/markdown', 1, 'x', ${status})`);
  const vectors = await oldEmbedder.embed(pages);
  for (const [i, markdown] of pages.entries()) {
    await db().execute(sql`
      insert into version_pages (version_id, user_id, page, markdown)
      values (${versionId}, ${userId}, ${i + 1}, ${markdown})`);
    // An old chunk deliberately unlike the page, so re-chunking is visible.
    await db().execute(sql`
      insert into chunks (version_id, user_id, page, ordinal, text, embedding)
      values (${versionId}, ${userId}, ${i + 1}, ${i}, ${`old ${i}`},
        ${JSON.stringify(vectors[i])}::vector)`);
  }
  return versionId;
}

async function seedUser(): Promise<string> {
  const id = randomUUID();
  await db().execute(sql`insert into users (id, login) values (${id}, ${`fake-${id}`})`);
  return id;
}

async function seed() {
  const old = new FakeEmbedder(1024);
  const alice = await seedUser();
  const bob = await seedUser();
  const aliceReady = await seedVersion(alice, 'ready', ['alpha page', 'beta page'], old);
  const bobReady = await seedVersion(bob, 'ready', ['gamma page'], old);
  await seedVersion(bob, 'failed', ['broken page'], old);
  return { aliceReady, bobReady };
}

class FailingEmbedder extends FakeEmbedder {
  private calls = 0;
  override async embed(texts: string[]): Promise<number[][]> {
    if (++this.calls > 1) throw new Error('embedding server fell over');
    return super.embed(texts);
  }
}

afterAll(closeConnections);

describe('reembed', () => {
  beforeEach(restoreQwenSchema);
  afterEach(restoreQwenSchema);

  it('rebuilds the column at the new size and re-embeds every ready version', async () => {
    const { aliceReady, bobReady } = await seed();
    const embedder = new FakeEmbedder(1536);

    const result = await reembed({
      ownerDb: db(),
      embedder,
      chunker: new FakeChunker(),
      provider: 'openai',
    });

    expect(result).toEqual({ versions: 2, chunks: 3 });
    expect(await embeddingColumnType()).toBe('vector(1536)');
    expect(await embeddingIndexDef()).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    expect(await getEmbeddingConfig()).toEqual({
      provider: 'openai',
      model: 'fake-embedder',
      dim: 1536,
    });
    const rows = await chunkRows();
    expect(rows.map(({ version_id, ordinal, text }) => ({ version_id, ordinal, text }))).toEqual(
      expect.arrayContaining([
        { version_id: aliceReady, ordinal: 0, text: 'alpha page' },
        { version_id: aliceReady, ordinal: 1, text: 'beta page' },
        { version_id: bobReady, ordinal: 0, text: 'gamma page' },
      ]),
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const vector = JSON.parse(row.embedding) as number[];
      expect(vector).toHaveLength(1536);
      const [expected] = await embedder.embed([row.text]);
      expect(vector).toEqual(expected!.map((x) => expect.closeTo(x, 6)));
    }
  });

  it('rolls back a failure mid-way, keeping the old size, index, config and embeddings', async () => {
    await seed();
    const before = await chunkRows();

    await expect(
      reembed({
        ownerDb: db(),
        embedder: new FailingEmbedder(1536),
        chunker: new FakeChunker(),
        provider: 'openai',
      }),
    ).rejects.toThrow('embedding server fell over');

    expect(await embeddingColumnType()).toBe('vector(1024)');
    expect(await embeddingIndexDef()).toBeDefined();
    expect(await getEmbeddingConfig()).toEqual(qwenConfig);
    expect(await chunkRows()).toEqual(before);
  });

  it('refuses while a version is processing, changing nothing', async () => {
    const user = await seedUser();
    await seed();
    await seedVersion(user, 'processing', ['delta page'], new FakeEmbedder(1024));
    const before = await chunkRows();

    await expect(
      reembed({
        ownerDb: db(),
        embedder: new FakeEmbedder(1536),
        chunker: new FakeChunker(),
        provider: 'openai',
      }),
    ).rejects.toThrow(/processing/);

    expect(await embeddingColumnType()).toBe('vector(1024)');
    expect(await getEmbeddingConfig()).toEqual(qwenConfig);
    expect(await chunkRows()).toEqual(before);
  });
});

// Runs after the describe above and its teardown: the shared test database is unchanged.
it('leaves askmydoc_test with vector(1024), its index and the qwen-local embedding_config', async () => {
  expect(await embeddingColumnType()).toBe('vector(1024)');
  expect(await embeddingIndexDef()).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
  expect(await getEmbeddingConfig()).toEqual(qwenConfig);
});
