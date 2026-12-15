// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findQuote, markQuote } from '../app/viewer/mark-quote';

function slice(text: string, quote: string): string | null {
  const found = findQuote(text, quote);
  return found && text.slice(found.start, found.end);
}

describe('findQuote', () => {
  it('finds an exact quote', () => {
    expect(findQuote('Staff get 25 days of leave.', '25 days')).toEqual({ start: 10, end: 17 });
  });

  it('ignores extra spaces and line breaks', () => {
    expect(slice('Clean and   lubricate\nthe chain.', 'and lubricate the  chain')).toBe(
      'and   lubricate\nthe chain',
    );
  });

  it('matches a ligature against the plain letters', () => {
    expect(slice('The ﬁnal ofﬁce rule.', 'final office')).toBe('ﬁnal ofﬁce');
    expect(slice('The final rule.', 'ﬁnal')).toBe('final');
  });

  it('drops a hyphen followed by a line break', () => {
    expect(slice('For exam-\nple, this one.', 'example, this')).toBe('exam-\nple, this');
  });

  it('treats curly and straight quotes alike', () => {
    expect(slice('He said “it’s fine” today.', '"it\'s fine"')).toBe('“it’s fine”');
  });

  it('returns null when the quote is not there', () => {
    expect(findQuote('Staff get 25 days of leave.', '30 days')).toBeNull();
    expect(findQuote('Staff get 25 days.', '   ')).toBeNull();
  });

  it('returns a range that slices the original text', () => {
    const text = '  Intro.\n\nThe  ﬁrst  exam-\n  ple  ends here.';
    expect(slice(text, 'first example ends')).toBe('ﬁrst  exam-\n  ple  ends');
  });
});

describe('markQuote', () => {
  it('wraps a quote that spans two text nodes', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Full-time <b>employees</b> get 25 days.</p>';
    const first = markQuote(root, 'Full-time employees get');
    const marks = [...root.querySelectorAll('mark[data-quote]')];
    expect(marks.map((m) => m.textContent)).toEqual(['Full-time ', 'employees', ' get']);
    expect(first).toBe(marks[0]);
    expect(marks.every((m) => m.className.includes('bg-marker'))).toBe(true);
    expect(root.textContent).toBe('Full-time employees get 25 days.');
  });

  it('returns null and leaves the DOM unchanged when nothing matches', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Full-time <b>employees</b> get 25 days.</p>';
    const before = root.innerHTML;
    expect(markQuote(root, 'part-time staff')).toBeNull();
    expect(root.innerHTML).toBe(before);
  });
});
