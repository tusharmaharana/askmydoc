import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

export type Drizzle = PostgresJsDatabase;

type Connection = { client: postgres.Sql; db: Drizzle };

const connections = new Map<string, Connection>();

function connect(envVar: 'DATABASE_URL' | 'DATABASE_URL_OWNER'): Drizzle {
  const existing = connections.get(envVar);
  if (existing) return existing.db;
  const url = process.env[envVar];
  if (!url) {
    throw new Error(`${envVar} is not set; copy .env.example to .env.local and fill it in`);
  }
  const client = postgres(url, { onnotice: () => {} });
  const db = drizzle(client);
  connections.set(envVar, { client, db });
  return db;
}

/**
 * Connection as the owner role. Use only for migrations, `repos/auth.ts`,
 * startup checks, `repos/system.ts` and `reembed`: the owner is not subject to RLS.
 */
export function ownerDb(): Drizzle {
  return connect('DATABASE_URL_OWNER');
}

/** Connection as `app_user`: not the table owner and without BYPASSRLS, so RLS applies. */
export function appDb(): Drizzle {
  return connect('DATABASE_URL');
}

/** Runs a trivial query as `app_user`, for `/health`; rejects if the database is unreachable. */
export async function pingDatabase(): Promise<void> {
  await appDb().execute(sql`select 1`);
}

/** Ends both connection pools (tests, scripts and shutdown). */
export async function closeConnections(): Promise<void> {
  const open = [...connections.values()];
  connections.clear();
  await Promise.all(open.map(({ client }) => client.end()));
}
