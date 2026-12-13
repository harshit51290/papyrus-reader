import { describe, expect, it } from 'vitest';
import { bionicHighlight, bionicTokens, bionicWeight } from '@/lib/bionic';

describe('bionicWeight (feature 142)', () => {
  it('emphasises a word', () => {
    expect(bionicWeight('word', 1).strong).toBe(true);
  });

  it('keeps the word it was given', () => {
    expect(bionicWeight('Word', 1).text).toBe('Word');
  });

  it('never emphasises a punctuation-only token', () => {
    // Bolding punctuation buys nothing and costs the eye a target.
    expect(bionicWeight('...', 1).strong).toBe(false);
    expect(bionicWeight('--', 1).strong).toBe(false);
    expect(bionicWeight('(', 1).strong).toBe(false);
  });

  it('never emphasises an emoji', () => {
    expect(bionicWeight('👋', 1).strong).toBe(false);
  });

  it('emphasises nothing at zero intensity', () => {
    expect(bionicWeight('word', 0).strong).toBe(false);
  });
});

describe('bionicHighlight (feature 142)', () => {
  it('bolds the first half of the word, rounded up', () => {
    expect(bionicHighlight('word', 1)).toEqual({ prefix: 'wo', suffix: 'rd' });
    expect(bionicHighlight('words', 1)).toEqual({ prefix: 'wor', suffix: 'ds' });
    expect(bionicHighlight('reading', 1)).toEqual({ prefix: 'read', suffix: 'ing' });
  });

  it('bolds a one-character word entirely', () => {
    // Half of "a" rounded up is still "a".
    expect(bionicHighlight('a', 1)).toEqual({ prefix: 'a', suffix: '' });
  });

  it('keeps a one-character word whole at any intensity above zero', () => {
    expect(bionicHighlight('a', 0.25)).toEqual({ prefix: 'a', suffix: '' });
  });

  it('bolds nothing at zero intensity', () => {
    expect(bionicHighlight('word', 0)).toEqual({ prefix: '', suffix: 'word' });
  });

  it('clamps the intensity, so a slider past the end cannot bold the whole word', () => {
    // Above the classic rule there is nothing more of the word to bold.
    expect(bionicHighlight('word', 5)).toEqual(bionicHighlight('word', 1));
    expect(bionicHighlight('word', -3)).toEqual({ prefix: '', suffix: 'word' });
  });

  it('shortens the bolded portion as the intensity drops', () => {
    expect(bionicHighlight('reading', 0.5).prefix.length).toBeLessThan(
      bionicHighlight('reading', 1).prefix.length,
    );
  });

  it('always splits the word into a prefix and a suffix', () => {
    for (const word of ['a', 'to', 'the', 'extraordinary', 'w']) {
      const { prefix, suffix } = bionicHighlight(word, 1);
      expect(prefix + suffix).toBe(word);
    }
  });
});

describe('bionicTokens (features 142–143)', () => {
  it('reproduces the input exactly when the tokens are joined', () => {
    // The one assertion that matters most: a bionic page has to read
    // identically to a plain one, with the same spacing, the same line
    // breaks and the same punctuation.
    const source =
      'Hello, world!\nSecond line — with a dash.\nEmoji 👋 and accents: café.\n\nA new paragraph.';
    const tokens = bionicTokens(source, 1);
    expect(tokens.map((token) => token.text).join('')).toBe(source);
  });

  it('reproduces the input exactly with punctuation, newlines and emoji', () => {
    const source = '  Hello, world!  \n\n👋👋 — café — naïve\n';
    const tokens = bionicTokens(source, 0.5);
    expect(tokens.map((token) => token.text).join('')).toBe(source);
  });

  it('reproduces an empty input as no tokens', () => {
    expect(bionicTokens('', 1)).toHaveLength(0);
  });

  it('separates words from the punctuation around them', () => {
    const tokens = bionicTokens('Hi, there.', 1);
    expect(tokens.map((token) => token.kind)).toEqual(['word', 'text', 'word', 'text']);
    expect(tokens[0].kind === 'word' && tokens[0].text).toBe('Hi');
    expect(tokens[1].kind === 'text' && tokens[1].text).toBe(', ');
  });

  it('splits each word into a bolded prefix and the rest', () => {
    const tokens = bionicTokens('Hello, world!', 1);
    const hello = tokens[0];
    const world = tokens[2];
    if (hello.kind !== 'word' || world.kind !== 'word') throw new Error('expected word tokens');
    expect(hello.prefix).toBe('Hel');
    expect(hello.suffix).toBe('lo');
    expect(world.prefix).toBe('wor');
    expect(world.suffix).toBe('ld');
  });

  it('bolds nothing when the intensity is zero', () => {
    const tokens = bionicTokens('Hello, world!', 0);
    for (const token of tokens) {
      if (token.kind !== 'word') continue;
      expect(token.prefix).toBe('');
      expect(token.suffix).toBe(token.text);
    }
  });

  it('treats a punctuation-only stretch as one plain run', () => {
    const tokens = bionicTokens('... --- 👋', 1);
    expect(tokens.every((token) => token.kind === 'text')).toBe(true);
    expect(tokens.map((token) => token.text).join('')).toBe('... --- 👋');
  });
});
