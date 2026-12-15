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
import type { GithubClient } from './auth/github-client';
import type { PasswordHasher } from './auth/password-hasher';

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
    github: fakeGithub(),
    passwords: fakeHasher,
    webOrigin: 'http://localhost:3000',
  };
}

/** A GithubClient that signs in `octocat` without any network call; override any method. */
export function fakeGithub(overrides: Partial<GithubClient> = {}): GithubClient {
  return {
    authorizeUrl: (state) => `https://github.test/authorize?state=${state}`,
    exchangeCode: () => Promise.resolve('fake-access-token'),
    getUser: () => Promise.resolve({ githubId: 1, login: 'octocat', name: null, avatarUrl: null }),
    ...overrides,
  };
}

/** A PasswordHasher without argon2's cost: the "hash" is the password behind a `fake$` prefix. */
export const fakeHasher: PasswordHasher = {
  hash: (password) => Promise.resolve(`fake$${password}`),
  verify: (hash, password) => Promise.resolve(hash === `fake$${password}`),
};

/** An embedder whose every call fails with `error`, as an unreachable or broken model server would. */
export function failingEmbedder(error: Error): Embedder {
  return { dim: 1024, model: 'down', embed: () => Promise.reject(error) };
}
