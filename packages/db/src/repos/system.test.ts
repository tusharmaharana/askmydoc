import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from '../connection';
import { truncateUserData } from '../test-support';
import {
  findUnfinishedVersions,
  getEmbeddingConfig,
  hasEmbeddingColumn,
  hasEmbeddingConfigTable,
  setEmbeddingConfig,
} from './system';

const qwenConfig = { provider: 'qwen-local', model: 'qwen3-embedding:0.6b', dim: 1024 };

async function userWithVersions(statuses: string[]) {
  const userId = randomUUID();
  const documentId = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${userId}, 'x')`);
  await ownerDb().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Doc')`,
  );
  const versions: Record<string, string> = {};
  for (const [i, status] of statuses.entries()) {
    const id = randomUUID();
    await ownerDb().execute(sql`
      insert into document_versions
        (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
      values (${id}, ${documentId}, ${userId}, ${i + 1}, 'a.txt', 'text/plain', 1, 'x', ${status})`);
    versions[status] = id;
  }
  return { userId, versions };
}

afterAll(closeConnections);

describe('findUnfinishedVersions', () => {
  beforeEach(truncateUserData);

  it('returns pending and processing versions of every user, nothing else', async () => {
    const statuses = ['pending', 'processing', 'ready', 'failed'];
    const alice = await userWithVersions(statuses);
    const bob = await userWithVersions(statuses);

    const unfinished = await findUnfinishedVersions();

    expect(unfinished).toHaveLength(4);
    expect(unfinished).toEqual(
      expect.arrayContaining(
        [alice, bob].flatMap(({ userId, versions }) => [
          { userId, versionId: versions.pending },
          { userId, versionId: versions.processing },
        ]),
      ),
    );
  });

  it('returns an empty list when nothing is unfinished', async () => {
    await userWithVersions(['ready']);
    expect(await findUnfinishedVersions()).toEqual([]);
  });
});

describe('embedding config', () => {
  afterEach(() => setEmbeddingConfig(qwenConfig));

  it('reads the single embedding_config row', async () => {
    expect(await getEmbeddingConfig()).toEqual(qwenConfig);
  });

  it('replaces the existing row', async () => {
    const openai = { provider: 'openai', model: 'text-embedding-3-small', dim: 1536 };
    await setEmbeddingConfig(openai);
    expect(await getEmbeddingConfig()).toEqual(openai);
    expect(await ownerDb().execute(sql`select * from embedding_config`)).toHaveLength(1);
  });

  it('inserts the row when there is none, and reads null before that', async () => {
    await ownerDb().execute(sql`delete from embedding_config`);
    expect(await getEmbeddingConfig()).toBeNull();
    await setEmbeddingConfig(qwenConfig);
    expect(await getEmbeddingConfig()).toEqual(qwenConfig);
  });
});

describe('hasEmbeddingColumn', () => {
  it('is true on the migrated database', async () => {
    expect(await hasEmbeddingColumn()).toBe(true);
  });

  it('is false without chunks.embedding', async () => {
    const rollback = new Error('rollback');
    await expect(
      ownerDb().transaction(async (tx) => {
        await tx.execute(sql`alter table chunks drop column embedding`);
        expect(await hasEmbeddingColumn(tx)).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await hasEmbeddingColumn()).toBe(true);
  });
});

describe('hasEmbeddingConfigTable', () => {
  it('is true on the migrated database', async () => {
    expect(await hasEmbeddingConfigTable()).toBe(true);
  });

  it('is false before migrate has created embedding_config', async () => {
    const rollback = new Error('rollback');
    await expect(
      ownerDb().transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '1s'`);
        await tx.execute(sql`drop table embedding_config`);
        expect(await hasEmbeddingConfigTable(tx)).toBe(false);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await hasEmbeddingConfigTable()).toBe(true);
  });
});
