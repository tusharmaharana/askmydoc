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

  // Compose interpolates ${VAR} from .env.local into the file itself, so any variable named
  // here can reach a container; only the three passwords may.
  it('interpolates only the three passwords from .env.local', () => {
    const names = [...compose.matchAll(/\$\{(\w+)/g)].map((m) => m[1]);
    expect([...new Set(names)].sort()).toEqual([
      'APP_USER_PASSWORD',
      'POSTGRES_PASSWORD',
      'REDIS_PASSWORD',
    ]);
  });

  describe('redis', () => {
    const redis = compose.match(/^ {2}redis:\n((?: {4}.+\n|\n)+)/m)?.[1] ?? '';

    it('runs redis 7 on this machine only', () => {
      expect(redis).toMatch(/^ {4}image: redis:7\b/m);
      expect(redis).toMatch(/^ {6}- '127\.0\.0\.1:6379:6379'$/m);
    });

    it('requires the password from .env.local, failing clearly when unset', () => {
      expect(redis).toMatch(/- --requirepass\n {6}- '\$\{REDIS_PASSWORD:\?[^}]+\}'\n/);
    });

    it('persists queued jobs with AOF on a named volume', () => {
      expect(redis).toMatch(/- --appendonly\n {6}- 'yes'\n/);
      expect(redis).toMatch(/^ {6}- redisdata:\/data$/m);
      expect(compose).toMatch(/^volumes:\n(?: {2}\w+:\n)*? {2}redisdata:$/m);
    });

    it('passes no environment into the container', () => {
      expect(redis).not.toMatch(/environment:|env_file/);
    });

    it('has an authenticated healthcheck so up --wait waits for it', () => {
      const healthcheck =
        redis.match(/healthcheck:\n(?: {6}#.*\n)* {6}test:\n((?: {8}- .+\n)+)/)?.[1] ?? '';
      expect(healthcheck).toMatch(/redis-cli -a "\$\$1" .*ping \| grep -q PONG/);
      expect(healthcheck).toMatch(/- '\$\{REDIS_PASSWORD:\?[^}]+\}'\n$/);
    });
  });
});
