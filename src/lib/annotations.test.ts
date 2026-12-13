import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_TYPES,
  DEFAULT_HIGHLIGHT_COLOR,
  HIGHLIGHT_COLORS,
  MARK_TYPES,
  TYPE_BAND,
  TYPE_OPACITY,
  colorName,
  isHighlightColor,
  isLive,
  normalizeHighlightColor,
  type Annotation,
} from '@/lib/annotations';

/** The vocabulary, and the colour validation that guards the inline style. */

describe('annotation types', () => {
  it('offers exactly the marks that apply to a text selection', () => {
    // The selection popover offers the anchored marks and nothing else. Ink,
    // shapes and stamps are drawn on the page, so they have no passage to
    // apply to and are not offered here.
    expect(ANNOTATION_TYPES).toEqual(['highlight', 'underline', 'strikeout', 'squiggly', 'caret']);
  });

  it('offers only marks the app can actually create', () => {
    // The two lists have to agree: a type in the popover that the renderer
    // cannot draw is a button that does nothing.
    for (const type of ANNOTATION_TYPES) {
      expect(MARK_TYPES).toContain(type);
    }
  });

  it('labels every type', () => {
    // A type with no label renders an empty button.
    for (const type of ANNOTATION_TYPES) {
      expect(TYPE_BAND[type]).toBeDefined();
      expect(TYPE_OPACITY[type]).toBeDefined();
    }
  });
});

describe('highlight colours', () => {
  it('offers the eight presets of feature 452', () => {
    expect(HIGHLIGHT_COLORS).toHaveLength(8);
  });

  it('has no duplicate colours', () => {
    // Two swatches with the same value means one of them can never be selected.
    const values = HIGHLIGHT_COLORS.map((c) => c.value.toLowerCase());
    expect(new Set(values).size).toBe(values.length);
  });

  it('names every preset', () => {
    for (const preset of HIGHLIGHT_COLORS) {
      expect(preset.name.length).toBeGreaterThan(0);
      expect(colorName(preset.value)).toBe(preset.name);
    }
  });

  it('defaults to the first preset', () => {
    expect(DEFAULT_HIGHLIGHT_COLOR).toBe(HIGHLIGHT_COLORS[0].value);
  });

  it('recognises its own preset', () => {
    for (const preset of HIGHLIGHT_COLORS) {
      expect(isHighlightColor(preset.value)).toBe(true);
      expect(isHighlightColor(preset.value.toUpperCase())).toBe(true);
    }
  });
});

describe('isHighlightColor', () => {
  it('accepts the three hex lengths', () => {
    expect(isHighlightColor('#abc')).toBe(true);
    expect(isHighlightColor('#aabbcc')).toBe(true);
    expect(isHighlightColor('#aabbccdd')).toBe(true);
  });

  it('rejects the other two hex lengths', () => {
    expect(isHighlightColor('#ab')).toBe(false);
    expect(isHighlightColor('#abcde')).toBe(false);
  });

  it('rejects a missing hash', () => {
    expect(isHighlightColor('aabbcc')).toBe(false);
  });

  it('rejects non-hex digits', () => {
    expect(isHighlightColor('#gggggg')).toBe(false);
    expect(isHighlightColor('#12345z')).toBe(false);
  });

  it('rejects CSS functions and keywords', () => {
    // This is the check that matters: the colour is written into an inline
    // `--ann-color` custom property and ends up in a `background-color`. Without
    // validation a stored value could carry a whole extra declaration.
    expect(isHighlightColor('red')).toBe(false);
    expect(isHighlightColor('rgb(255,0,0)')).toBe(false);
    expect(isHighlightColor('hsl(0 100% 50%)')).toBe(false);
    expect(isHighlightColor('var(--accent)')).toBe(false);
  });

  it('rejects a declaration-injection attempt', () => {
    expect(isHighlightColor('#fff;background-image:url(http://evil)')).toBe(false);
    expect(isHighlightColor('#ffffff}')).toBe(false);
    expect(isHighlightColor('#ffffff;--x:1')).toBe(false);
  });

  it('rejects a non-string', () => {
    expect(isHighlightColor(null)).toBe(false);
    expect(isHighlightColor(undefined)).toBe(false);
    expect(isHighlightColor(0xfacc15)).toBe(false);
    expect(isHighlightColor({})).toBe(false);
  });
});

describe('normalizeHighlightColor', () => {
  it('passes a legal colour through, lowercased', () => {
    expect(normalizeHighlightColor('#FACC15')).toBe('#facc15');
    expect(normalizeHighlightColor('#abc')).toBe('#abc');
  });

  it('falls back to the default for anything else', () => {
    for (const bad of ['red', '#12', '', null, undefined, 42, {}]) {
      expect(normalizeHighlightColor(bad)).toBe(DEFAULT_HIGHLIGHT_COLOR);
    }
  });
});

describe('colorName', () => {
  it('matches case-insensitively', () => {
    expect(colorName('#FACC15')).toBe('Yellow');
  });

  it('returns the raw value for a custom colour', () => {
    // Feature 453: a colour the reader picked has no preset name.
    expect(colorName('#123456')).toBe('#123456');
  });
});

describe('TYPE_BAND', () => {
  it('fills the line for a highlight', () => {
    expect(TYPE_BAND.highlight).toEqual({ offset: 0, height: 1 });
  });

  it('draws underline and strikethrough as zero-height rules', () => {
    // A non-zero height here is what turns an underline into a fat translucent
    // box — a highlight in the wrong colour.
    expect(TYPE_BAND.underline.height).toBe(0);
    expect(TYPE_BAND.strikeout.height).toBe(0);
  });

  it('places the underline below the strikethrough', () => {
    // An underline at the same height as a strikethrough is not a distinct mark.
    expect(TYPE_BAND.underline.offset).toBeGreaterThan(TYPE_BAND.strikeout.offset);
  });

  it('keeps the strikethrough in the middle of the band', () => {
    expect(TYPE_BAND.strikeout.offset).toBeGreaterThan(0);
    expect(TYPE_BAND.strikeout.offset).toBeLessThan(1);
  });

  it('keeps every band inside the line box', () => {
    for (const band of Object.values(TYPE_BAND)) {
      expect(band.offset).toBeGreaterThanOrEqual(0);
      expect(band.offset).toBeLessThanOrEqual(1);
      expect(band.height).toBeGreaterThanOrEqual(0);
      expect(band.height).toBeLessThanOrEqual(1);
    }
  });
});

describe('TYPE_OPACITY', () => {
  it('uses a translucent wash for a highlight', () => {
    // Opaque would hide the glyphs underneath.
    expect(TYPE_OPACITY.highlight).toBeGreaterThan(0);
    expect(TYPE_OPACITY.highlight).toBeLessThan(1);
  });

  it('draws the rules fully opaque', () => {
    expect(TYPE_OPACITY.underline).toBe(1);
    expect(TYPE_OPACITY.strikeout).toBe(1);
  });
});

describe('isLive', () => {
  const base: Annotation = {
    id: 'a',
    document_id: 'd',
    page_number: 1,
    annotation_type: 'highlight',
    content: '',
    color: '#facc15',
    selected_text: 'x',
    rects: [],
    tags: [],
    rotation: 0,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    deleted_at: null,
    layer: '',
    geometry: { kind: 'none' },
  };

  it('is true when nothing has been deleted', () => {
    expect(isLive(base)).toBe(true);
  });

  it('is false once trashed', () => {
    expect(isLive({ ...base, deleted_at: '2026-01-02 00:00:00' })).toBe(false);
  });

  it('treats an empty string as deleted rather than live', () => {
    // SQLite's `deleted_at IS NULL` and a JS truthiness check disagree here.
    // Both halves of the system have to agree on which rows are live, or the
    // panel counts annotations the page does not paint.
    expect(isLive({ ...base, deleted_at: '' })).toBe(false);
  });
});
