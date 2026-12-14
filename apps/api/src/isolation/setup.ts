import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeEmbedder,
  LocalFileStore,
  markVersionFailedAfterRetries,
  type ChatScript,
  type Embedder,
  type JobQueue,
} from '@askmydoc/core';
import * as db from '@askmydoc/db';
import { DocumentDetail } from '@askmydoc/shared';
import request from 'supertest';
import { startServer, type StartedServer } from '../server';
import { testEnv } from '../test-deps';

// Shared by the R2 isolation suites: user A owns a two-version document that answers QUESTION,
// user B owns an unrelated one. Callers truncate user data before seeding and close `started`.

export const QUESTION = 'What is the vault code?';
export const VAULT_SENTENCE = 'The vault code is 4417.';
export const A_TITLE = 'Vault notes';
export const A_V1_TEXT = VAULT_SENTENCE;
export const A_V2_TEXT = 'The vault code is 4417. Changed in spring.';
export const B_TITLE = 'Garden';
export const B_TEXT = 'Tomatoes need full sun.';

export interface IsolationWorld {
  started: StartedServer;
  queue: JobQueue;
  fileStore: LocalFileStore;
  uploadsRoot: string;
  /** Every prompt the chat model received, each as its messages' contents joined by newlines. */
  prompts: string[];
  userA: string;
  userB: string;
  a: { documentId: string; v1: string; v2: string };
  b: { documentId: string; v1: string };
}

export interface ASnapshot {
  detail: unknown;
  files: { storagePath: string | null; stored: boolean }[];
}

// Always gives the same answer, so only the search scope decides whether it survives citation
// checks: the quote verifies only against a passage of A's that contains it.
function recordingVaultChat(prompts: string[]): FakeChatModel {
  const script: ChatScript = (messages) => {
    prompts.push(messages.map((m) => m.content).join('\n'));
    const tag = /<(passage_[0-9a-f]{8}) n="k">/.exec(messages[0]!.content)?.[1];
    const block = new RegExp(`<${tag} n="(\\d+)">\\n([\\s\\S]*?)\\n</${tag}>`, 'g');
    const passages = [...messages.at(-1)!.content.matchAll(block)];
    const quoted = passages.find(([, , text]) => text!.includes(VAULT_SENTENCE));
    const passage = Number((quoted ?? passages[0])?.[1] ?? 1);
    return JSON.stringify({
      answer: VAULT_SENTENCE,
      citations: [{ passage, quote: VAULT_SENTENCE }],
    });
  };
  return new FakeChatModel(script);
}

function inlineQueue(): JobQueue {
  return createJobQueue({
    inline: true,
    onError: (error, job) =>
      void markVersionFailedAfterRetries({ setVersionStatus: db.setVersionStatus }, job, error),
  });
}

async function upload(
  started: StartedServer,
  userId: string,
  path: string,
  text: string,
  title?: string,
): Promise<DocumentDetail> {
  const req = request(started.server).post(path).set('x-test-user-id', userId);
  if (title) void req.field('title', title);
  const res = await req.attach('file', Buffer.from(text), {
    filename: 'notes.txt',
    contentType: 'text/plain',
  });
  if (res.status !== 201) throw new Error(`seed upload to ${path} answered ${res.status}`);
  await started.queue.drain();
  return DocumentDetail.parse(res.body);
}

/**
 * Starts a fake-auth server on fakes and seeds A's and B's documents through the API.
 * `embedder` replaces the fake embedder, so a test can make seeding fail.
 */
export async function seedIsolationWorld(
  options: { embedder?: Embedder } = {},
): Promise<IsolationWorld> {
  const uploadsRoot = mkdtempSync(join(tmpdir(), 'askmydoc-isolation-'));
  const fileStore = new LocalFileStore(uploadsRoot);
  const prompts: string[] = [];
  const started = await startServer({
    env: { NODE_ENV: 'test', ...testEnv },
    port: 0,
    models: {
      chat: recordingVaultChat(prompts),
      embedder: options.embedder ?? new FakeEmbedder(1024),
    },
    queue: inlineQueue(),
    fileStore,
  });

  // The caller only gets `started` back on success, so a failed seed must close it here.
  try {
    const userA = randomUUID();
    const userB = randomUUID();
    const aCreated = await upload(started, userA, '/api/documents', A_V1_TEXT, A_TITLE);
    const documentId = aCreated.id;
    const v1 = aCreated.versions[0]!.id;
    const aDetail = await upload(
      started,
      userA,
      `/api/documents/${documentId}/versions`,
      A_V2_TEXT,
    );
    const v2 = aDetail.versions.find((v) => v.id !== v1)!.id;
    const bCreated = await upload(started, userB, '/api/documents', B_TEXT, B_TITLE);

    const world: IsolationWorld = {
      started,
      queue: started.queue,
      fileStore,
      uploadsRoot,
      prompts,
      userA,
      userB,
      a: { documentId, v1, v2 },
      b: { documentId: bCreated.id, v1: bCreated.versions[0]!.id },
    };
    await assertSeeded(world);
    return world;
  } catch (error) {
    await started.close().catch(() => {});
    throw error;
  }
}

// Every isolation case compares against this state, so a seed that went wrong must fail loudly
// instead of making "unchanged" trivially true.
async function assertSeeded(world: IsolationWorld): Promise<void> {
  const res = await request(world.started.server)
    .get(`/api/documents/${world.a.documentId}`)
    .set('x-test-user-id', world.userA);
  const detail = DocumentDetail.parse(res.body);
  const statuses = detail.versions.map((v) => [v.id, v.status]);
  const expected = [
    [world.a.v2, 'ready'],
    [world.a.v1, 'ready'],
  ];
  if (
    detail.activeVersion?.id !== world.a.v2 ||
    JSON.stringify(statuses) !== JSON.stringify(expected)
  ) {
    throw new Error(`unexpected seed for A's document: ${JSON.stringify(detail)}`);
  }
  const { files } = await aSnapshot(world);
  if (!files.every((file) => file.storagePath !== null && file.stored)) {
    throw new Error(`A's version files are not all stored: ${JSON.stringify(files)}`);
  }
}

/** A's document as A sees it, plus the stored path and file presence of A's two versions. */
export async function aSnapshot(world: IsolationWorld): Promise<ASnapshot> {
  const res = await request(world.started.server)
    .get(`/api/documents/${world.a.documentId}`)
    .set('x-test-user-id', world.userA);
  const files = await Promise.all(
    [world.a.v1, world.a.v2].map(async (versionId) => {
      const version = await db.getVersion(world.userA, versionId);
      const storagePath = version?.storagePath ?? null;
      return { storagePath, stored: storagePath !== null && (await isStored(world, storagePath)) };
    }),
  );
  return { detail: { status: res.status, body: res.body as unknown }, files };
}

async function isStored(world: IsolationWorld, storagePath: string): Promise<boolean> {
  try {
    await world.fileStore.get(storagePath);
    return true;
  } catch {
    return false;
  }
}

/** Every file under the upload root, as `userId/versionId` paths. */
export function storedFiles(world: IsolationWorld): string[] {
  return readdirSync(world.uploadsRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(world.uploadsRoot.length + 1))
    .sort();
}
