import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUTTON } from '../app/ui/button';

const APP = join(__dirname, '../app');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('design scale', () => {
  it('sizes text only with the named scale, never raw Tailwind sizes', () => {
    const raw = /\btext-(xs|sm|base|lg|[2-9]?xl|caption)\b/;
    const offenders = sources(APP).filter((file) => raw.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => file.slice(APP.length + 1))).toEqual([]);
  });

  it('gives every button variant the same height and text size', () => {
    for (const variant of Object.values(BUTTON)) {
      expect(variant).toMatch(/\bh-9\b/);
      expect(variant).toMatch(/\btext-body\b/);
    }
  });
});
