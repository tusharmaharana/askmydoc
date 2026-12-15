import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUTTON, CONTROL } from '../app/ui/button';
import { INPUT } from '../app/ui/input';
import { PAGE_BODY } from '../app/ui/page-layout';
import { TABLE, TD, TH } from '../app/ui/table';
import { CLICKABLE_ROW } from '../app/ui/clickable-row';
import { TABLE_HEAD } from '../app/ui/table';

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

  it('picks exactly eight colours; every other palette shade is mixed from them', () => {
    const css = readFileSync(join(APP, 'globals.css'), 'utf8');
    const tokens = [...css.matchAll(/--color-([a-z-]+):\s*([^;]+);/g)].map(([, name, value]) => ({
      name,
      value: value!.trim(),
    }));
    const picked = tokens.filter((t) => t.value.startsWith('#')).map((t) => t.name);
    expect(picked.sort()).toEqual(
      ['danger', 'ink', 'marker', 'muted', 'paper', 'refuse', 'rule', 'sheet'].sort(),
    );
    for (const shade of tokens.filter((t) => !t.value.startsWith('#'))) {
      expect(shade.value, shade.name).toMatch(/^color-mix\(in srgb, var\(--color-[a-z]+\)/);
    }
  });

  it('keeps the icon button hover visible on a hovered table row (rows hover to paper)', () => {
    expect(BUTTON.icon).not.toMatch(/hover:bg-paper\b/);
    expect(BUTTON.icon).toMatch(/hover:bg-/);
  });

  it('never highlights a whole table row on hover', () => {
    expect(CLICKABLE_ROW).not.toMatch(/hover/);
    expect(CLICKABLE_ROW).toContain('cursor-pointer');
  });

  it('sets the table heading row apart from the data rows', () => {
    // Not paper: that is the page colour, so the heading row would vanish into it.
    expect(TABLE_HEAD).toMatch(/\bbg-rule\b/);
    expect(TABLE_HEAD).toMatch(/\btext-ink\b/);
    expect(TABLE_HEAD).toMatch(/\bfont-semibold\b/);
  });

  it('uses one font everywhere: one family loaded, no per-element family classes', () => {
    const offenders = sources(APP).filter((file) =>
      /\bfont-(serif|sans|mono)\b/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders.map((file) => file.slice(APP.length + 1))).toEqual([]);
    const layout = readFileSync(join(APP, 'layout.tsx'), 'utf8');
    expect(layout.match(/^import \{([^}]*)\} from 'next\/font\/google';/m)?.[1]?.trim()).toBe(
      'Inter',
    );
    expect(readFileSync(join(APP, 'globals.css'), 'utf8')).not.toContain('--font-serif');
  });

  it('gives every control one height and every box one corner radius', () => {
    expect(CONTROL).toBe('h-10 rounded-lg');
    expect(INPUT).toContain(CONTROL);
    expect(TABLE).toMatch(/\brounded-lg\b/);
    expect(TH).toMatch(/\bh-10\b/);
    expect(TD).toMatch(/\bh-12\b/);
    // No other heights or radii set ad hoc on controls.
    const adHoc = /\b(?:rounded-(?:sm|md|xl)|h-9)\b/;
    const offenders = sources(APP).filter((file) => adHoc.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => file.slice(APP.length + 1))).toEqual([]);
  });

  it('keeps the global focus ring in the base layer, so a class like focus:outline-none wins', () => {
    const css = readFileSync(join(APP, 'globals.css'), 'utf8');
    const unlayered = css.replace(/@layer base \{[\s\S]*?\n\}/g, '');
    expect(unlayered).not.toMatch(/:focus-visible/);
    expect(css).toMatch(/@layer base \{[\s\S]*:focus-visible/);
  });

  it('starts the sidebar links and the page content at the same distance below the top bar', () => {
    const sidebar = readFileSync(join(APP, 'sidebar.tsx'), 'utf8');
    expect(PAGE_BODY).toMatch(/\bpy-6\b/);
    expect(sidebar).toMatch(/<ul className="mt-6\b/);
  });

  it('shows input focus on the input border, not as a ring around it', () => {
    expect(INPUT).toMatch(/\bfocus:border-ink\b/);
    expect(INPUT).toMatch(/\bfocus:outline-none\b/);
  });

  it('gives every button variant the same height and text size', () => {
    for (const variant of Object.values(BUTTON)) {
      expect(variant).toContain(CONTROL);
      expect(variant).toMatch(/\btext-body\b/);
    }
  });
});
