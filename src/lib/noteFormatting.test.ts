import { describe, expect, it } from 'vitest';
import { toggleBulletList, toggleInline } from '@/lib/noteFormatting';

describe('toggleInline (feature 523)', () => {
  it('wraps the selection in bold markers', () => {
    const edit = toggleInline('make this bold', 5, 9, '**');
    expect(edit.body).toBe('make **this** bold');
    expect(edit.body.slice(edit.selectionStart, edit.selectionEnd)).toBe('this');
  });

  it('wraps the selection in italic markers', () => {
    const edit = toggleInline('make this italic', 5, 9, '*');
    expect(edit.body).toBe('make *this* italic');
    expect(edit.body.slice(edit.selectionStart, edit.selectionEnd)).toBe('this');
  });

  it('unwraps when the selection itself carries the markers', () => {
    const edit = toggleInline('a **bold** word', 2, 10, '**');
    expect(edit.body).toBe('a bold word');
    expect(edit.body.slice(edit.selectionStart, edit.selectionEnd)).toBe('bold');
  });

  it('unwraps when the markers sit just outside the selection', () => {
    const edit = toggleInline('a **bold** word', 4, 8, '**');
    expect(edit.body).toBe('a bold word');
    expect(edit.body.slice(edit.selectionStart, edit.selectionEnd)).toBe('bold');
  });

  it('inserts a marker pair with the caret between them on an empty selection', () => {
    const edit = toggleInline('abc', 1, 1, '**');
    expect(edit.body).toBe('a****bc');
    expect(edit.selectionStart).toBe(3);
    expect(edit.selectionEnd).toBe(3);
  });

  it('clamps out-of-range positions instead of throwing', () => {
    const edit = toggleInline('short', -10, 999, '*');
    expect(edit.body).toBe('*short*');
  });

  it('handles italic and bold as different widths without crossing them', () => {
    const bold = toggleInline('x', 0, 1, '**');
    expect(bold.body).toBe('**x**');
    const italic = toggleInline('x', 0, 1, '*');
    expect(italic.body).toBe('*x*');
  });

  it('toggles back to plain text when applied twice', () => {
    const once = toggleInline('keep me', 0, 7, '**');
    const twice = toggleInline(once.body, once.selectionStart, once.selectionEnd, '**');
    expect(twice.body).toBe('keep me');
  });
});

describe('toggleBulletList (feature 523)', () => {
  it('prefixes every line in the selection with a list marker', () => {
    const edit = toggleBulletList('one\ntwo\nthree', 0, 11);
    expect(edit.body).toBe('- one\n- two\n- three');
  });

  it('toggles the marker off when every non-empty line is already listed', () => {
    const edit = toggleBulletList('- one\n- two', 0, 10);
    expect(edit.body).toBe('one\ntwo');
  });

  it('leaves blank lines alone', () => {
    const edit = toggleBulletList('one\n\nthree', 0, 9);
    expect(edit.body).toBe('- one\n\n- three');
  });

  it('extends to line boundaries when the selection starts mid-line', () => {
    const edit = toggleBulletList('ab\ncd', 1, 4);
    expect(edit.body).toBe('- ab\n- cd');
  });

  it('returns a selection covering the edited block', () => {
    const edit = toggleBulletList('one\ntwo', 0, 7);
    expect(edit.body.slice(edit.selectionStart, edit.selectionEnd)).toBe('- one\n- two');
  });

  it('clamps out-of-range positions instead of throwing', () => {
    const edit = toggleBulletList('abc', -5, 99);
    expect(edit.body).toBe('- abc');
  });
});
