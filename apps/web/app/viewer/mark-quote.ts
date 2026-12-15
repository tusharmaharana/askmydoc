const LIGATURES: Record<string, string> = {
  ﬀ: 'ff',
  ﬁ: 'fi',
  ﬂ: 'fl',
  ﬃ: 'ffi',
  ﬄ: 'ffl',
};
const QUOTES: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '‚': "'",
  '‛': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '‟': '"',
};
// A hyphen that ends a line is a word broken by layout ("exam-\nple"), not a real hyphen.
const LINE_BREAK_HYPHEN = /-[ \t]*\r?\n\s*/y;

type Normalized = { text: string; starts: number[]; ends: number[] };

// Keeps, for every normalized character, the original range it came from, so a match in the
// normalized text maps back to exact offsets in the original.
function normalize(original: string): Normalized {
  const out: Normalized = { text: '', starts: [], ends: [] };
  const emit = (s: string, start: number, end: number) => {
    for (const ch of s) {
      out.text += ch;
      out.starts.push(start);
      out.ends.push(end);
    }
  };
  let i = 0;
  while (i < original.length) {
    LINE_BREAK_HYPHEN.lastIndex = i;
    if (LINE_BREAK_HYPHEN.test(original)) {
      i = LINE_BREAK_HYPHEN.lastIndex;
      continue;
    }
    const ch = original.charAt(i);
    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < original.length && /\s/.test(original.charAt(end))) end += 1;
      if (!out.text.endsWith(' ')) emit(' ', i, end);
      i = end;
      continue;
    }
    emit(LIGATURES[ch] ?? QUOTES[ch] ?? ch, i, i + 1);
    i += 1;
  }
  return out;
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
