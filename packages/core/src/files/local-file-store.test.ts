import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalFileStore } from './local-file-store';

const userId = '7d1c3a52-0f4e-4b8e-9a51-2f0b1d7c9e10';
const versionId = 'b2e6f1d4-3c5a-4e7b-8f90-1a2b3c4d5e6f';

let root: string;
let store: LocalFileStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'askmydoc-files-'));
  store = new LocalFileStore(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('LocalFileStore', () => {
  it('stores the file at <root>/<userId>/<versionId>, returns a root-relative path and reads it back', async () => {
    const buf = Buffer.from('hello pdf');
    const path = await store.put(userId, versionId, buf);
    expect(path).toBe(`${userId}/${versionId}`);
    await expect(readFile(join(root, userId, versionId))).resolves.toEqual(buf);
    await expect(store.get(path)).resolves.toEqual(buf);
  });

  it('still reads and deletes a stored path after the data directory moves', async () => {
    const path = await store.put(userId, versionId, Buffer.from('x'));
    const movedRoot = `${root}-moved`;
    await rename(root, movedRoot);
    await mkdir(root);
    try {
      const moved = new LocalFileStore(movedRoot);
      await expect(moved.get(path)).resolves.toEqual(Buffer.from('x'));
      await moved.delete(path);
      await expect(readdir(movedRoot)).resolves.toEqual([]);
    } finally {
      await rm(movedRoot, { recursive: true, force: true });
    }
  });

  it('deletes the file and removes the user directory once it is empty', async () => {
    const path = await store.put(userId, versionId, Buffer.from('x'));
    await store.delete(path);
    await expect(stat(join(root, userId, versionId))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readdir(root)).resolves.toEqual([]);
  });

  it("keeps the user directory while it still holds the user's other files", async () => {
    const path = await store.put(userId, versionId, Buffer.from('x'));
    const other = await store.put(userId, 'other-version', Buffer.from('y'));
    await store.delete(path);
    await expect(store.get(other)).resolves.toEqual(Buffer.from('y'));
  });

  it('treats deleting a missing file as done', async () => {
    await expect(store.delete(`${userId}/${versionId}`)).resolves.toBeUndefined();
  });

  it.each(['..', '../x', 'a/b', 'a\\b', '.', '', 'a\0b'])(
    'rejects id %j as userId or versionId',
    async (bad) => {
      await expect(store.put(bad, versionId, Buffer.from('x'))).rejects.toThrow(/invalid/i);
      await expect(store.put(userId, bad, Buffer.from('x'))).rejects.toThrow(/invalid/i);
      await expect(readdir(root)).resolves.toEqual([]);
    },
  );

  it.each([
    (r: string) => join(r, userId, versionId),
    `/${userId}/${versionId}`,
    `../${userId}`,
    `${userId}/../${versionId}`,
    `${userId}/..`,
    userId,
    `${userId}/${versionId}/nested`,
    `${userId}\\${versionId}`,
    `${userId}//${versionId}`,
    `./${versionId}`,
    '',
  ])('rejects get and delete of a path put could not have returned (%#)', async (input) => {
    const path = typeof input === 'function' ? input(root) : input;
    await expect(store.get(path)).rejects.toThrow(/invalid/i);
    await expect(store.delete(path)).rejects.toThrow(/invalid/i);
  });
});
