const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const MARK = /\p{M}/u;
const SPACE = /\s/;
// LlamaParse turns PDF and DOCX into Markdown and the API checks quotes against that Markdown,
// while the viewer shows rendered text, so this markup is dropped on both sides.
const MARKUP = new Set(['*', '_', '`', '#', '|', '>']);

// Mirrors normaliseForMatch in packages/core/src/retrieval/citations.ts, which decides what
// counts as evidence, so every quote the API accepts is found again in the file. It is looser
// only where Markdown markup and rendered text differ.
function fold(cluster: string): string {
  return cluster
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .toLowerCase();
}

type Normalized = { text: string; starts: number[]; ends: number[] };

// Keeps, for every normalized character, the original range it came from, so a match in the
// normalized text maps back to exact offsets in the original. Built in one linear pass:
// files can be megabytes long.
function normalize(original: string): Normalized {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let lastWasSpace = false;
  const skippable = (at: number) => {
    const ch = original.charAt(at);
    return SPACE.test(ch) || IGNORABLE.test(ch);
  };
  const skipSpaces = (from: number) => {
    let at = from;
    while (at < original.length && skippable(at)) at += 1;
    return at;
  };

  let i = 0;
  while (i < original.length) {
    const ch = original.charAt(i);
    if (SPACE.test(ch)) {
      const end = skipSpaces(i + 1);
      if (!lastWasSpace) {
        chars.push(' ');
        starts.push(i);
        ends.push(end);
        lastWasSpace = true;
      }
      i = end;
      continue;
    }
    // Skipped without touching lastWasSpace, so "| a | b |" still collapses to " a b ".
    if (MARKUP.has(ch)) {
      i += 1;
      continue;
    }
    const code = original.codePointAt(i) ?? 0;
    let end = i + (code > 0xffff ? 2 : 1);
    if (code >= 0x80 && IGNORABLE.test(original.slice(i, end))) {
      i = end;
      continue;
    }
    // Base character plus its combining marks, so a decomposed accent composes under NFKC.
    while (end < original.length && MARK.test(original.charAt(end))) end += 1;
    const plainAscii = code < 0x80 && end === i + 1;
    const folded = plainAscii ? ch.toLowerCase() : fold(original.slice(i, end));
    // A hyphen before whitespace is a word broken across lines ("exam-\nple"); the API's stored
    // quote collapses that to "exam- ple", so both forms are dropped on both sides.
    if (folded === '-') {
      let next = end;
      while (next < original.length && IGNORABLE.test(original.charAt(next))) next += 1;
      if (next < original.length && SPACE.test(original.charAt(next))) {
        i = skipSpaces(next);
        continue;
      }
    }
    // Per UTF-16 unit, not per code point, so indexes into the joined text line up with the maps.
    for (let unit = 0; unit < folded.length; unit += 1) {
      chars.push(folded.charAt(unit));
      starts.push(i);
      ends.push(end);
    }
    lastWasSpace = false;
    i = end;
  }
  return { text: chars.join(''), starts, ends };
}

/** Finds `quote` in `text` despite layout differences; offsets index into the original `text`. */
export function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const needle = normalize(quote).text.trim();
  if (!needle) return null;
  const haystack = normalize(text);
  const at = haystack.text.indexOf(needle);
  if (at < 0) return null;
  const start = haystack.starts[at];
  const end = haystack.ends[at + needle.length - 1];
  return start === undefined || end === undefined ? null : { start, end };
}

function textNodes(root: HTMLElement): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** Wraps the first match of `quote` under `root` in `<mark data-quote>`; returns the first mark. */
export function markQuote(root: HTMLElement, quote: string): HTMLElement | null {
  const nodes = textNodes(root);
  const found = findQuote(nodes.map((n) => n.data).join(''), quote);
  if (!found) return null;
  const marks: HTMLElement[] = [];
  let offset = 0;
  for (const node of nodes) {
    const nodeStart = offset;
    offset += node.data.length;
    const from = Math.max(found.start, nodeStart) - nodeStart;
    const to = Math.min(found.end, offset) - nodeStart;
    if (from >= to) continue;
    const target = node.splitText(from);
    target.splitText(to - from);
    const mark = root.ownerDocument.createElement('mark');
    mark.dataset.quote = '';
    mark.className = 'bg-marker text-ink';
    target.replaceWith(mark);
    mark.append(target);
    marks.push(mark);
  }
  return marks[0] ?? null;
}
