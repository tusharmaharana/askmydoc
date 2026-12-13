import { readFile } from 'node:fs/promises';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const fixture = 'packages/core/src/__fixtures__/imports-db-schema.ts';

async function restrictedImportErrors(pretendPath: string) {
  const eslint = new ESLint({ overrideConfigFile: 'eslint.config.js', ignore: false });
  const [result] = await eslint.lintText(await readFile(fixture, 'utf8'), {
    filePath: pretendPath,
  });
  return result!.messages.filter((m) => m.ruleId === 'no-restricted-imports');
}

describe('privacy rule 1 lint', () => {
  it('rejects @askmydoc/db/schema imports outside packages/db', async () => {
    const errors = await restrictedImportErrors('packages/core/src/leak.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.severity).toBe(2);
  });

  it('allows the import inside packages/db', async () => {
    expect(await restrictedImportErrors('packages/db/src/repos/x.ts')).toHaveLength(0);
  });
});
