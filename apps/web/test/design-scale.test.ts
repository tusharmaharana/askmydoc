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

  it('colours only with named palette tokens: no opacity tweaks, filters or raw hex', () => {
    const offPalette = [
      /\b(?:bg|text|border|divide|ring|outline|fill|stroke)-[a-z-]+\/\d+/,
      /\bbrightness-\d+/,
      /#[0-9a-fA-F]{6}\b/,
      /\b(?:bg|text|border)-(?:white|black|gray|slate|zinc|neutral|red|green|blue|amber|yellow)-?/,
    ];
    const offenders = sources(APP).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return offPalette
        .filter((re) => re.test(text))
        .map((re) => `${file.slice(APP.length + 1)} ${re}`);
    });
    expect(offenders).toEqual([]);
  });

  it('keeps the icon button hover visible on a hovered table row (rows hover to paper)', () => {
    expect(BUTTON.icon).not.toMatch(/hover:bg-paper\b/);
    expect(BUTTON.icon).toMatch(/hover:bg-/);
  });

  it('gives every button variant the same height and text size', () => {
    for (const variant of Object.values(BUTTON)) {
      expect(variant).toMatch(/\bh-9\b/);
      expect(variant).toMatch(/\btext-body\b/);
    }
  });
});
