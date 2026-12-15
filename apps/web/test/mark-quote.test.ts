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

  // Quotes below are in the form the API sends: citations.ts collapses whitespace in the stored quote.
  it('matches a quote whose line-break hyphen arrived as "- "', () => {
    expect(slice('For exam-\nple, this one.', 'exam- ple, this')).toBe('exam-\nple, this');
  });

  it('ignores case', () => {
    expect(slice('STAFF get 25 Days of leave.', 'staff get 25 days')).toBe('STAFF get 25 Days');
  });

  it('treats dash variants as a hyphen', () => {
    expect(slice('Pages 10—12 apply.', 'pages 10-12')).toBe('Pages 10—12');
  });

  it('ignores a soft hyphen inside a word', () => {
    expect(slice('The main\u00adtenance plan.', 'maintenance plan')).toBe('main\u00adtenance plan');
  });

  it('matches a decomposed accent against a precomposed one', () => {
    expect(slice('Cafe\u0301 rules apply.', 'café rules')).toBe('Cafe\u0301 rules');
  });

  it('keeps offsets right after a character outside the BMP', () => {
    expect(slice('Bikes 🚲 need oil weekly.', 'need oil')).toBe('need oil');
  });

  it('returns null quickly for a 1 MB text with no match', () => {
    const text = 'Lorem ipsum dolor sit amet, ﬁnal exam-\nple. '.repeat(25_000);
    const started = performance.now();
    expect(findQuote(text, 'this sentence is not in the text')).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('treats curly and straight quotes alike', () => {
    expect(slice('He said “it’s fine” today.', '"it\'s fine"')).toBe('“it’s fine”');
  });

  it('returns null when the quote is not there', () => {
    expect(findQuote('Staff get 25 days of leave.', '30 days')).toBeNull();
    expect(findQuote('Staff get 25 days.', '   ')).toBeNull();
  });

  // The API validates quotes against LlamaParse's Markdown; the viewer shows rendered text.
  it('matches a quote with bold markup against rendered text', () => {
    expect(slice('Staff get 25 days of leave.', 'get **25 days** of')).toBe('get 25 days of');
  });

  it('matches a quote of a table row against rendered cells', () => {
    expect(slice('Plan Price Basic 10 Pro 20', '| Basic | 10 |')).toBe('Basic 10');
    expect(slice('a b', '| a | b |')).toBe('a b');
  });

  it('matches a quote with a heading marker against the heading text', () => {
    expect(slice('Intro\nLeave policy\nStaff get leave.', '## Leave policy Staff')).toBe(
      'Leave policy\nStaff',
    );
  });

  it('matches a quote with a blockquote marker against the quoted text', () => {
    expect(slice('He wrote: Be kind always.', '> Be kind always')).toBe('Be kind always');
  });

  it('matches emphasis and code markup and slices the original Markdown', () => {
    expect(slice('Run `npm test` _before_ you push.', 'run npm test before')).toBe(
      'Run `npm test` _before',
    );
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
