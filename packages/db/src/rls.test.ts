import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { appDb, closeConnections, ownerDb } from './connection';
import { truncateUserData } from './test-support';
import { withUser } from './with-user';

const userDataTables = ['documents', 'document_versions', 'version_pages', 'chunks'] as const;

interface Seed {
  userId: string;
  documentId: string;
  activeVersionId: string;
  inactiveVersionId: string;
}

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

async function insertVersion(userId: string, documentId: string, versionNo: number) {
  const id = randomUUID();
  await ownerDb().execute(sql`
    insert into document_versions
      (id, document_id, user_id, version_no, filename, mime, size_bytes, storage_path, status)
    values (${id}, ${documentId}, ${userId}, ${versionNo}, 'a.txt', 'text/plain', 3, 'x', 'ready')`);
  await ownerDb().execute(sql`
    insert into version_pages (version_id, user_id, page, markdown)
    values (${id}, ${userId}, 1, 'hello')`);
  await ownerDb().execute(sql`
    insert into chunks (version_id, user_id, page, is_table, ordinal, text)
    values (${id}, ${userId}, 1, false, 0, 'hello world')`);
  return id;
}

/** One user with a document holding an active and an inactive version, each with a page and a chunk. */
async function seedUser(): Promise<Seed> {
  const userId = randomUUID();
  const documentId = randomUUID();
  await ownerDb().execute(sql`insert into users (id, login) values (${userId}, 'seed')`);
  await ownerDb().execute(
    sql`insert into documents (id, user_id, title) values (${documentId}, ${userId}, 'Doc')`,
  );
  const activeVersionId = await insertVersion(userId, documentId, 1);
  const inactiveVersionId = await insertVersion(userId, documentId, 2);
  await ownerDb().execute(
    sql`update documents set active_version_id = ${activeVersionId} where id = ${documentId}`,
  );
  return { userId, documentId, activeVersionId, inactiveVersionId };
}

async function ownerCount(table: string, column: string, id: string): Promise<number> {
  const [row] = await ownerDb().execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${id}`,
  );
  return row!.n;
}

let alice: Seed;
let bob: Seed;

beforeEach(async () => {
  await truncateUserData();
  alice = await seedUser();
  bob = await seedUser();
});

afterAll(closeConnections);

describe('row-level security', () => {
  it('is enabled on every user-data table with the nullif user_id policy', async () => {
    const tables = await ownerDb().execute<{ relname: string; relrowsecurity: boolean }>(sql`
      select relname, relrowsecurity from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r'`);
    const policies = await ownerDb().execute<{
      tablename: string;
      qual: string;
      with_check: string;
    }>(sql`select tablename, qual, with_check from pg_policies where schemaname = 'public'`);
    for (const table of userDataTables) {
      expect(tables.find((t) => t.relname === table)?.relrowsecurity).toBe(true);
      const policy = policies.filter((p) => p.tablename === table);
      expect(policy).toHaveLength(1);
      for (const expression of [policy[0]!.qual, policy[0]!.with_check]) {
        expect(expression).toMatch(
          /nullif\(current_setting\('app\.user_id'::text, true\), ''::text\)\)::uuid/i,
        );
      }
    }
  });
});

describe('withUser', () => {
  it.each(userDataTables)("returns only the user's own rows from %s (raw SQL)", async (table) => {
    for (const { userId } of [alice, bob]) {
      const rows = await withUser(userId, (tx) =>
        tx.execute<{ user_id: string }>(sql`select * from ${sql.identifier(table)}`),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([userId]));
    }
  });

  it.each(userDataTables)(
    "rejects inserting a row into %s with another user's user_id (WITH CHECK)",
    async (table) => {
      const inserts = {
        documents: sql`insert into documents (user_id, title) values (${bob.userId}, 'x')`,
        document_versions: sql`
          insert into document_versions
            (document_id, user_id, version_no, filename, mime, size_bytes, storage_path)
          values (${bob.documentId}, ${bob.userId}, 9, 'a.txt', 'text/plain', 1, 'x')`,
        version_pages: sql`
          insert into version_pages (version_id, user_id, page, markdown)
          values (${bob.activeVersionId}, ${bob.userId}, 2, 'x')`,
        chunks: sql`
          insert into chunks (version_id, user_id, page, is_table, ordinal, text)
          values (${bob.activeVersionId}, ${bob.userId}, 1, false, 9, 'x')`,
      };
      const error = await postgresError(withUser(alice.userId, (tx) => tx.execute(inserts[table])));
      expect(error.code).toBe('42501');
      expect(error.message).toMatch(/row-level security/);
    },
  );

  it("rejects moving the user's own row to another user (WITH CHECK on update)", async () => {
    const error = await postgresError(
      withUser(alice.userId, (tx) =>
        tx.execute(sql`update chunks set user_id = ${bob.userId} where user_id = ${alice.userId}`),
      ),
    );
    expect(error.code).toBe('42501');
  });

  it("can't update or delete another user's rows: they are invisible, not forbidden", async () => {
    const { updated, deleted } = await withUser(alice.userId, async (tx) => ({
      updated: await tx.execute(
        sql`update documents set title = 'stolen' where id = ${bob.documentId}`,
      ),
      deleted: await tx.execute(sql`delete from documents where id = ${bob.documentId}`),
    }));
    expect(updated.count).toBe(0);
    expect(deleted.count).toBe(0);
    const [doc] = await ownerDb().execute<{ title: string }>(
      sql`select title from documents where id = ${bob.documentId}`,
    );
    expect(doc).toEqual({ title: 'Doc' });
  });

  it('returns what the callback returns and rolls back when it throws', async () => {
    expect(await withUser(alice.userId, async () => 42)).toBe(42);
    await expect(
      withUser(alice.userId, async (tx) => {
        await tx.execute(sql`delete from chunks`);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await ownerCount('chunks', 'user_id', alice.userId)).toBe(2);
  });
});

describe('queries without withUser', () => {
  it.each(userDataTables)(
    'return 0 rows from %s on a connection that never set app.user_id, without error',
    async (table) => {
      const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const [setting] = await client`select current_setting('app.user_id', true) as value`;
        expect(setting!.value).toBeNull();
        expect(await client`select * from ${client(table)}`).toEqual([]);
      } finally {
        await client.end();
      }
    },
  );

  it.each(userDataTables)(
    'return 0 rows from %s on a pooled connection that earlier ran withUser, without error',
    async (table) => {
      const pid = await withUser(alice.userId, async (tx) => {
        const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        return row!.pid;
      });
      const after = await onConnection(
        pid,
        sql`select pg_backend_pid() as pid,
                   current_setting('app.user_id', true) as setting,
                   (select count(*)::int from ${sql.identifier(table)}) as n`,
      );
      // '' (not null) is what made the cast throw before nullif was added.
      expect(after).toEqual({ pid, setting: '', n: 0 });
    },
  );
});

describe('pooled connections', () => {
  it("don't leak app.user_id into the next transaction on the same connection", async () => {
    const pid = await withUser(alice.userId, async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      return row!.pid;
    });
    const next = await onConnection(
      pid,
      sql`select pg_backend_pid() as pid, (select count(*)::int from chunks) as n`,
      (query) => appDb().transaction((tx) => tx.execute(query)),
    );
    expect(next).toEqual({ pid, n: 0 });
  });

  it("don't leak app.user_id after a withUser that threw", async () => {
    let pid = 0;
    await withUser(alice.userId, async (tx) => {
      const [row] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      pid = row!.pid;
      throw new Error('boom');
    }).catch(() => {});
    const next = await onConnection(
      pid,
      sql`select pg_backend_pid() as pid, (select count(*)::int from chunks) as n`,
    );
    expect(next).toEqual({ pid, n: 0 });
  });

  it('give the next withUser only its own rows on a reused connection', async () => {
    const seen = new Map<number, Set<string>>();
    for (let i = 0; i < 6; i++) {
      for (const { userId } of [alice, bob]) {
        await withUser(userId, async (tx) => {
          const rows = await tx.execute<{ pid: number; user_id: string }>(
            sql`select pg_backend_pid() as pid, user_id from chunks`,
          );
          expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([userId]));
          for (const { pid } of rows) seen.set(pid, (seen.get(pid) ?? new Set()).add(userId));
        });
      }
    }
    // At least one connection served both users, so this test exercised reuse.
    expect([...seen.values()].some((users) => users.size === 2)).toBe(true);
  });
});

describe('active version delete trigger as app_user', () => {
  it('rejects deleting the active version under withUser', async () => {
    const error = await postgresError(
      withUser(alice.userId, (tx) =>
        tx.execute(sql`delete from document_versions where id = ${alice.activeVersionId}`),
      ),
    );
    expect(error.code).toBe('23001');
    expect(await ownerCount('document_versions', 'id', alice.activeVersionId)).toBe(1);
  });

  it('allows deleting an inactive version under withUser', async () => {
    const result = await withUser(alice.userId, (tx) =>
      tx.execute(sql`delete from document_versions where id = ${alice.inactiveVersionId}`),
    );
    expect(result.count).toBe(1);
    expect(await ownerCount('chunks', 'version_id', alice.inactiveVersionId)).toBe(0);
  });

  it('lets a document delete cascade through its active version under withUser', async () => {
    await withUser(alice.userId, (tx) =>
      tx.execute(sql`delete from documents where id = ${alice.documentId}`),
    );
    for (const table of ['document_versions', 'version_pages', 'chunks']) {
      expect(await ownerCount(table, 'user_id', alice.userId)).toBe(0);
    }
    expect(await ownerCount('chunks', 'user_id', bob.userId)).toBe(2);
  });

  it("deletes nothing, without error, without withUser or under another user's id", async () => {
    const statement = sql`delete from document_versions where id = ${alice.activeVersionId}`;
    expect((await appDb().execute(statement)).count).toBe(0);
    expect((await withUser(bob.userId, (tx) => tx.execute(statement))).count).toBe(0);
    expect(await ownerCount('document_versions', 'id', alice.activeVersionId)).toBe(1);
  });
});

/**
 * Runs `query` through the app pool until it lands on backend `pid`, so a test about
 * connection reuse can't pass vacuously on a fresh connection.
 */
async function onConnection<T extends { pid: number }>(
  pid: number,
  query: ReturnType<typeof sql>,
  run: (query: ReturnType<typeof sql>) => Promise<unknown[]> = (q) => appDb().execute(q),
): Promise<T> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const [row] = (await run(query)) as T[];
    if (row!.pid === pid) return row!;
  }
  throw new Error(`the app pool never reused backend ${pid}`);
}
