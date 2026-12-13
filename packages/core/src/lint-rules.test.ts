import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const fixture = fileURLToPath(new URL('./__fixtures__/imports-db-schema.ts', import.meta.url));
const privacyRules = new Set(['no-restricted-imports', 'no-restricted-syntax']);

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: `${repoRoot}eslint.config.js`,
  ignore: false,
});

async function privacyErrors(code: string, pretendPath: string) {
  const [result] = await eslint.lintText(code, { filePath: `${repoRoot}${pretendPath}` });
  return result!.messages.filter((m) => m.ruleId && privacyRules.has(m.ruleId));
}

const outsideDb = 'packages/core/src/leak.ts';
const insideDb = 'packages/db/src/repos/x.ts';

const bypassForms = [
  `import { documents } from '@askmydoc/db/schema';`,
  `import { documents } from '@askmydoc/db/schema/index';`,
  `import { documents } from '@askmydoc/db/schema.ts';`,
  `import { documents } from '@askmydoc/db/src/schema';`,
  `import { documents } from '@askmydoc/db/src/schema.ts';`,
  `import { documents } from '../../../packages/db/src/schema';`,
  `import { documents } from '../../db/src/schema';`,
  `import { documents } from '../db/src/schema.ts';`,
  `export { documents } from '@askmydoc/db/schema';`,
  `const s = await import('@askmydoc/db/schema');`,
  `const s = await import('@askmydoc/db/src/schema.ts');`,
  `const s = await import('../../../packages/db/src/schema');`,
  `const s = await import('../../db/src/schema');`,
  'const s = await import(`@askmydoc/db/schema`);',
];

describe('privacy rule 1 lint', () => {
  it('rejects the fixture that imports @askmydoc/db/schema outside packages/db', async () => {
    const errors = await privacyErrors(await readFile(fixture, 'utf8'), outsideDb);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.severity).toBe(2);
  });

  it.each(bypassForms)('rejects %s outside packages/db', async (code) => {
    const errors = await privacyErrors(code, outsideDb);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => e.severity === 2)).toBe(true);
  });

  it('allows the package entry point outside packages/db', async () => {
    expect(await privacyErrors(`import { withUser } from '@askmydoc/db';`, outsideDb)).toEqual([]);
    expect(await privacyErrors(`await import('@askmydoc/db');`, outsideDb)).toEqual([]);
  });

  const rawDbForms = [
    `import { ownerDb } from '@askmydoc/db/testing';`,
    `import { sql } from 'drizzle-orm';`,
    `import { drizzle } from 'drizzle-orm/postgres-js';`,
    `import postgres from 'postgres';`,
    `const d = await import('drizzle-orm');`,
    `const t = await import('@askmydoc/db/testing');`,
    'const p = await import(`postgres`);',
  ];

  it.each(rawDbForms)('rejects %s in production code outside packages/db', async (code) => {
    for (const path of [outsideDb, 'apps/api/src/documents/router.ts']) {
      const errors = await privacyErrors(code, path);
      expect(errors.length, path).toBeGreaterThan(0);
    }
  });

  it.each(rawDbForms)('allows %s in tests and inside packages/db', async (code) => {
    expect(await privacyErrors(code, 'apps/api/src/app.test.ts')).toEqual([]);
    expect(await privacyErrors(code, insideDb)).toEqual([]);
  });

  it('keeps the schema restriction in tests outside packages/db', async () => {
    const code = `import { documents } from '@askmydoc/db/schema';`;
    expect(await privacyErrors(code, 'apps/api/src/app.test.ts')).toHaveLength(1);
  });

  it('allows the schema inside packages/db', async () => {
    for (const code of [
      `import { documents } from './schema';`,
      `import { documents } from '../schema';`,
      `const s = await import('./schema');`,
    ]) {
      expect(await privacyErrors(code, insideDb)).toEqual([]);
    }
  });

  it('keeps the deep-import restriction inside packages/db', async () => {
    for (const code of [
      `import { x } from '@askmydoc/core/src/config/env';`,
      `const x = await import('@askmydoc/core/src/config/env');`,
    ]) {
      expect(await privacyErrors(code, insideDb)).toHaveLength(1);
    }
  });

  it('lints the fixture directory except the one fixture file', async () => {
    const withIgnores = new ESLint({
      cwd: repoRoot,
      overrideConfigFile: `${repoRoot}eslint.config.js`,
    });
    expect(await withIgnores.isPathIgnored(fixture)).toBe(true);
    const sibling = `${repoRoot}packages/core/src/__fixtures__/other.ts`;
    expect(await withIgnores.isPathIgnored(sibling)).toBe(false);
  });
});

describe('typecheck coverage', () => {
  function typecheckedFiles(): Set<string> {
    const files = new Set<string>();
    const visit = (configPath: string) => {
      const parsed = ts.getParsedCommandLineOfConfigFile(
        configPath,
        {},
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic: (d) => {
            throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
          },
        },
      );
      if (!parsed) throw new Error(`cannot read ${configPath}`);
      parsed.fileNames.forEach((f) => files.add(f));
      parsed.projectReferences?.forEach((ref) => visit(ts.resolveProjectReferencePath(ref)));
    };
    visit(`${repoRoot}tsconfig.json`);
    return files;
  }

  it('includes the root and workspace config files', () => {
    const files = typecheckedFiles();
    const expected = [
      'eslint.config.js',
      'vitest.config.ts',
      'vitest.test-env.ts',
      'apps/api/vitest.config.ts',
      'apps/web/vitest.config.ts',
      'packages/core/vitest.config.ts',
      'packages/db/vitest.config.ts',
      'packages/shared/vitest.config.ts',
      'packages/db/drizzle.config.ts',
    ];
    expect(expected.filter((f) => !files.has(`${repoRoot}${f}`))).toEqual([]);
  });
});
