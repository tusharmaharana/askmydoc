import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { FileStore } from '../interfaces';

// Ids become path segments, so only a strict allowlist is accepted: anything else
// ("..", "/", "\", NUL, ".") could escape the user's directory.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function assertSafeId(name: string, value: string): void {
  if (!SAFE_ID.test(value))
    throw new Error(`invalid ${name} for file store: ${JSON.stringify(value)}`);
}

/**
 * {@link FileStore} on local disk; each version's file lives at `<root>/<userId>/<versionId>`.
 * Paths it hands out are root-relative (`<userId>/<versionId>`), so stored paths survive the
 * API starting from another directory or the data directory moving.
 */
export class LocalFileStore implements FileStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async put(userId: string, versionId: string, buf: Buffer): Promise<string> {
    assertSafeId('userId', userId);
    assertSafeId('versionId', versionId);
    await mkdir(join(this.root, userId), { recursive: true });
    await writeFile(join(this.root, userId, versionId), buf);
    return `${userId}/${versionId}`;
  }

  async get(path: string): Promise<Buffer> {
    return readFile(this.checkedPath(path));
  }

  async delete(path: string): Promise<void> {
    const checked = this.checkedPath(path);
    await rm(checked, { force: true });
    try {
      await rmdir(join(checked, '..'));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Another of the user's files is still there, or a concurrent delete got there first.
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT') throw error;
    }
  }

  // Only `<userId>/<versionId>` with both segments allowlisted is accepted, so a tampered
  // path can't read or delete anything outside the user's directory.
  private checkedPath(path: string): string {
    const segments = path.split('/');
    const [userId, versionId] = segments;
    if (segments.length !== 2 || !SAFE_ID.test(userId ?? '') || !SAFE_ID.test(versionId ?? '')) {
      throw new Error(`invalid file store path: ${JSON.stringify(path)}`);
    }
    return join(this.root, userId!, versionId!);
  }
}
