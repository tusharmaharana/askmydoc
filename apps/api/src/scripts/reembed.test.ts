import { randomUUID } from 'node:crypto';
import { createChunker, FakeEmbedder, loadConfig, type ParsedPage } from '@askmydoc/core';
import { closeConnections, reembed } from '@askmydoc/db';
import { ownerDb, truncateUserData } from '@askmydoc/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv } from '../test-deps';
import { reembedDeps } from './reembed';

const { preset } = loadConfig(testEnv);
const db = () => ownerDb();

const sentence = 'The chain needs oil every few hundred kilometres, more often in the rain. ';
const pages: ParsedPage[] = [
  { page: 1, markdown: sentence.repeat(120) },
  { page: 2, markdown: 'A short second page.' },
  { page: 3, markdown: `${sentence.repeat(30)}\n\n${sentence.repeat(30)}` },
];

async function seedReadyVersion(): Promise<string> {
  const userId = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  await db().execute(sql`insert into users (id, login) values (${userId}, ${`fake-${userId}`})`);
  await db().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Bikes')`,
  );
  await db().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${versionId}, ${documentId}, ${userId}, 1, 'bikes.txt', 'text/plain', 1, 'x', 'ready')`);
  for (const { page, markdown } of pages) {
    await db().execute(sql`
      insert into version_pages (version_id, user_id, page, markdown)
      values (${versionId}, ${userId}, ${page}, ${markdown})`);
  }
  return versionId;
}

describe('reembed script', () => {
  let savedConfig: { provider: string; model: string; dim: number };

  beforeEach(async () => {
    await truncateUserData();
    const [row] = await db().execute<typeof savedConfig>(
      sql`select provider, model, dim from embedding_config`,
    );
    savedConfig = row!;
  });

  afterEach(async () => {
    await truncateUserData();
    await db().execute(sql`update embedding_config set provider = ${savedConfig.provider},
      model = ${savedConfig.model}, dim = ${savedConfig.dim}`);
  });

  afterAll(closeConnections);

  it('chunks with the shared factory, not one chunk per page', () => {
    const { chunker } = reembedDeps(preset);
    const drafts = chunker.chunk(pages);
    expect(drafts).toEqual(createChunker().chunk(pages));
    expect(drafts.length).toBeGreaterThan(pages.length);
  });

  it('stores the same chunks the pipeline chunker makes from the same version_pages', async () => {
    const versionId = await seedReadyVersion();
    const embedder = new FakeEmbedder(preset.embedDim);

    await reembed({ ...reembedDeps(preset), embedder });

    const rows = await db().execute<{
      page: number;
      is_table: boolean;
      ordinal: number;
      text: string;
    }>(
      sql`select page, is_table, ordinal, text from chunks where version_id = ${versionId}
          order by ordinal`,
    );
    const stored = rows.map((r) => ({
      page: r.page,
      isTable: r.is_table,
      ordinal: r.ordinal,
      text: r.text,
    }));
    expect(stored).toEqual(createChunker().chunk(pages));
  });
});
