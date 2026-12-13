import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

const deepImportMessage =
  'Import the workspace package entry point (e.g. @askmydoc/db), not its files.';
const schemaMessage =
  'Only packages/db may import the schema; use a repo from @askmydoc/db instead.';
const rawDbMessage =
  'Only packages/db and tests may open raw database connections; use a repo from @askmydoc/db instead.';

// Glob groups for no-restricted-imports; the regexes below block the same specifiers
// in dynamic import(), which no-restricted-imports does not see.
const deepImportGroups = ['@askmydoc/*/src', '@askmydoc/*/src/**'];
const schemaGroups = [
  '@askmydoc/db/schema',
  '@askmydoc/db/schema/**',
  '@askmydoc/db/schema.ts',
  '**/packages/db/**',
  '**/db/src/schema*',
];
// esquery regex literals end at the first "/", so "/" is written as \x2F.
const deepImportRegex = String.raw`/^@askmydoc\x2F[^\x2F]+\x2Fsrc(\x2F|$)/`;
const schemaRegex = String.raw`/^@askmydoc\x2Fdb\x2Fschema|(^|\x2F)packages\x2Fdb\x2F|(^|\x2F)db\x2Fsrc\x2Fschema/`;
// The drivers and the owner/app connections (exported only from @askmydoc/db/testing) would
// let code query user data without withUser, past both RLS and the repos.
const rawDbPaths = ['drizzle-orm', 'postgres', '@askmydoc/db/testing'];
const rawDbGroups = ['drizzle-orm/**', 'postgres/**', '@askmydoc/db/testing/**'];
const rawDbRegex = String.raw`/^(drizzle-orm|postgres|@askmydoc\x2Fdb\x2Ftesting)(\x2F|$)/`;

/**
 * @param {string} regex
 * @param {string} message
 */
function dynamicImportRules(regex, message) {
  return [
    { selector: `ImportExpression > Literal.source[value=${regex}]`, message },
    { selector: `ImportExpression > TemplateLiteral.source[quasis.0.value.raw=${regex}]`, message },
  ];
}

/**
 * @param {{ schema: boolean, rawDb: boolean }} options
 * @returns {import('eslint').Linter.RulesRecord}
 */
function restrictions({ schema, rawDb }) {
  const patterns = [{ group: deepImportGroups, message: deepImportMessage }];
  const paths = [];
  const syntax = dynamicImportRules(deepImportRegex, deepImportMessage);
  if (schema) {
    patterns.push({ group: schemaGroups, message: schemaMessage });
    syntax.push(...dynamicImportRules(schemaRegex, schemaMessage));
  }
  if (rawDb) {
    paths.push(...rawDbPaths.map((name) => ({ name, message: rawDbMessage })));
    patterns.push({ group: rawDbGroups, message: rawDbMessage });
    syntax.push(...dynamicImportRules(rawDbRegex, rawDbMessage));
  }
  return {
    'no-restricted-imports': ['error', { paths, patterns }],
    'no-restricted-syntax': ['error', ...syntax],
  };
}

const testFiles = ['**/*.test.ts', '**/*.test.tsx'];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/.next-test/**',
      'node_modules/**',
      'packages/core/src/__fixtures__/imports-db-schema.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      ...restrictions({ schema: true, rawDb: true }),
      // A leading underscore marks a parameter kept for a stable signature, e.g. empty routers.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  { files: testFiles, rules: restrictions({ schema: true, rawDb: false }) },
  { files: ['packages/db/**'], rules: restrictions({ schema: false, rawDb: false }) },
);
