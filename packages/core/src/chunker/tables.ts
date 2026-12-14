export type Block =
  | { kind: 'prose'; text: string }
  | { kind: 'table'; prefix: string; header: string; delimiter: string; rows: string[] };

type LineKind = 'blank' | 'heading' | 'fence' | 'table' | 'text';

const MAX_PARAGRAPH_CHARS = 300;
const MAX_PREFIX_CHARS = 400;

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const DELIMITER_CELL = /^:?-+:?$/;

function closesFence(line: string, opener: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return match !== null && match[1]![0] === opener[0] && match[1]!.length >= opener.length;
}

function isHeaderLine(line: string): boolean {
  const text = line.trim();
  return text.length > 1 && text.startsWith('|') && text.endsWith('|');
}

function isDelimiterLine(line: string): boolean {
  const text = line.trim();
  if (!text.includes('|')) return false;
  const cells = text.replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.every((cell) => DELIMITER_CELL.test(cell.trim()));
}

function paragraphBefore(lines: string[], kinds: LineKind[], index: number): string {
  let end = index;
  while (end > 0 && kinds[end - 1] === 'blank') end--;
  let start = end;
  while (start > 0 && kinds[start - 1] === 'text') start--;
  return lines.slice(start, end).join('\n').trim();
}

function buildPrefix(heading: string, paragraph: string): string {
  const withParagraph = [heading, paragraph].filter((part) => part.length > 0).join('\n\n');
  // A paragraph that would push the prefix past the cap is dropped whole rather than cut
  // mid-sentence; only a heading that alone exceeds the cap gets truncated.
  if (paragraph.length <= MAX_PARAGRAPH_CHARS && withParagraph.length <= MAX_PREFIX_CHARS) {
    return withParagraph;
  }
  return heading.slice(0, MAX_PREFIX_CHARS);
}

function pushProse(blocks: Block[], lines: string[]): void {
  const text = lines.join('\n');
  if (text.trim().length > 0) blocks.push({ kind: 'prose', text });
}

/**
 * Splits one page of markdown into prose and GFM table blocks in reading order. Prose keeps
 * its original text (line endings included), so a page without a table comes back as one
 * block equal to its input. A table's prefix is the nearest preceding heading on the page
 * plus the paragraph directly before it, copied rather than removed from the prose.
 */
export function splitBlocks(markdown: string): Block[] {
  const raw = markdown.split('\n');
  const lines = raw.map((line) => line.replace(/\r$/, ''));
  const kinds: LineKind[] = [];
  const blocks: Block[] = [];
  let proseStart = 0;
  let heading = '';
  let fence: string | undefined;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (fence !== undefined) {
      if (closesFence(line, fence)) fence = undefined;
      kinds[i++] = 'fence';
      continue;
    }
    const opener = FENCE_OPEN.exec(line);
    if (opener) {
      fence = opener[1]!;
      kinds[i++] = 'fence';
      continue;
    }
    if (isHeaderLine(line) && i + 1 < lines.length && isDelimiterLine(lines[i + 1]!)) {
      pushProse(blocks, raw.slice(proseStart, i));
      let end = i + 2;
      while (end < lines.length && lines[end]!.trimStart().startsWith('|')) end++;
      blocks.push({
        kind: 'table',
        prefix: buildPrefix(heading, paragraphBefore(lines, kinds, i)),
        header: line.trim(),
        delimiter: lines[i + 1]!.trim(),
        rows: lines.slice(i + 2, end).map((row) => row.trim()),
      });
      while (i < end) kinds[i++] = 'table';
      proseStart = end;
      continue;
    }
    if (HEADING.test(line)) {
      heading = line.trim();
      kinds[i++] = 'heading';
      continue;
    }
    kinds[i++] = line.trim().length === 0 ? 'blank' : 'text';
  }
  pushProse(blocks, raw.slice(proseStart));
  return blocks;
}
