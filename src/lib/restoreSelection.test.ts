import { afterEach, describe, expect, it } from 'vitest';
import { restoreTextSelection } from '@/lib/restoreSelection';

/**
 * Feature 65: putting the saved passage back on screen, pinned.
 */

function mountLayer(html: string): HTMLElement {
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  layer.innerHTML = html;
  document.body.appendChild(layer);
  return layer;
}

afterEach(() => {
  document.body.innerHTML = '';
  window.getSelection()?.removeAllRanges();
});

describe('restoreTextSelection (feature 65)', () => {
  it('re-selects an exact single-node passage', () => {
    const layer = mountLayer('<span>The quick brown fox jumps.</span>');
    expect(restoreTextSelection(layer, 'quick brown')).toBe(true);
    expect(window.getSelection()?.toString()).toBe('quick brown');
  });

  it('matches across hard line breaks inside one node', () => {
    const layer = mountLayer('<span>The quick\nbrown   fox.</span>');
    expect(restoreTextSelection(layer, 'quick brown fox')).toBe(true);
    expect(window.getSelection()?.toString()).toBe('quick\nbrown   fox');
  });

  it('trims the needle’s surrounding whitespace', () => {
    const layer = mountLayer('<span>alpha beta gamma</span>');
    expect(restoreTextSelection(layer, '   beta   ')).toBe(true);
    expect(window.getSelection()?.toString()).toBe('beta');
  });

  it('returns false when the passage is split across runs', () => {
    const layer = mountLayer('<span>quick brown</span><span> fox</span>');
    // "brown fox" spans two nodes; one node must hold it.
    expect(restoreTextSelection(layer, 'brown fox')).toBe(false);
    // "quick brown" does fit one node.
    expect(restoreTextSelection(layer, 'quick brown')).toBe(true);
  });

  it('returns false for unknown text', () => {
    const layer = mountLayer('<span>only this</span>');
    expect(restoreTextSelection(layer, 'not present')).toBe(false);
  });

  it('returns false for an empty needle or layer', () => {
    const layer = mountLayer('<span>content</span>');
    expect(restoreTextSelection(layer, '   ')).toBe(false);
    expect(restoreTextSelection(null, 'content')).toBe(false);
    const empty = mountLayer('');
    expect(restoreTextSelection(empty, 'anything')).toBe(false);
  });

  it('selects the right occurrence when the passage repeats', () => {
    const layer = mountLayer('<span>again and again</span>');
    expect(restoreTextSelection(layer, 'again')).toBe(true);
    expect(window.getSelection()?.toString()).toBe('again');
  });
});
