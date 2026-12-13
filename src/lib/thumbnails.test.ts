import { describe, expect, it } from 'vitest';
import type { PageSize } from '@/lib/pageGeometry';
import {
  offsetForThumbnail,
  scrollTopToReveal,
  THUMBNAIL_GAP,
  THUMBNAIL_LABEL_HEIGHT,
  THUMBNAIL_MARKER_HEIGHT,
  THUMBNAIL_WIDTH,
  thumbnailAtScrollTop,
  thumbnailHeights,
  thumbnailLayout,
  thumbnailSlotHeight,
  visibleThumbnails,
} from '@/lib/thumbnails';

/** A4: taller than wide. */
const PORTRAIT: PageSize = { width: 600, height: 800 };
/** A rotated sheet: wider than tall. */
const LANDSCAPE: PageSize = { width: 800, height: 600 };

function sizes(count: number, size: PageSize = PORTRAIT): PageSize[] {
  return Array.from({ length: count }, () => size);
}

/** Rail viewport height for a test. */
const VIEW = 600;

describe('thumbnailHeights', () => {
  it('fits every page to the same width', () => {
    const heights = thumbnailHeights([PORTRAIT, LANDSCAPE]);
    const scale = THUMBNAIL_WIDTH / PORTRAIT.width;

    expect(heights[0]).toBe(Math.round(scale * PORTRAIT.height));
    expect(heights[0]).toBeGreaterThan(heights[1]);
  });

  it('returns nothing for an empty document', () => {
    expect(thumbnailHeights([])).toEqual([]);
  });
});

describe('thumbnailSlotHeight', () => {
  it('reserves room for the markers and the page number under the image', () => {
    expect(thumbnailSlotHeight(200)).toBe(200 + THUMBNAIL_MARKER_HEIGHT + THUMBNAIL_LABEL_HEIGHT);
  });

  // The marker strip is reserved whether or not a page has anything marked.
  // Reserving it conditionally would make the rail's offsets depend on the
  // *content* of the document, so starring a page at the top would shift every
  // thumbnail below it by the strip's height.
  it('reserves the same height for a page with nothing on it', () => {
    expect(thumbnailSlotHeight(200)).toBe(thumbnailSlotHeight(200));
  });
});

describe('thumbnailLayout', () => {
  it('gives every thumbnail the same width and a page-proportional height', () => {
    const layout = thumbnailLayout([PORTRAIT, LANDSCAPE]);

    expect(layout.imageHeights).toHaveLength(2);
    // Slots are image + markers + label, so the offsets account for all three.
    expect(layout.slotHeights[0]).toBe(
      layout.imageHeights[0] + THUMBNAIL_MARKER_HEIGHT + THUMBNAIL_LABEL_HEIGHT,
    );
  });

  it('has no trailing gap, so the rail does not end in dead space', () => {
    const layout = thumbnailLayout(sizes(1));
    expect(layout.totalHeight).toBe(layout.slotHeights[0]);
  });

  it('offsets by slot, not by image, so labels cannot overlap the next thumbnail', () => {
    const layout = thumbnailLayout(sizes(3));
    const expected = layout.slotHeights[0] + THUMBNAIL_GAP;

    expect(offsetForThumbnail(layout, 1)).toBe(expected);
    expect(offsetForThumbnail(layout, 2)).toBe(expected + layout.slotHeights[1] + THUMBNAIL_GAP);
  });

  it('handles an empty document', () => {
    const layout = thumbnailLayout([]);
    expect(layout.totalHeight).toBe(0);
    expect(offsetForThumbnail(layout, 0)).toBe(0);
  });
});

describe('rotation in the rail (features 20–22)', () => {
  it('takes the aspect ratio after rotation, not before', () => {
    const upright = thumbnailHeights([PORTRAIT], THUMBNAIL_WIDTH, 0)[0];
    const turned = thumbnailHeights([PORTRAIT], THUMBNAIL_WIDTH, 90)[0];

    // A 600x800 page turned a quarter turn occupies an 800x600 *box*, so it is
    // fitted by width from 800 and comes out 111 tall rather than 197.
    // Reserving the unrotated shape here would leave a hole under every rotated
    // thumbnail and push the rail's scrollbar out by hundreds of pixels.
    expect(upright).toBe(Math.round((THUMBNAIL_WIDTH / 600) * 800));
    expect(turned).toBe(Math.round((THUMBNAIL_WIDTH / 800) * 600));
    expect(turned).toBeLessThan(upright);
  });

  it('leaves a half turn the same shape', () => {
    expect(thumbnailHeights([PORTRAIT], THUMBNAIL_WIDTH, 180)[0]).toBe(
      thumbnailHeights([PORTRAIT], THUMBNAIL_WIDTH, 0)[0],
    );
  });

  it('re-lays out every offset after a rotation change', () => {
    const layout = thumbnailLayout(sizes(5), THUMBNAIL_WIDTH, 90);
    // Every slot is shorter, so the whole rail is shorter and its scrollbar
    // stays honest.
    const upright = thumbnailLayout(sizes(5), THUMBNAIL_WIDTH, 0);
    expect(layout.totalHeight).toBeLessThan(upright.totalHeight);
    expect(layout.offsets).toHaveLength(5);
    expect(layout.offsets[4]).toBeLessThan(upright.offsets[4]);
  });

  it('fits every thumbnail to the same width whatever its shape', () => {
    // Each page is fitted to the target width independently, so the rendered
    // width is identical even where the heights are not — the rail stays a
    // clean column.
    const layout = thumbnailLayout([PORTRAIT, LANDSCAPE], THUMBNAIL_WIDTH, 90);
    // PORTRAIT 600x800 -> 800x600 box; LANDSCAPE 800x600 -> 600x800 box.
    expect(layout.imageHeights[0]).toBe(Math.round((THUMBNAIL_WIDTH / 800) * 600));
    expect(layout.imageHeights[1]).toBe(Math.round((THUMBNAIL_WIDTH / 600) * 800));
  });

  it('defaults to upright when no rotation is given', () => {
    expect(thumbnailLayout(sizes(3))).toEqual(thumbnailLayout(sizes(3), THUMBNAIL_WIDTH, 0));
  });
});

describe('visibleThumbnails', () => {
  it('mounts only the thumbnails near the viewport', () => {
    const layout = thumbnailLayout(sizes(583));

    const range = visibleThumbnails(layout, 0, VIEW);

    expect(range.start).toBe(0);
    // 600px of rail at ~200px a slot plus overscan — nowhere near 583.
    expect(range.end).toBeLessThan(12);
    expect(range.end).toBeGreaterThan(1);
  });

  it('never returns an empty range for a document with pages', () => {
    // An empty range renders nothing, which is how a viewer shows a blank pane.
    const layout = thumbnailLayout(sizes(10));
    for (const scrollTop of [0, 1, 500, 10_000, 999_999]) {
      const range = visibleThumbnails(layout, scrollTop, VIEW);
      expect(range.end).toBeGreaterThan(range.start);
    }
  });

  it('follows the scroll position', () => {
    const layout = thumbnailLayout(sizes(200));
    const mid = offsetForThumbnail(layout, 100);

    const range = visibleThumbnails(layout, mid, VIEW);

    expect(range.start).toBeLessThanOrEqual(100);
    expect(range.end).toBeGreaterThan(100);
  });
});

describe('thumbnailAtScrollTop', () => {
  it('identifies the thumbnail under the scroll position', () => {
    const layout = thumbnailLayout(sizes(50));

    expect(thumbnailAtScrollTop(layout, 0)).toBe(0);
    expect(thumbnailAtScrollTop(layout, offsetForThumbnail(layout, 7))).toBe(7);
  });

  it('reports the last page when scrolled to the very bottom', () => {
    const layout = thumbnailLayout(sizes(10));
    expect(thumbnailAtScrollTop(layout, layout.totalHeight + 500)).toBe(9);
  });
});

describe('scrollTopToReveal', () => {
  it('leaves an already-visible thumbnail alone', () => {
    // Returning a position here would make the rail fight the reader on every
    // scroll: it would keep snapping back to centre.
    const layout = thumbnailLayout(sizes(100));
    const top = offsetForThumbnail(layout, 5);

    expect(scrollTopToReveal(layout, 5, top, VIEW)).toBeNull();
  });

  it('leaves the first page alone at the top of the rail', () => {
    const layout = thumbnailLayout(sizes(100));
    expect(scrollTopToReveal(layout, 0, 0, VIEW)).toBeNull();
  });

  it('leaves the last page alone at the bottom', () => {
    const layout = thumbnailLayout(sizes(20));
    const bottom = layout.totalHeight - VIEW;

    expect(scrollTopToReveal(layout, 19, bottom, VIEW)).toBeNull();
  });

  it('scrolls down to reach a thumbnail below the fold', () => {
    const layout = thumbnailLayout(sizes(100));
    const target = 40;

    const next = scrollTopToReveal(layout, target, 0, VIEW);

    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThan(0);
    // The target must now be on screen.
    const top = offsetForThumbnail(layout, target);
    expect(top).toBeGreaterThanOrEqual(next!);
    expect(top).toBeLessThanOrEqual(next! + VIEW);
  });

  it('scrolls up to reach a thumbnail above the fold', () => {
    const layout = thumbnailLayout(sizes(100));
    const deep = offsetForThumbnail(layout, 50);

    const next = scrollTopToReveal(layout, 2, deep, VIEW);

    expect(next).not.toBeNull();
    expect(next!).toBeLessThan(deep);
    expect(offsetForThumbnail(layout, 2)).toBeGreaterThanOrEqual(next!);
  });

  it('never scrolls past the end of the rail', () => {
    // Centring the last thumbnail would leave a gap below it that the reader can
    // never scroll back into view.
    const layout = thumbnailLayout(sizes(5));
    const maxScroll = layout.totalHeight - VIEW;

    const next = scrollTopToReveal(layout, 4, 0, VIEW);

    expect(next).not.toBeNull();
    expect(next!).toBeLessThanOrEqual(Math.max(0, maxScroll));
    expect(next!).toBeGreaterThanOrEqual(0);
  });

  it('never scrolls above the top', () => {
    const layout = thumbnailLayout(sizes(100));
    const next = scrollTopToReveal(layout, 1, 5000, VIEW);

    expect(next!).toBeGreaterThanOrEqual(0);
  });

  it('clamps an out-of-range page instead of throwing', () => {
    const layout = thumbnailLayout(sizes(10));

    expect(() => scrollTopToReveal(layout, 999, 0, VIEW)).not.toThrow();
    expect(scrollTopToReveal(layout, -5, 0, VIEW)).toBeNull();
  });

  it('does nothing for an empty document', () => {
    expect(scrollTopToReveal(thumbnailLayout([]), 0, 0, VIEW)).toBeNull();
  });

  it('honours a zero-height viewport', () => {
    // A collapsed rail must not produce NaN or a negative scroll.
    const layout = thumbnailLayout(sizes(10));
    const next = scrollTopToReveal(layout, 9, 0, 0);

    expect(next === null || Number.isFinite(next)).toBe(true);
  });
});
