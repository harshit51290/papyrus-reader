import { describe, expect, it } from 'vitest';
import { selectionToPlainText, toPlainText } from '@/lib/plainText';

/**
 * Feature 57: the clipboard-safe, line-preserving text, pinned.
 */

describe('toPlainText (feature 57)', () => {
  it('keeps single line breaks', () => {
    expect(toPlainText('one\ntwo\nthree')).toBe('one\ntwo\nthree');
  });

  it('normalises Windows and classic Mac line endings to LF', () => {
    expect(toPlainText('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });

  it('drops trailing whitespace per line but keeps leading indent', () => {
    expect(toPlainText('  indented   \nnext  ')).toBe('  indented\nnext');
  });

  it('collapses runs of blank lines to a single blank line', () => {
    expect(toPlainText('a\n\n\n\nb')).toBe('a\n\nb');
    expect(toPlainText('a\n\n\nb')).toBe('a\n\nb');
    expect(toPlainText('a\n\nb')).toBe('a\n\nb');
  });

  it('removes leading and trailing blank lines', () => {
    expect(toPlainText('\n\nhello\n\n')).toBe('hello');
    expect(toPlainText('\n')).toBe('');
  });

  it('preserves single spaces and punctuation inside lines', () => {
    expect(toPlainText('Hello,  world!  a→b — c')).toBe('Hello,  world!  a→b — c');
  });

  it('expands tabs to two spaces', () => {
    expect(toPlainText('a\tb')).toBe('a  b');
  });

  it('empty input yields empty output', () => {
    expect(toPlainText('')).toBe('');
  });

  it('a PDF-style extraction with page-break spacing round-trips readably', () => {
    const extracted = 'Chapter 1\n\n\n\nThe quick brown fox.\nThe lazy dog.\n\n\n\nChapter 2';
    expect(toPlainText(extracted)).toBe(
      'Chapter 1\n\nThe quick brown fox.\nThe lazy dog.\n\nChapter 2',
    );
  });
});

describe('selectionToPlainText (feature 57)', () => {
  it('returns null for nothing selected', () => {
    expect(selectionToPlainText(null)).toBeNull();
    expect(selectionToPlainText(undefined)).toBeNull();
    expect(selectionToPlainText('')).toBeNull();
    expect(selectionToPlainText('   \n  ')).toBeNull();
  });

  it('returns the normalised text otherwise', () => {
    expect(selectionToPlainText('a\r\nb')).toBe('a\nb');
  });
});
