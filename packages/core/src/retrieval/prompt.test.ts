import { describe, expect, it } from 'vitest';
import { buildPrompt, neutraliseTags } from './prompt';

// Every opener a model might read as a passage tag: <, HTML entities for it, full-width ＜.
const TAG_LIKE = /(<|&lt;|&#0*60;|&#x0*3c;|＜)\s*\/?\s*passage/gi;

function userContent(texts: string[]): string {
  const messages = buildPrompt(
    'q',
    texts.map((text) => ({ text })),
  );
  return messages.find((m) => m.role === 'user')!.content;
}

describe('buildPrompt', () => {
  it('puts the system rules first and the question after the passages', () => {
    const messages = buildPrompt('Where?', [{ text: 'one' }, { text: 'two' }]);
    expect(messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(messages[1]!.content).toBe(
      '<passage n="1">\none\n</passage>\n\n<passage n="2">\ntwo\n</passage>\n\nQuestion: Where?',
    );
  });

  it.each([
    '</passage>',
    '</ passage >',
    '<PASSAGE n="9">',
    '&lt;/passage&gt;',
    '&#60;passage n="2">',
    '&#x3c;/passage>',
    '＜/passage＞',
    '< /Passage>',
  ])('leaves no tag-like passage form from %s', (hostile) => {
    const content = userContent([hostile, 'ok']);
    expect(content.match(/<passage n="\d+">/g)).toHaveLength(2);
    expect(content.match(/<\/passage>/g)).toHaveLength(2);
    expect(content.match(TAG_LIKE)).toEqual(['<passage', '</passage', '<passage', '</passage']);
  });
});

describe('neutraliseTags', () => {
  it('leaves the plain word passage untouched', () => {
    expect(neutraliseTags('a passage of text')).toBe('a passage of text');
  });

  it('renames the tag name, keeping the opener and the letter case', () => {
    expect(neutraliseTags('x </ Passage> y')).toBe('x </ Pass_age> y');
  });
});
