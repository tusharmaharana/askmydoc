import { FakeEmbedder } from '@askmydoc/core';
import { closeConnections } from '@askmydoc/db';
import { truncateUserData } from '@askmydoc/db/testing';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as serverModule from '../server';
import type { StartedServer } from '../server';
import { seedIsolationWorld } from './setup';

beforeEach(truncateUserData);
afterAll(closeConnections);

describe('seedIsolationWorld', () => {
  it('closes the server and rethrows when seeding fails', async () => {
    const starts: Promise<StartedServer>[] = [];
    const startServer = serverModule.startServer;
    vi.spyOn(serverModule, 'startServer').mockImplementation((options) => {
      const started = startServer(options);
      starts.push(started);
      return started;
    });
    const embedder = new FakeEmbedder(1024);
    vi.spyOn(embedder, 'embed').mockRejectedValue(new Error('embedder down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(seedIsolationWorld({ embedder })).rejects.toThrow(/unexpected seed/);

    expect(starts).toHaveLength(1);
    expect((await starts[0]!).server.listening).toBe(false);
  });
});
