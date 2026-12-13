import { defineConfig } from 'drizzle-kit';

// Generates SQL only. Migrations are applied by src/migrate.ts, which substitutes
// the preset's embedding size into the hand-written vector migration.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
});
