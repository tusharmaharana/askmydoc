import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createJobQueue,
  FakeChatModel,
  FakeEmbedder,
  LocalFileStore,
  loadConfig,
  type Embedder,
} from '@askmydoc/core';
import type { AppDeps } from './app';

export const testEnv = {
  MODEL_PROVIDER: 'qwen-local',
  OLLAMA_BASE_URL: 'http://ollama.invalid/v1',
};

/** App dependencies built from fakes: no model server, inline queue, temp-dir file store, fake auth. */
export function testDeps(embedder: Embedder = new FakeEmbedder(1024)): AppDeps {
  return {
    config: loadConfig(testEnv),
    models: { chat: new FakeChatModel(() => 'ok'), embedder },
    queue: createJobQueue({ inline: true }),
    fileStore: new LocalFileStore(mkdtempSync(join(tmpdir(), 'askmydoc-api-'))),
    fakeAuth: true,
  };
}

/** An embedder whose every call fails with `error`, as an unreachable or broken model server would. */
export function failingEmbedder(error: Error): Embedder {
  return { dim: 1024, model: 'down', embed: () => Promise.reject(error) };
}
