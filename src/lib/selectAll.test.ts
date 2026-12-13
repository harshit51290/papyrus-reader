import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selectAllTextOnPage } from '@/lib/selectAll';

/**
 * Feature 54: Ctrl+A selects the page's text layer, not the whole app.
 */

/** Mount a minimal DOM with two pages. */
function mountFixture(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = `
    <div data-page-number="1">
      <div class="textLayer"><span>First page text.</span></div>
    </div>
    <div data-page-number="2">
      <div class="textLayer"><span>Second page text.</span></div>
    </div>
    <aside>Panel that must not be selected</aside>
  `;
  document.body.appendChild(root);
  return root;
}

beforeEach(() => {
  window.getSelection()?.removeAllRanges();
});

afterEach(() => {
  document.body.innerHTML = '';
  window.getSelection()?.removeAllRanges();
});

describe('selectAllTextOnPage (feature 54)', () => {
  it('selects only the current page’s text', () => {
    const root = mountFixture();
    expect(selectAllTextOnPage(root, 1)).toBe(true);
    const text = window.getSelection()?.toString() ?? '';
    expect(text).toContain('First page text.');
    expect(text).not.toContain('Second page text.');
    expect(text).not.toContain('Panel that must not be selected');
  });

  it('selects the second page when that is the current page', () => {
    const root = mountFixture();
    expect(selectAllTextOnPage(root, 2)).toBe(true);
    const text = window.getSelection()?.toString() ?? '';
    expect(text).toContain('Second page text.');
    expect(text).not.toContain('First page text.');
  });

  it('falls back to every text layer for an out-of-range page (spread = both pages)', () => {
    const root = mountFixture();
    expect(selectAllTextOnPage(root, 99)).toBe(true);
    const text = window.getSelection()?.toString() ?? '';
    expect(text).toContain('First page text.');
    expect(text).toContain('Second page text.');
  });

  it('page 0 selects every layer under the root', () => {
    const root = mountFixture();
    expect(selectAllTextOnPage(root, 0)).toBe(true);
    const text = window.getSelection()?.toString() ?? '';
    expect(text).toContain('First page text.');
    expect(text).toContain('Second page text.');
  });

  it('returns false when there is no text to select', () => {
    const root = document.createElement('div');
    root.innerHTML = '<div data-page-number="1"></div>';
    document.body.appendChild(root);
    expect(selectAllTextOnPage(root, 1)).toBe(false);
  });

  it('returns false for a null root rather than throwing', () => {
    expect(selectAllTextOnPage(null, 1)).toBe(false);
  });
});
