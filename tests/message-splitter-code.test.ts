import { describe, it, expect } from 'vitest';
import { splitMessage, SAFE_LENGTH } from '../src/utils/message-splitter.js';

describe('splitWithCodeBlocks (via splitMessage)', () => {
  it('keeps leading text and a fitting code block together before overflowing trailing text', () => {
    const before = 'hi ';
    const code = '```js\na\n```';
    const after = '0123456789abcdef';

    expect(splitMessage(before + code + after, 20)).toEqual([
      'hi ```js\na\n```',
      '0123456789abcdef',
    ]);
  });

  it('splits adjacent code blocks with no surrounding text', () => {
    const code1 = '```js\n123\n```';
    const code2 = '```js\n456\n```';

    expect(splitMessage(code1 + code2, 20)).toEqual([code1, code2]);
  });

  it('keeps leading text and code block together when their combined length equals maxLength', () => {
    const before = 'abc';
    const code = '```js\nx\n```';
    const after = 'end';

    expect(splitMessage(before + code + after, 14)).toEqual([
      'abc```js\nx\n```',
      'end',
    ]);
  });

  it('separates leading text and code block when their combined length exceeds maxLength by one', () => {
    const before = 'abcd';
    const code = '```js\nx\n```';

    expect(splitMessage(before + code, 14)).toEqual(['abcd', '```js\nx\n```']);
  });

  it('flushes preceding text and splits an oversized code block by lines', () => {
    const before = 'intro';
    const code = '```js\nline1\nline2\nline3\n```';

    expect(splitMessage(before + code, 18)).toEqual([
      'intro',
      '```js\nline1\n```',
      '```js\nline2\n```',
      '```js\nline3\n```',
    ]);
  });

  it('splits an oversized code block at the start of the message without emitting an empty chunk', () => {
    const code = '```js\nline1\nline2\nline3\n```';

    expect(splitMessage(code, 18)).toEqual([
      '```js\nline1\n```',
      '```js\nline2\n```',
      '```js\nline3\n```',
    ]);
  });

  it('keeps a code block intact when its length equals maxLength', () => {
    const code = '```js\nline1\n```';
    const after = 'x';

    expect(splitMessage(code + after, 15)).toEqual(['```js\nline1\n```', 'x']);
  });

  it('appends the first paragraph of overflowing trailing text when it fits with the current code block', () => {
    const code = '```js\na\n```';
    const after = 'ok\n\nsecond paragraph\n\nthird';

    expect(splitMessage(code + after, 20)).toEqual([
      '```js\na\n```\nok',
      'second paragraph',
      'third',
    ]);
  });

  it('appends the first paragraph of overflowing trailing text at the exact maxLength boundary', () => {
    const code = '```js\na\n```';
    const after = '12345678\n\nsecond paragraph';

    expect(splitMessage(code + after, 20)).toEqual([
      '```js\na\n```\n12345678',
      'second paragraph',
    ]);
  });

  it('appends trailing text when it fits in the remaining space after a code block', () => {
    const before = '0123456789abc';
    const code = '```js\na\n```';
    const after = 'end';

    expect(splitMessage(before + code + after, 20)).toEqual([
      '0123456789abc',
      '```js\na\n```\nend',
    ]);
  });

  it('appends trailing text at the exact available space boundary', () => {
    const before = '0123456789abc';
    const code = '```js\na\n```';
    const after = '12345678';

    expect(splitMessage(before + code + after, 20)).toEqual([
      '0123456789abc',
      '```js\na\n```\n12345678',
    ]);
  });

  it('does not emit an empty chunk for whitespace-only text before a code block that does not fit with it', () => {
    const before = '   \n';
    const code = '```js\n1234567890\n```';

    expect(splitMessage(before + code, 20)).toEqual(['```js\n1234567890\n```']);
  });

  it('does not emit an empty chunk for whitespace-only text before an oversized code block', () => {
    const before = '   \n';
    const code = '```js\nline1\nline2\n```';

    expect(splitMessage(before + code, 18)).toEqual([
      '```js\nline1\n```',
      '```js\nline2\n```',
    ]);
  });
});

describe('a code block longer than a message', () => {
  /** A function of eighty statements, too long for one message. */
  const statements = Array.from({ length: 80 }, (_, i) => `const value${i} = compute(${i});`);

  /** The code in the parts, without their fences and the language. */
  const code = (chunks: string[]) =>
    chunks.map((chunk) => chunk.replace(/^```[\w+.#-]*\n/, '').replace(/\n```$/, ''));

  it('keeps a last line that ends in the fence', () => {
    const answer = ['```js', ...statements, 'return total;```'].join('\n');

    const chunks = splitMessage(answer);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.at(-1)).toContain('return total;');
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(SAFE_LENGTH);
      expect(chunk.startsWith('```js\n') && chunk.endsWith('```')).toBe(true);
    }
  });

  it('keeps every line, the blank ones too, when the fence stands by itself', () => {
    const lines = [...statements, '', 'return total;'];
    const answer = ['```js', ...lines, '```'].join('\n');

    expect(code(splitMessage(answer)).join('\n')).toBe(lines.join('\n'));
  });

  it('cuts a line longer than a message into parts that Discord takes', () => {
    // Minified, as an assistant quotes it when it was given that way.
    const line = JSON.stringify(Array.from({ length: 400 }, (_, id) => ({ id })));
    expect(line.length).toBeGreaterThan(3000);

    const chunks = splitMessage(`Here it is:\n\`\`\`json\n${line}\n\`\`\`\nThat is all.`);

    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(SAFE_LENGTH);
    expect(chunks).not.toContain('```json\n```');
    expect(chunks[0]).toBe('Here it is:');
    expect(chunks.at(-1)).toBe('That is all.');
    expect(code(chunks.slice(1, -1)).join('')).toBe(line);
  });

  it('counts the line break between two lines', () => {
    const block = '```js\nabcd\nefgh\n```';

    expect(splitMessage(block, block.length)).toEqual([block]);
    expect(splitMessage(block, block.length - 1)).toEqual([
      '```js\nabcd\n```',
      '```js\nefgh\n```',
    ]);
  });

  it('takes a block on one line for code, not for the name of a language', () => {
    const line = 'x=1;'.repeat(1000);

    const chunks = splitMessage(`\`\`\`${line}\`\`\``);

    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(SAFE_LENGTH);
    expect(code(chunks).join('')).toBe(line);
  });

  it('takes a first line too long for a language for code', () => {
    const line = 'A'.repeat(4000);

    const chunks = splitMessage(`\`\`\`\n${line}\nB\n\`\`\``);
    const unnamed = splitMessage(`\`\`\`${line}\nB\n\`\`\``);

    for (const chunk of unnamed) expect(chunk.length).toBeLessThanOrEqual(SAFE_LENGTH);
    expect(unnamed).toEqual(chunks);
  });

  it('does not cut through an emoji, in code or in a long word', () => {
    // An odd number of code units in front, so that a cut would fall inside one.
    const line = `a${'🎮'.repeat(1500)}`;

    for (const answer of [`\`\`\`\n${line}\n\`\`\``, line]) {
      const chunks = splitMessage(answer);
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(SAFE_LENGTH);
        expect(chunk.isWellFormed()).toBe(true);
      }
      expect(chunks.join('').match(/🎮/gu)).toHaveLength(1500);
    }
  });
});
