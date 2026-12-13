import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});

// jsdom implements neither of these, and both are used by the PDF viewer
// (canvas rendering) and the reader shell (scroll geometry).
//
// The context is a stub rather than null because PDF.js's text layer measures
// glyph widths on a scratch canvas to re-position runs over substituted fonts;
// returning null there would make text-layer rendering throw.
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
  value: vi.fn(() => fake2dContext()),
  writable: true,
});

/** The slice of CanvasRenderingContext2D the PDF viewer actually calls. */
function fake2dContext() {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({
      width: text.length * 6,
      actualBoundingBoxAscent: 8,
      actualBoundingBoxDescent: 2,
    })),
  };
}

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

Object.defineProperty(window, 'ResizeObserver', {
  writable: true,
  value: vi.fn().mockImplementation(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })),
});

// jsdom implements neither of these; the outline panel uses scrollIntoView to
// keep the current section in view, and PDF.js calls scrollTo on its canvas.
Object.defineProperty(Element.prototype, 'scrollIntoView', {
  writable: true,
  value: vi.fn(),
});

Object.defineProperty(Element.prototype, 'scrollTo', {
  writable: true,
  value: vi.fn(),
});

// jsdom has no PointerEvent, which the thumbnail rail's resize handle uses.
// MouseEvent is close enough for the coordinates and cancellation it reads.
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  Object.defineProperty(window, 'PointerEvent', {
    writable: true,
    value: PointerEventPolyfill,
  });
  Object.defineProperty(globalThis, 'PointerEvent', {
    writable: true,
    value: PointerEventPolyfill,
  });
}

// jsdom implements no layout, so a Range has no box. The selection toolbar
// anchors to it, so tests need one; individual tests can override the value.
Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
  writable: true,
  value: vi.fn(() => ({
    top: 100,
    left: 200,
    width: 120,
    height: 18,
    right: 320,
    bottom: 118,
    x: 200,
    y: 100,
    toJSON: () => ({}),
  })),
});
