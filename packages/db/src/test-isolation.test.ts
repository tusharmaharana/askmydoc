import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ViteUserConfig } from 'vitest/config';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// Every workspace project whose tests touch askmydoc_test.
const databaseProjects = ['packages/db', 'apps/api'];

async function projectConfig(dir: string): Promise<ViteUserConfig> {
  const url = pathToFileURL(join(repoRoot, dir, 'vitest.config.ts')).href;
  return ((await import(url)) as { default: ViteUserConfig }).default;
}

// Vitest 4 runs the files of every project with fileParallelism: false and the default
// sequence.groupOrder in one shared single-worker group, so DB files never overlap across
// projects. A groupOrder on one of them would move it out of that group.
describe.each(databaseProjects)('%s Vitest config', (dir) => {
  it('runs its files one at a time, in the shared sequential group', async () => {
    const { test } = await projectConfig(dir);
    expect(test?.fileParallelism).toBe(false);
    expect(test?.sequence?.groupOrder).toBeUndefined();
  });

  it('migrates the test database and refuses any other database', async () => {
    const { test } = await projectConfig(dir);
    expect(test?.globalSetup).toEqual([expect.stringMatching(/src\/test-global-setup\.ts$/)]);
    expect(test?.setupFiles).toEqual([expect.stringMatching(/src\/test-database-guard\.ts$/)]);
  });
});
