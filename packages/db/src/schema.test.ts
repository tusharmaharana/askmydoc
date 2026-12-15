import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { loadConfig } from '@askmydoc/core';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeConnections, ownerDb } from './connection';
import { migrate } from './migrate';
import { truncateUserData } from './test-support';

const qwen = loadConfig({
  MODEL_PROVIDER: 'qwen-local',
  OLLAMA_BASE_URL: 'http://unused/v1',
}).preset;
const openai = loadConfig({ MODEL_PROVIDER: 'openai', OPENAI_API_KEY: 'unused' }).preset;

const userDataTables = ['documents', 'document_versions', 'version_pages', 'chunks'];
const globalTables = ['users', 'sessions', 'embedding_config'];

const db = () => ownerDb();

// Drizzle wraps driver errors; the Postgres error (with its SQLSTATE) is on `cause`.
async function postgresError(query: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await query;
  } catch (error) {
    const cause = (error instanceof Error && error.cause) || error;
    return cause as { code: string; message: string };
  }
  throw new Error('expected the query to fail');
}

async function createUser(): Promise<string> {
  const id = randomUUID();
  await db().execute(sql`insert into users (id, login) values (${id}, ${`fake-${id}`})`);
  return id;
}

async function createDocument(userId: string): Promise<string> {
  const id = randomUUID();
  await db().execute(
    sql`insert into documents (id, user_id, title) values (${id}, ${userId}, 'Doc')`,
  );
  return id;
}

async function createVersion(userId: string, documentId: string, versionNo = 1): Promise<string> {
  const id = randomUUID();
  await db().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path)
    values (${id}, ${documentId}, ${userId}, ${versionNo}, 'a.txt', 'text/plain', 3, 'x')`);
  return id;
}

async function activate(documentId: string, versionId: string): Promise<void> {
  await db().execute(
    sql`update documents set active_version_id = ${versionId} where id = ${documentId}`,
  );
}

async function activeVersion(documentId: string): Promise<string | null> {
  const [row] = await db().execute<{ active_version_id: string | null }>(
    sql`select active_version_id from documents where id = ${documentId}`,
  );
  return row!.active_version_id;
}

async function addPageAndChunk(userId: string, versionId: string): Promise<void> {
  await db().execute(sql`
    insert into version_pages (version_id, user_id, page, markdown)
    values (${versionId}, ${userId}, 1, 'hello')`);
  await db().execute(sql`
    insert into chunks (version_id, user_id, page, is_table, ordinal, text)
    values (${versionId}, ${userId}, 1, false, 0, 'hello world')`);
}

async function count(table: string, column: string, id: string): Promise<number> {
  const [row] = await db().execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${id}`,
  );
  return row!.n;
}

async function embeddingConfig() {
  return db().execute(sql`select provider, model, dim from embedding_config`);
}

async function embeddingColumnType(): Promise<string> {
  const [row] = await db().execute<{ type: string }>(sql`
    select format_type(atttypid, atttypmod) as type from pg_attribute
    where attrelid = 'chunks'::regclass and attname = 'embedding'`);
  return row!.type;
}

afterAll(closeConnections);

describe('migrate', () => {
  it('migrates an empty database and is idempotent', async () => {
    await db().execute(sql`
      drop table if exists chunks, version_pages, document_versions, documents, sessions, users,
        embedding_config, schema_migrations cascade`);
    await db().execute(sql`drop function if exists reject_active_version_delete cascade`);

    await migrate(db(), qwen);
    const tables = await db().execute<{ table_name: string }>(sql`
      select table_name from information_schema.tables where table_schema = 'public'`);
    expect(tables.map((t) => t.table_name)).toEqual(
      expect.arrayContaining([...userDataTables, ...globalTables]),
    );
    const applied = await db().execute(sql`select * from schema_migrations`);

    await migrate(db(), qwen);
    expect(await db().execute(sql`select * from schema_migrations`)).toEqual(applied);
    expect(await embeddingConfig()).toHaveLength(1);
  });

  it('sizes the embedding column and records embedding_config from the qwen-local preset', async () => {
    expect(await embeddingColumnType()).toBe('vector(1024)');
    expect(await embeddingConfig()).toEqual([
      { provider: 'qwen-local', model: 'qwen3-embedding:0.6b', dim: 1024 },
    ]);
  });

  it('never changes an existing embedding_config, even for another preset', async () => {
    await migrate(db(), openai);
    expect(await embeddingConfig()).toEqual([
      { provider: 'qwen-local', model: 'qwen3-embedding:0.6b', dim: 1024 },
    ]);
    expect(await embeddingColumnType()).toBe('vector(1024)');
  });

  it('does not record embedding_config when the embedding column predates this run', async () => {
    await db().execute(sql`delete from embedding_config`);
    try {
      // The 1024-dim column came from an earlier run; recording openai (1536) would lie.
      await migrate(db(), openai);
      expect(await embeddingConfig()).toEqual([]);
    } finally {
      await db().execute(sql`
        insert into embedding_config (provider, model, dim)
        values ('qwen-local', 'qwen3-embedding:0.6b', 1024)`);
    }
  });

  it('indexes embedding (HNSW, cosine), tsv (GIN) and user_id on every table', async () => {
    const indexes = await db().execute<{ tablename: string; indexdef: string }>(sql`
      select tablename, indexdef from pg_indexes where schemaname = 'public'`);
    const defs = indexes.map((i) => i.indexdef);
    expect(defs).toContainEqual(
      expect.stringMatching(/USING hnsw \(embedding vector_cosine_ops\)/),
    );
    expect(defs).toContainEqual(expect.stringMatching(/ON public\.chunks USING gin \(tsv\)/));
    for (const table of [...userDataTables, 'sessions']) {
      expect(defs).toContainEqual(
        expect.stringMatching(new RegExp(`ON public\\.${table} USING btree \\(user_id\\)$`)),
      );
    }
  });
});

describe('schema constraints', () => {
  beforeEach(truncateUserData);

  it('rejects a user with both a GitHub id and a password sign-in', async () => {
    const error = await postgresError(
      db().execute(
        sql`insert into users (github_id, login, email, password_hash)
            values (7, 'ann', 'ann@example.com', 'hash')`,
      ),
    );
    expect(error.code).toBe('23514');
  });

  it('rejects an email without a password hash', async () => {
    const error = await postgresError(
      db().execute(sql`insert into users (login, email) values ('ann', 'ann@example.com')`),
    );
    expect(error.code).toBe('23514');
  });

  it('accepts a user with no sign-in method (fake auth)', async () => {
    await db().execute(sql`insert into users (login) values ('fake')`);
    expect(await count('users', 'login', 'fake')).toBe(1);
  });

  it('generates tsv from the chunk text', async () => {
    const userId = await createUser();
    const versionId = await createVersion(userId, await createDocument(userId));
    await addPageAndChunk(userId, versionId);
    const [row] = await db().execute<{ tsv: string }>(sql`select tsv::text from chunks`);
    expect(row!.tsv).toBe(`'hello':1 'world':2`);
  });

  it('rejects deleting the active version and allows deleting an inactive one', async () => {
    const userId = await createUser();
    const documentId = await createDocument(userId);
    const active = await createVersion(userId, documentId, 1);
    const inactive = await createVersion(userId, documentId, 2);
    await activate(documentId, active);

    const error = await postgresError(
      db().execute(sql`delete from document_versions where id = ${active}`),
    );
    expect(error.message).toMatch(/active version/);
    expect(await count('document_versions', 'id', active)).toBe(1);

    await db().execute(sql`delete from document_versions where id = ${inactive}`);
    expect(await count('document_versions', 'id', inactive)).toBe(0);
  });

  it('deletes versions, pages and chunks with their document', async () => {
    const userId = await createUser();
    const documentId = await createDocument(userId);
    const versionId = await createVersion(userId, documentId);
    await addPageAndChunk(userId, versionId);
    await activate(documentId, versionId);

    await db().execute(sql`delete from documents where id = ${documentId}`);

    expect(await count('document_versions', 'document_id', documentId)).toBe(0);
    expect(await count('version_pages', 'version_id', versionId)).toBe(0);
    expect(await count('chunks', 'version_id', versionId)).toBe(0);
  });

  it('rejects a duplicate (document_id, version_no)', async () => {
    const userId = await createUser();
    const documentId = await createDocument(userId);
    await createVersion(userId, documentId, 1);
    expect((await postgresError(createVersion(userId, documentId, 1))).code).toBe('23505');
  });

  it("rejects pages, chunks and active versions that point at another user's version", async () => {
    const alice = await createUser();
    const bob = await createUser();
    const aliceVersion = await createVersion(alice, await createDocument(alice));
    const bobDocument = await createDocument(bob);

    const page = postgresError(
      db().execute(sql`
        insert into version_pages (version_id, user_id, page, markdown)
        values (${aliceVersion}, ${bob}, 1, 'x')`),
    );
    const chunk = postgresError(
      db().execute(sql`
        insert into chunks (version_id, user_id, page, is_table, ordinal, text)
        values (${aliceVersion}, ${bob}, 1, false, 0, 'x')`),
    );
    const version = postgresError(createVersion(bob, await createDocument(alice), 1));
    const active = postgresError(activate(bobDocument, aliceVersion));

    for (const error of await Promise.all([page, chunk, version, active])) {
      expect(error.code).toBe('23503');
    }
  });

  it("rejects an active version that belongs to another of the user's documents", async () => {
    const userId = await createUser();
    const documentA = await createDocument(userId);
    const documentB = await createDocument(userId);
    const versionA = await createVersion(userId, documentA);
    const versionB = await createVersion(userId, documentB);

    expect((await postgresError(activate(documentA, versionB))).code).toBe('23503');
    await activate(documentA, versionA);
    expect(await activeVersion(documentA)).toBe(versionA);
  });

  it("leaves a document alone when another of the user's documents is deleted", async () => {
    const userId = await createUser();
    const documentA = await createDocument(userId);
    const documentB = await createDocument(userId);
    const versionA = await createVersion(userId, documentA);
    await activate(documentA, versionA);
    await activate(documentB, await createVersion(userId, documentB));

    await db().execute(sql`delete from documents where id = ${documentB}`);

    expect(await activeVersion(documentA)).toBe(versionA);
    expect(await count('document_versions', 'id', versionA)).toBe(1);
  });

  it('keys the active version on (active_version_id, id, user_id)', async () => {
    const [row] = await db().execute<{ def: string }>(sql`
      select pg_get_constraintdef(oid) as def from pg_constraint
      where conname = 'documents_active_version_fk'`);
    expect(row!.def).toBe(
      'FOREIGN KEY (active_version_id, id, user_id) ' +
        'REFERENCES document_versions(id, document_id, user_id) ' +
        'ON DELETE SET NULL (active_version_id)',
    );
  });

  it('sets only active_version_id to null when the active version row is deleted', async () => {
    const userId = await createUser();
    const documentId = await createDocument(userId);
    const versionId = await createVersion(userId, documentId);
    await activate(documentId, versionId);

    // The trigger normally blocks this delete; disabling it inside a rolled-back
    // transaction isolates the foreign key's on delete action.
    const rollback = new Error('rollback');
    const result = await db()
      .transaction(async (tx) => {
        await tx.execute(sql`alter table document_versions disable trigger user`);
        await tx.execute(sql`delete from document_versions where id = ${versionId}`);
        const [row] = await tx.execute<{ user_id: string; active_version_id: string | null }>(
          sql`select user_id, active_version_id from documents where id = ${documentId}`,
        );
        throw Object.assign(rollback, { row });
      })
      .catch((error: unknown) =>
        error === rollback ? (rollback as Error & { row: unknown }).row : Promise.reject(error),
      );

    expect(result).toEqual({ user_id: userId, active_version_id: null });
  });

  it('rejects user-data rows whose user_id has no users row', async () => {
    const error = await postgresError(createDocument(randomUUID()));
    expect(error.code).toBe('23503');
  });

  it('truncateUserData clears users and sessions but keeps embedding_config', async () => {
    const userId = await createUser();
    await db().execute(sql`
      insert into sessions (id, user_id, expires_at) values ('abc', ${userId}, now())`);
    await createDocument(userId);
    await truncateUserData();
    for (const table of [...userDataTables, 'users', 'sessions']) {
      const [row] = await db().execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier(table)}`,
      );
      expect(row!.n).toBe(0);
    }
    expect(await embeddingConfig()).toHaveLength(1);
  });
});

describe('grants', () => {
  it('gives app_user select, insert, update and delete on user-data tables only', async () => {
    const grants = await db().execute<{ table_name: string; privilege_type: string }>(sql`
      select table_name, privilege_type from information_schema.role_table_grants
      where grantee = 'app_user' and table_schema = 'public'`);
    for (const table of globalTables) {
      expect(grants.filter((g) => g.table_name === table)).toEqual([]);
    }
    for (const table of userDataTables) {
      const privileges = grants.filter((g) => g.table_name === table).map((g) => g.privilege_type);
      expect(privileges.sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    }
  });
});
