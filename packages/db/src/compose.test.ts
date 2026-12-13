import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const repoFile = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

// env_file would copy every .env.local variable (model API keys included) into the
// Postgres container; it needs only the two passwords.
describe('docker compose', () => {
  const compose = repoFile('docker-compose.yml');

  it('does not load .env.local into the container', () => {
    expect(compose).not.toMatch(/env_file/);
  });

  it('passes only the owner and app_user passwords from .env.local, failing clearly when unset', () => {
    const environment = compose.match(/environment:\n((?: {6}.+\n)+)/)![1]!;
    const names = [...environment.matchAll(/^ {6}(\w+):/gm)].map((m) => m[1]);
    expect(names.sort()).toEqual([
      'APP_USER_PASSWORD',
      'POSTGRES_DB',
      'POSTGRES_PASSWORD',
      'POSTGRES_USER',
    ]);
    for (const name of ['POSTGRES_PASSWORD', 'APP_USER_PASSWORD']) {
      expect(environment).toMatch(new RegExp(`${name}: '\\$\\{${name}:\\?[^}]+\\}'`));
    }
  });

  it('npm run dev reads the compose variables from .env.local', () => {
    const { scripts } = JSON.parse(repoFile('package.json')) as {
      scripts: Record<string, string>;
    };
    expect(scripts.dev).toMatch(/^docker compose --env-file \.env\.local up -d --wait && /);
  });
});
