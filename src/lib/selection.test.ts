import { afterEach, describe, expect, it } from 'vitest';
import {
  clearPageSelection,
  pageOf,
  readPageSelection,
  readSelectionAnchor,
  PAGE_ATTRIBUTE,
} from '@/lib/selection';

/**
 * These tests drive a real DOM selection, because that is the only place the
 * truth lives: PDF.js hands back positioned fragments, but the *browser* is what
 * resolves a drag into a range and knows the reading order the user traced.
 */

/** A page element with the text split across three spans, as a text layer does. */
function mountPage(pageNumber: number, text = 'the quick brown fox'): HTMLElement {
  const host = document.createElement('div');
  host.setAttribute(PAGE_ATTRIBUTE, String(pageNumber));
  host.style.position = 'absolute';
  // Split on the first two spaces so a real multi-fragment selection is what
  // gets measured, rather than one clean text node.
  const [head, ...rest] = text.split(' ');
  host.innerHTML =
    rest.length === 0
      ? `<span>${text}</span>`
      : `<span>${head} </span><span>${rest.slice(0, -1).join(' ')} </span><span>${rest[rest.length - 1]}</span>`;
  document.body.append(host);
  return host;
}

/** Selects the contents of `host`, as a drag across the page would. */
function selectAll(host: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(host);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

afterEach(() => {
  clearPageSelection();
  document.body.innerHTML = '';
});

describe('pageOf', () => {
  it('reads the page from the nearest ancestor', () => {
    const host = mountPage(12);
    const span = host.querySelector('span') as HTMLElement;
    expect(pageOf(span)).toBe(12);
  });

  it('resolves a text node to its parent element', () => {
    const host = mountPage(5);
    const text = host.firstChild as Text;
    expect(pageOf(text)).toBe(5);
  });

  it('returns null outside a page', () => {
    const loose = document.createElement('div');
    document.body.append(loose);
    expect(pageOf(loose)).toBeNull();
    expect(pageOf(null)).toBeNull();
  });

  it('rejects a non-numeric page attribute', () => {
    const host = document.createElement('div');
    host.setAttribute(PAGE_ATTRIBUTE, 'cover');
    document.body.append(host);
    expect(pageOf(host)).toBeNull();
  });
});

describe('readPageSelection', () => {
  it('reports the text and the page it came from', () => {
    const host = mountPage(7);
    selectAll(host);

    const selection = readPageSelection();
    expect(selection?.text).toBe('the quick brown fox');
    expect(selection?.page).toBe(7);
  });

  it('normalises the whitespace a multi-span selection picks up', () => {
    const host = mountPage(1);
    selectAll(host);

    expect(readPageSelection()?.text).toBe('the quick brown fox');
  });

  it('strips edge punctuation from the term but not from the passage', () => {
    const host = document.createElement('div');
    host.setAttribute(PAGE_ATTRIBUTE, '2');
    host.textContent = '"locus", a term';
    document.body.append(host);
    selectAll(host);

    const selection = readPageSelection();
    // Only the edges are stripped: interior punctuation belongs to the phrase,
    // and the passage itself is copied verbatim.
    expect(selection?.term).toBe('locus", a term');
    expect(selection?.text).toBe('"locus", a term');
  });

  it('uses a single quoted word as the term verbatim minus punctuation', () => {
    const host = document.createElement('div');
    host.setAttribute(PAGE_ATTRIBUTE, '2');
    host.textContent = '"locus",';
    document.body.append(host);
    selectAll(host);

    expect(readPageSelection()?.term).toBe('locus');
  });

  it('returns null for a collapsed caret', () => {
    const host = mountPage(3);
    const span = host.querySelector('span') as HTMLElement;
    const range = document.createRange();
    range.setStart(span.firstChild as Node, 0);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(readPageSelection()).toBeNull();
  });

  it('returns null when there is no selection at all', () => {
    window.getSelection()?.removeAllRanges();
    expect(readPageSelection()).toBeNull();
  });

  it('returns null for whitespace-only text', () => {
    const host = document.createElement('div');
    host.setAttribute(PAGE_ATTRIBUTE, '4');
    host.textContent = '   \n  ';
    document.body.append(host);
    selectAll(host);

    expect(readPageSelection()).toBeNull();
  });

  it('returns null for a selection made outside any page', () => {
    // Selecting in the search box or a note must not raise a page toolbar.
    const loose = document.createElement('input');
    document.body.append(loose);
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(loose);
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(readPageSelection()).toBeNull();
  });

  it('attributes a selection spanning a page break to the page it starts on', () => {
    const first = mountPage(4, 'the end of one page');
    const second = mountPage(5, 'and the start of the next');
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(second, 0);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    expect(readPageSelection()?.page).toBe(4);
  });

  it('carries a rect so the toolbar can anchor to the selection', () => {
    const host = mountPage(9);
    selectAll(host);

    const rect = readPageSelection()?.rect;
    expect(rect).toBeDefined();
    expect(Number.isFinite(rect?.top)).toBe(true);
    expect(Number.isFinite(rect?.left)).toBe(true);
    expect(Number.isFinite(rect?.width)).toBe(true);
    expect(Number.isFinite(rect?.height)).toBe(true);
  });
});

/**
 * The angle a mark has to be stored against (feature 451).
 *
 * The failure this pins is invisible: a mark stored against the wrong angle
 * still looks exactly like a mark, just on the wrong words. It happened because
 * `data-main-rotation` was assumed to be the page's own `/Rotate` when it is
 * actually the *total* angle the page is drawn at, and the reader's rotation was
 * then added to it a second time.
 */
describe('readSelectionAnchor', () => {
  /** A page that publishes its rendered rotation, as `PdfPage` does. */
  function mountRotatedPage(rotation: number, pageNumber = 1): HTMLElement {
    const host = mountPage(pageNumber);
    host.setAttribute('data-page-rotation', String(rotation));
    return host;
  }

  it('reads the page published rotation', () => {
    const host = mountRotatedPage(90);
    selectAll(host);

    expect(readSelectionAnchor()?.pageRotation).toBe(90);
  });

  it('reads zero for an upright page', () => {
    const host = mountRotatedPage(0);
    selectAll(host);

    expect(readSelectionAnchor()?.pageRotation).toBe(0);
  });

  it('does not add the reader rotation to the page angle', () => {
    // The published angle already includes it. A second addition would store
    // 180° for a page held at 90°, and every mark would land a quarter turn out.
    const host = mountRotatedPage(90);
    selectAll(host);

    const angle = readSelectionAnchor()?.pageRotation ?? 0;
    expect(angle).toBe(90);
    expect(angle).not.toBe(180);
  });

  it('falls back to the text layer attribute when the page publishes none', () => {
    // A page rendered outside `PdfPage` — the E2E harness mounts bare page
    // elements — still has to report a usable angle.
    const host = mountPage(2);
    const layer = document.createElement('div');
    layer.setAttribute('data-main-rotation', '270');
    host.append(layer);
    selectAll(host);

    expect(readSelectionAnchor()?.pageRotation).toBe(270);
  });

  it('reports zero when the page publishes no angle at all', () => {
    const host = mountPage(3);
    selectAll(host);

    expect(readSelectionAnchor()?.pageRotation).toBe(0);
  });

  it('returns an anchor with no rectangles when the range cannot be measured', () => {
    // Copy, Define and Read-aloud need only the text. Throwing away the whole
    // selection because the geometry is unavailable would take those away too.
    const host = mountRotatedPage(90);
    selectAll(host);

    const anchor = readSelectionAnchor();
    expect(anchor).not.toBeNull();
    expect(anchor!.text.length).toBeGreaterThan(0);
    expect(anchor!.quads).toEqual([]);
  });

  it('returns null for a selection outside any page', () => {
    const loose = document.createElement('div');
    document.body.append(loose);
    selectAll(loose);

    expect(readSelectionAnchor()).toBeNull();
  });
});

describe('clearPageSelection', () => {
  it('collapses the selection', () => {
    const host = mountPage(1);
    selectAll(host);
    expect(window.getSelection()?.rangeCount).toBe(1);

    clearPageSelection();

    expect(window.getSelection()?.rangeCount).toBe(0);
    expect(readPageSelection()).toBeNull();
  });

  it('is safe when nothing is selected', () => {
    window.getSelection()?.removeAllRanges();
    expect(() => clearPageSelection()).not.toThrow();
  });
});
