import { describe, expect, it, beforeEach } from 'vitest';
import { IMAGE_OPERATOR_NAMES, hasImageOperators, registerImageOperators } from '@/lib/pageImages';

/**
 * The tint has to leave artwork alone, and the only signal that says whether a
 * page *has* artwork is its operator list. These tests pin the decision, because
 * getting it wrong in either direction is visible: invert artwork and a
 * photograph becomes a negative.
 */

const PAINT_IMAGE = 85;
const PAINT_INLINE_IMAGE = 86;
const PAINT_MASK = 83;
const BEGIN_IMAGE_DATA = 64;
const SHOW_TEXT = 41;
const SET_FILL_RGB = 12;
const SAVE = 10;

/** A plausible operator id set for a page of prose. */
const TEXT_ONLY = [SAVE, SET_FILL_RGB, SHOW_TEXT, SHOW_TEXT, SHOW_TEXT];

beforeEach(() => {
  // Stand in for the real OPS export; the numbers are PDF.js's.
  registerImageOperators({
    paintImageXObject: PAINT_IMAGE,
    paintInlineImageXObject: PAINT_INLINE_IMAGE,
    paintImageXObjectRepeat: 88,
    paintImageMaskXObject: PAINT_MASK,
    paintImageMaskXObjectRepeat: 89,
    paintInlineImageXObjectGroup: 87,
    paintImageXObjectGroup: 88,
    paintImageMaskXObjectGroup: 84,
    beginImageData: BEGIN_IMAGE_DATA,
  });
});

describe('hasImageOperators', () => {
  it('finds a page that is only text', () => {
    expect(hasImageOperators(TEXT_ONLY)).toBe(false);
  });

  it('finds a page that paints an image', () => {
    expect(hasImageOperators([...TEXT_ONLY, PAINT_IMAGE])).toBe(true);
  });

  it('finds an image painted before any text', () => {
    // Cover art is usually first; order must not matter.
    expect(hasImageOperators([PAINT_IMAGE, ...TEXT_ONLY])).toBe(true);
  });

  it('treats an inline image as an image', () => {
    expect(hasImageOperators([...TEXT_ONLY, PAINT_INLINE_IMAGE])).toBe(true);
  });

  it('treats a stencil mask as artwork', () => {
    // Image masks paint letterforms and shading as bitmaps. Inverting those
    // damages a diagram just as much as inverting a photograph.
    expect(hasImageOperators([...TEXT_ONLY, PAINT_MASK])).toBe(true);
  });

  it('treats an ImageData block as artwork', () => {
    expect(hasImageOperators([BEGIN_IMAGE_DATA])).toBe(true);
  });

  it('finds an image among many text operations', () => {
    const mixed = [];
    for (let i = 0; i < 200; i++) mixed.push(SHOW_TEXT);
    mixed.push(PAINT_IMAGE);
    expect(hasImageOperators(mixed)).toBe(true);
  });

  it('reads every element of a large list', () => {
    // The scan is linear over an array that can be tens of thousands long on a
    // complex page; a short-circuit bug would only show on big pages.
    const big = new Array(50_000).fill(SHOW_TEXT);
    big[40_000] = PAINT_IMAGE;
    expect(hasImageOperators(big)).toBe(true);
  });

  it('treats an absent or empty list as no images', () => {
    // The caller only asks about a page it is about to render, so an empty list
    // means "not analysed" rather than "definitely text".
    expect(hasImageOperators([])).toBe(false);
    expect(hasImageOperators(null)).toBe(false);
    expect(hasImageOperators(undefined)).toBe(false);
  });

  it('assumes images when the operator table is unknown', () => {
    // Failing toward "assume there are images" leaves a page untinted, which is
    // recoverable. Assuming "no images" would invert artwork on a technicality.
    registerImageOperators(undefined);
    // Force the cache to rebuild with no table available.
    registerImageOperators({});
    expect(hasImageOperators(TEXT_ONLY)).toBe(true);
  });
});

describe('the operator name list', () => {
  it('covers every image-painting operator PDF.js defines', () => {
    // A missing name means a family of images gets inverted unchecked.
    for (const name of [
      'paintImageXObject',
      'paintInlineImageXObject',
      'paintImageXObjectRepeat',
      'paintImageMaskXObject',
      'paintImageMaskXObjectRepeat',
      'paintInlineImageXObjectGroup',
      'paintImageXObjectGroup',
      'paintImageMaskXObjectGroup',
      'beginImageData',
    ]) {
      expect(IMAGE_OPERATOR_NAMES).toContain(name);
    }
  });
});
