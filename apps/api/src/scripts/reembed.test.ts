import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createChunker,
  FakeEmbedder,
  FakeParser,
  LocalFileStore,
  loadConfig,
  processVersion,
  type ParsedPage,
} from '@askmydoc/core';
import {
  activateVersion,
  closeConnections,
  getVersion,
  reembed,
  saveChunks,
  savePages,
  setVersionStatus,
} from '@askmydoc/db';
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
  {
    page: 4,
    markdown: [
      '## Service costs',
      '',
      'What each service cost, in euros:',
      '',
      '| Service | Cost |',
      '| --- | --- |',
      '| Chain and gears | 74.90 |',
      '| Brakes | 32.50 |',
      '',
      'Prices include parts.',
    ].join('\n'),
  },
];

// The pipeline stores the pages and chunks, so reembed is compared with what an upload makes.
async function processedVersion(embedder: FakeEmbedder): Promise<string> {
  const userId = randomUUID();
  const documentId = randomUUID();
  const versionId = randomUUID();
  const files = new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-reembed-')));
  const storagePath = await files.put(userId, versionId, Buffer.from('bikes'));
  await db().execute(sql`insert into users (id, login) values (${userId}, ${`fake-${userId}`})`);
  await db().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Bikes')`,
  );
  await db().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path)
    values (${versionId}, ${documentId}, ${userId}, 1, 'bikes.md', 'text/markdown', 5,
      ${storagePath})`);
  await processVersion(
    {
      getVersion,
      setVersionStatus,
      savePages,
      saveChunks,
      activateVersion,
      parser: new FakeParser(pages),
      embedder,
      files,
    },
    { kind: 'process_version', userId, versionId },
  );
  return versionId;
}

async function storedChunks(versionId: string) {
  const rows = await db().execute<{
    page: number;
    is_table: boolean;
    ordinal: number;
    text: string;
  }>(
    sql`select page, is_table, ordinal, text from chunks where version_id = ${versionId}
        order by ordinal`,
  );
  return rows.map((r) => ({ page: r.page, isTable: r.is_table, ordinal: r.ordinal, text: r.text }));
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

  it('stores the same chunks the pipeline stored from the same version_pages, tables too', async () => {
    const embedder = new FakeEmbedder(preset.embedDim);
    const versionId = await processedVersion(embedder);
    const fromPipeline = await storedChunks(versionId);
    expect(fromPipeline).toEqual(createChunker().chunk(pages));
    expect(fromPipeline.some((c) => c.isTable)).toBe(true);

    await reembed({ ...reembedDeps(preset), embedder });

    expect(await storedChunks(versionId)).toEqual(fromPipeline);
  });
});
