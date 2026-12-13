import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDb, closeConnections, ownerDb, pingDatabase } from './connection';

const probeTable = 'connection_test_probe';

async function firstRow<T>(query: Promise<T[]>): Promise<T> {
  const [row] = await query;
  if (!row) throw new Error('expected a row');
  return row;
}

// Drizzle wraps driver errors; the Postgres message is on `cause`.
async function postgresError(query: Promise<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return cause instanceof Error ? cause.message : String(cause);
  }
  throw new Error('expected the query to fail');
}

describe('database connections', () => {
  beforeAll(async () => {
    await ownerDb().execute(sql.raw(`drop table if exists ${probeTable}`));
    await ownerDb().execute(sql.raw(`create table ${probeTable} (id int)`));
  });

  afterAll(async () => {
    await ownerDb().execute(sql.raw(`drop table if exists ${probeTable}`));
    await closeConnections();
  });

  it('pingDatabase resolves while the database is up', async () => {
    await expect(pingDatabase()).resolves.toBeUndefined();
  });

  it('points both database URLs at askmydoc_test', () => {
    for (const url of [process.env.DATABASE_URL, process.env.DATABASE_URL_OWNER]) {
      expect(new URL(url ?? '').pathname).toBe('/askmydoc_test');
    }
  });

  it('connects the app as app_user to the test database', async () => {
    const row = await firstRow(
      appDb().execute<{ user: string; db: string }>(
        sql`select current_user as user, current_database() as db`,
      ),
    );
    expect(row).toEqual({ user: 'app_user', db: 'askmydoc_test' });
  });

  it('connects the owner as a different role to the test database', async () => {
    const row = await firstRow(
      ownerDb().execute<{ user: string; db: string }>(
        sql`select current_user as user, current_database() as db`,
      ),
    );
    expect(row.db).toBe('askmydoc_test');
    expect(row.user).not.toBe('app_user');
  });

  it('gives app_user no superuser or BYPASSRLS', async () => {
    const row = await firstRow(
      ownerDb().execute<{ rolsuper: boolean; rolbypassrls: boolean }>(
        sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'app_user'`,
      ),
    );
    expect(row).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('has the pgvector extension installed', async () => {
    const rows = await ownerDb().execute(sql`select 1 from pg_extension where extname = 'vector'`);
    expect(rows).toHaveLength(1);
  });

  it('rejects CREATE TABLE from app_user', async () => {
    const message = await postgresError(
      appDb().execute(sql`create table app_user_should_not_create (id int)`),
    );
    expect(message).toMatch(/permission denied for schema public/);
  });

  it('rejects ALTER TABLE from app_user', async () => {
    const message = await postgresError(
      appDb().execute(sql.raw(`alter table ${probeTable} add column extra int`)),
    );
    expect(message).toMatch(/must be owner of table/);
  });
});
