import { describe, expect, it } from 'vitest';
import * as db from '../index';

const stubs = {
  documents: [
    'listDocuments',
    'getDocument',
    'createDocument',
    'renameDocument',
    'setDocumentState',
    'deleteDocument',
  ],
  versions: [
    'createVersion',
    'getVersion',
    'listVersions',
    'getVersionPages',
    'setVersionStatus',
    'activateVersion',
    'deleteVersion',
  ],
  'chunks-write': ['savePages', 'saveChunks'],
  search: ['searchChunks'],
  auth: ['upsertGithubUser', 'createSession', 'getSessionUser', 'deleteSession'],
};

describe('repo signature stubs', () => {
  it.each(Object.entries(stubs))(
    '%s: exported from the entry point and not implemented yet',
    async (_, names) => {
      for (const name of names) {
        const stub = (db as Record<string, unknown>)[name];
        expect(stub, name).toBeTypeOf('function');
        await expect((stub as () => Promise<unknown>)()).rejects.toThrow(
          new db.NotImplementedError(name),
        );
      }
    },
  );
});
