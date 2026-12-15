import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Sized at migrate time from the model preset, so the type carries no dimension.
// The column and its HNSW index live in a hand-written migration (0001).
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => JSON.parse(value) as number[],
});

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

// A user signs in with GitHub or with email and password, never both, so a guessed email
// can't reach a GitHub account; fake-auth rows have neither.
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    githubId: bigint('github_id', { mode: 'number' }).unique(),
    login: text('login').notNull(),
    name: text('name'),
    avatarUrl: text('avatar_url'),
    email: text('email').unique(),
    passwordHash: text('password_hash'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'users_one_sign_in_method',
      sql`(${t.githubId} is null or (${t.email} is null and ${t.passwordHash} is null)) and ((${t.email} is null) = (${t.passwordHash} is null))`,
    ),
  ],
);

// Every user_id references users(id) without cascade: account deletion must
// delete the user's documents first.
const userId = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: userId(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

// documents.active_version_id's foreign key uses `on delete set null (active_version_id)`,
// which Drizzle can't express, so it is declared in hand-written migrations (0002, 0004).
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    title: text('title').notNull(),
    state: text('state', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    activeVersionId: uuid('active_version_id'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('documents_id_user_id_key').on(t.id, t.userId),
    index('documents_user_id_idx').on(t.userId),
    check('documents_state_check', sql`state in ('active', 'disabled')`),
  ],
);

export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id').notNull(),
    userId: userId(),
    versionNo: integer('version_no').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    storagePath: text('storage_path').notNull(),
    status: text('status', { enum: ['pending', 'processing', 'ready', 'failed'] })
      .notNull()
      .default('pending'),
    error: text('error'),
    warnings: text('warnings')
      .array()
      .notNull()
      .default(sql`'{}'`),
    createdAt: createdAt(),
  },
  (t) => [
    unique('document_versions_id_user_id_key').on(t.id, t.userId),
    // Target of documents_active_version_fk, so a document's active version is its own.
    unique('document_versions_id_document_id_user_id_key').on(t.id, t.documentId, t.userId),
    unique('document_versions_document_id_version_no_key').on(t.documentId, t.versionNo),
    // Composite with user_id so a version can never belong to another user's document.
    foreignKey({
      name: 'document_versions_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('document_versions_user_id_idx').on(t.userId),
    check(
      'document_versions_status_check',
      sql`status in ('pending', 'processing', 'ready', 'failed')`,
    ),
  ],
);

export const versionPages = pgTable(
  'version_pages',
  {
    versionId: uuid('version_id').notNull(),
    userId: userId(),
    page: integer('page').notNull(),
    markdown: text('markdown').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.page] }),
    foreignKey({
      name: 'version_pages_version_fk',
      columns: [t.versionId, t.userId],
      foreignColumns: [documentVersions.id, documentVersions.userId],
    }).onDelete('cascade'),
    index('version_pages_user_id_idx').on(t.userId),
  ],
);

export const chunks = pgTable(
  'chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    versionId: uuid('version_id').notNull(),
    userId: userId(),
    page: integer('page').notNull(),
    isTable: boolean('is_table').notNull().default(false),
    ordinal: integer('ordinal').notNull(),
    text: text('text').notNull(),
    tsv: tsvector('tsv').generatedAlwaysAs(sql`to_tsvector('english', text)`),
    embedding: vector('embedding'),
  },
  (t) => [
    foreignKey({
      name: 'chunks_version_fk',
      columns: [t.versionId, t.userId],
      foreignColumns: [documentVersions.id, documentVersions.userId],
    }).onDelete('cascade'),
    index('chunks_user_id_idx').on(t.userId),
    index('chunks_tsv_idx').using('gin', t.tsv),
  ],
);

export const embeddingConfig = pgTable('embedding_config', {
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  dim: integer('dim').notNull(),
});
