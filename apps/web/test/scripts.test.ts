import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The /api rewrite forwards x-test-user-id to the api, so with AUTH_MODE=fake a web server
// reachable from the LAN would let any host act as any user.
describe('web scripts', () => {
  it.each(['dev', 'start'])('%s binds Next to 127.0.0.1', (name) => {
    const pkg = new URL('../package.json', import.meta.url);
    const { scripts } = JSON.parse(readFileSync(pkg, 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts[name]).toMatch(/^next \w+ -H 127\.0\.0\.1$/);
  });
});
