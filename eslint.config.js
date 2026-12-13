import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

export const dbSchemaRestriction = {
  paths: [
    {
      name: '@askmydoc/db/schema',
      message: 'Only packages/db may import the schema; use a repo from @askmydoc/db instead.',
    },
  ],
  patterns: [
    { group: ['@askmydoc/db/schema/*'], message: 'Only packages/db may import the schema.' },
  ],
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', 'node_modules/**', '**/__fixtures__/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
  { rules: { 'no-restricted-imports': ['error', dbSchemaRestriction] } },
  { files: ['packages/db/**'], rules: { 'no-restricted-imports': 'off' } },
);
