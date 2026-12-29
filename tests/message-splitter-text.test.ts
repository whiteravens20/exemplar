import { describe, it, expect } from 'vitest';
import { splitMessage } from '../src/utils/message-splitter.js';

describe('a text that is too long for one message', () => {
  it('is cut between its paragraphs', () => {
    expect(splitMessage('one\n\ntwo\n\nthree', 10)).toEqual(['one\n\ntwo', 'three']);
  });

  it('is cut between its lines where a paragraph is too long', () => {
    expect(splitMessage('intro\n\nline one\nline two\nline three\n\nend', 18)).toEqual([
      'intro',
      'line one\nline two',
      'line three',
      'end',
    ]);
  });

  it('is cut between its words where a line is too long', () => {
    expect(splitMessage('short\nthis line is too long for one part\nlast', 16)).toEqual([
      'short',
      'this line is',
      'too long for',
      'one part',
      'last',
    ]);
  });

  it('is cut within a word only where a word is too long, and says that it goes on', () => {
    expect(splitMessage('see abcdefghijklmnopqrst now', 10)).toEqual([
      'see',
      'abcdefg...',
      'hijklmn...',
      'opqrst',
      'now',
    ]);
  });

  it('keeps the indentation of its lines, which a list depends on', () => {
    expect(splitMessage('- fruit\n  - apple\n  - pear\n- bread', 18)).toEqual([
      '- fruit\n  - apple',
      '  - pear\n- bread',
    ]);
  });

  it('has no part of blanks alone', () => {
    expect(splitMessage(`one${'\n'.repeat(30)}two`, 10)).toEqual(['one\n\ntwo']);
    expect(splitMessage(`one\n${' '.repeat(30)}\ntwo`, 10)).toEqual(['one', 'two']);
  });
});

describe('whatever a text looks like', () => {
  /** The same texts at every run, each unlike the others: words, lines and paragraphs. */
  function texts(count: number): string[] {
    let seed = 7;
    const upTo = (most: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * most) + 1;
    };
    let word = 0;
    const words = () =>
      Array.from({ length: upTo(9) }, () => `${++word}`.padEnd(upTo(12), 'x')).join(' ');
    const paragraph = () => Array.from({ length: upTo(5) }, words).join('\n');
    return Array.from({ length: count }, () =>
      Array.from({ length: upTo(6) }, paragraph).join('\n\n')
    );
  }
  const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);

  it.each([20, 33, 80, 200])('Discord takes every part of up to %d characters', (most) => {
    for (const text of texts(200)) {
      const parts = splitMessage(text, most);

      for (const part of parts) {
        expect(part.length, JSON.stringify(part)).toBeLessThanOrEqual(most);
        expect(part.trim()).not.toBe('');
      }
      // Every word is there once, in its place.
      expect(parts.flatMap(wordsOf)).toEqual(wordsOf(text));
    }
  });
});
