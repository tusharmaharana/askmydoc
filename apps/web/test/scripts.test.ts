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

  // The smoke test runs Next beside an api with fake auth, so it must bind loopback too.
  it('the smoke test starts Next on 127.0.0.1', () => {
    const src = readFileSync(new URL('./rewrite.test.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/\[nextBin, 'dev', '-H', '127\.0\.0\.1', '--port', /);
  });
});
