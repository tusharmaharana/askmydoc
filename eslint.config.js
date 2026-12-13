import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

const deepImportMessage =
  'Import the workspace package entry point (e.g. @askmydoc/db), not its files.';
const schemaMessage =
  'Only packages/db may import the schema; use a repo from @askmydoc/db instead.';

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
 * @param {{ schema: boolean }} options
 * @returns {import('eslint').Linter.RulesRecord}
 */
function restrictions({ schema }) {
  const patterns = [{ group: deepImportGroups, message: deepImportMessage }];
  const syntax = dynamicImportRules(deepImportRegex, deepImportMessage);
  if (schema) {
    patterns.push({ group: schemaGroups, message: schemaMessage });
    syntax.push(...dynamicImportRules(schemaRegex, schemaMessage));
  }
  return {
    'no-restricted-imports': ['error', { patterns }],
    'no-restricted-syntax': ['error', ...syntax],
  };
}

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
      ...restrictions({ schema: true }),
      // A leading underscore marks a parameter kept for a stable signature, e.g. empty routers.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  { files: ['packages/db/**'], rules: restrictions({ schema: false }) },
);
