import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Read from disk rather than `import css from '@/index.css?raw'`: under Vitest
// the CSS plugin claims `.css` before the raw transform runs, so a raw import
// silently resolves to an empty string.
const SRC = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(SRC, 'index.css'), 'utf8');

/**
 * Every stylesheet the app loads, not just the main one.
 *
 * A rule in a separate file is subject to exactly the same purge trap as one
 * in `index.css` — Tailwind drops a class in `@layer components` whether it
 * lives in `index.css` or in a file a component imports. Reading only
 * `index.css` would let a second stylesheet become a silent hole in the guard.
 *
 * Read from disk with `fs` rather than `import.meta.glob`, for the same reason
 * `index.css` is read from disk: under Vitest the CSS plugin claims `.css`
 * before the raw transform runs, and a glob's `?raw` handling is not worth
 * depending on.
 */
const stylesheets: { path: string; css: string }[] = [
  { path: 'index.css', css },
  ...(existsSync(join(SRC, 'styles'))
    ? readdirSync(join(SRC, 'styles'))
        .filter((name) => name.endsWith('.css'))
        .sort()
        .map((name) => ({
          path: `styles/${name}`,
          css: readFileSync(join(SRC, 'styles', name), 'utf8'),
        }))
    : []),
];

/**
 * Guards a silent failure mode in the stylesheet.
 *
 * Tailwind purges rules declared inside `@layer components` whose selectors it
 * cannot find in the scanned source. That is usually what you want — dead CSS
 * should not ship — but it is exactly wrong for rules that belong to a third
 * party rather than to a component: PDF.js writes `.textLayer` and
 * `.hiddenCanvasElement` into the DOM itself, so those class names appear in no
 * component, and a production build drops the rules that make the text layer
 * work. The result is a viewer that renders correctly in dev and then silently
 * stops matching selections to glyphs once the CSS is built and minified.
 *
 * These tests keep that trap shut: anything in a Tailwind layer must be
 * referenced from a component, and anything needed by a third party must live
 * outside the layers so it cannot be purged at all.
 */

/**
 * Source a Tailwind content scan would see: components and HTML, but not tests.
 *
 * Test files are excluded deliberately — a class mentioned only in a test is
 * exactly as unused as one mentioned nowhere, and letting them count would make
 * this guard decorative.
 */
const scannedSources = Object.entries(
  import.meta.glob('/src/**/*.{ts,tsx,html}', {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
)
  .filter(([path]) => !/\.(test|spec)\.[tj]sx?$/.test(path) && !path.includes('/__tests__/'))
  .map(([, source]) => source)
  .join('\n');

/** Character ranges covered by an `@layer name { … }` block, keyed by name. */
function layerRanges(css: string): Map<string, [number, number]> {
  const ranges = new Map<string, [number, number]>();
  const pattern = /@layer\s+([a-z]+)\s*\{/g;

  for (let match = pattern.exec(css); match; match = pattern.exec(css)) {
    const start = match.index + match[0].length - 1;
    let depth = 0;
    for (let i = start; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        ranges.set(match[1], [start, i]);
        break;
      }
    }
  }
  return ranges;
}

/** The body of the `@layer components { … }` block. */
function componentsLayer(css: string): string {
  const range = layerRanges(css).get('components');
  return range ? css.slice(range[0] + 1, range[1]) : '';
}

/**
 * Class names selected by a rule block.
 *
 * A class must start with a letter: otherwise the decimal point in `0.01ms`
 * and similar values reads as a selector.
 */
function classNamesIn(block: string): string[] {
  return [
    ...new Set(
      [...block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(-?[a-zA-Z][a-zA-Z0-9_-]*)/g)].map(
        (m) => m[1],
      ),
    ),
  ];
}

describe('stylesheet integrity', () => {
  it('has a components layer to check', () => {
    expect(css).toContain('@layer components');
  });

  it('only declares layered classes that a component actually uses', () => {
    const declared = classNamesIn(componentsLayer(css));
    expect(declared.length).toBeGreaterThan(0);

    const unused = declared.filter((name) => !scannedSources.includes(name));

    // Each of these would be dropped from a production build without warning.
    expect(
      unused,
      'Classes in @layer components must be referenced from a component, or moved out of the layer',
    ).toEqual([]);
  });

  it('keeps every stylesheet free of unused layered classes', () => {
    // The same trap, in every file. A second stylesheet is subject to the same
    // content scan, so a class declared in `@layer components` there is purged
    // exactly the same way.
    for (const sheet of stylesheets) {
      const declared = classNamesIn(componentsLayer(sheet.css));
      const unused = declared.filter((name) => !scannedSources.includes(name));
      expect(
        unused,
        `${sheet.path} declares layered classes no component uses: ${unused.join(', ')}`,
      ).toEqual([]);
    }
  });

  it('keeps every third-party and runtime-assembled rule out of a Tailwind layer', () => {
    // In `index.css` these are the PDF.js and annotation class names. In any
    // other stylesheet the rule is simpler: a class that is only ever
    // assembled at runtime cannot be seen by the content scan, so it must not
    // live in a layer.
    for (const sheet of stylesheets) {
      const layers = [...layerRanges(sheet.css).values()];
      if (layers.length === 0) continue;

      const layeredBlock = (name: string) => {
        const range = layers.find(([start, end]) => {
          const block = sheet.css.slice(start, end);
          return block.includes(`.${name}`);
        });
        return range;
      };

      for (const name of ['textLayer', 'hiddenCanvasElement']) {
        if (!sheet.css.includes(`.${name}`)) continue;
        const range = layeredBlock(name);
        expect(
          range,
          `${sheet.path} puts .${name} inside @layer ${name} and it would be purged`,
        ).toBeUndefined();
      }
    }
  });

  it('keeps the PDF.js text-layer contract outside any Tailwind layer', () => {
    const layers = [...layerRanges(css).values()];
    expect(layers.length).toBeGreaterThan(0);

    // These are written into the DOM by PDF.js, not by a component, so the
    // content scan cannot see them and layering would purge the rules.
    for (const selector of ['.textLayer', '.hiddenCanvasElement']) {
      const index = css.indexOf(`${selector} {`);
      expect(index, `${selector} rule is missing from index.css`).toBeGreaterThanOrEqual(0);

      const inside = layers.find(([start, end]) => index > start && index < end);
      expect(inside, `${selector} sits inside a @layer and would be purged`).toBeUndefined();
    }
  });

  it('keeps the scratch canvas out of layout', () => {
    // PDF.js appends this to <body>; unstyled it is a visible 300x150 box.
    const rule = css.slice(css.indexOf('.hiddenCanvasElement {'));
    expect(rule).toMatch(/width:\s*0/);
    expect(rule).toMatch(/height:\s*0/);
    expect(rule).toMatch(/visibility:\s*hidden/);
  });

  it('sizes the text layer from the scale factor PDF.js writes into it', () => {
    // Runs are positioned in percent of an unscaled box; the box is scaled by
    // this custom property. Removing it detaches every run from its glyphs.
    expect(css).toContain('--scale-factor');
  });

  it('rotates the text layer for every quarter turn', () => {
    // PDF.js sizes the layer from the *unrotated* MediaBox and stamps
    // `data-main-rotation`, leaving the transform to the host. Without all four
    // of these, a turned page paints correct glyphs under a layer that reads
    // from upright coordinates — so selection, copy and Define quietly return
    // the wrong words while the page looks perfect.
    for (const angle of [90, 180, 270]) {
      expect(css, `.textLayer[data-main-rotation="${angle}"] rule is missing`).toContain(
        `.textLayer[data-main-rotation='${angle}']`,
      );
    }
    // The transforms are built from the page's own two dimensions, which React
    // supplies from the viewport.
    expect(css).toContain('--page-width');
    expect(css).toContain('--page-height');
  });

  it('keeps the page-tint rules outside any Tailwind layer', () => {
    // These class names are applied from `TINT_CLASS`, a plain object — no
    // component mentions them literally, so a content scan finds nothing and a
    // production build drops them. A dropped page filter is invisible in review
    // and reads as "the theme doesn't apply to pages" forever.
    const layers = [...layerRanges(css).values()];
    for (const selector of ['.pdf-page-invert', '.pdf-page-sepia']) {
      const index = css.indexOf(`${selector} {`);
      expect(index, `${selector} rule is missing from index.css`).toBeGreaterThanOrEqual(0);
      expect(
        layers.find(([start, end]) => index > start && index < end),
        `${selector} sits inside a @layer and would be purged`,
      ).toBeUndefined();
    }
  });

  it('filters the page box rather than the canvas alone', () => {
    // The text layer is a transparent overlay on the same box. Filtering only
    // the canvas would leave the runs unfiltered — a faint ghost of every word
    // sitting on top of the recoloured page.
    expect(css).toMatch(/\.pdf-page-invert\s*\{[^}]*filter:/);
    expect(css).toMatch(/\.pdf-page-sepia\s*\{[^}]*filter:/);
    expect(css).not.toMatch(/\.pdf-page-invert\s+canvas\s*\{/);
  });

  it('keeps the rotation rules outside any Tailwind layer', () => {
    const layers = [...layerRanges(css).values()];
    for (const angle of [90, 180, 270]) {
      const index = css.indexOf(`.textLayer[data-main-rotation='${angle}']`);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(layers.find(([start, end]) => index > start && index < end)).toBeUndefined();
    }
  });

  it('keeps the runs transparent so the canvas glyphs show through', () => {
    expect(css).toMatch(/\.textLayer span\s*\{[^}]*color:\s*transparent/);
  });
});

/**
 * Annotation rules (features 451–455).
 *
 * Same trap as above, with an extra edge: these class names are assembled from a
 * colour and a mark type at runtime, so a Tailwind scan finds *none* of them.
 * Purged from a production build, every highlight becomes an invisible div with
 * no size and no background — and the feature looks simply absent.
 */
describe('annotation styles', () => {
  it('keeps every annotation rule outside any Tailwind layer', () => {
    const layers = [...layerRanges(css).values()];
    expect(layers.length).toBeGreaterThan(0);

    for (const selector of [
      '.ann-layer',
      '.ann-quad',
      '.ann-underline',
      '.ann-strikeout',
      '.pdf-page-invert .ann-quad',
    ]) {
      const index = css.indexOf(`${selector} {`);
      expect(index, `${selector} rule is missing from index.css`).toBeGreaterThanOrEqual(0);
      expect(
        layers.find(([start, end]) => index > start && index < end),
        `${selector} sits inside a @layer and would be purged`,
      ).toBeUndefined();
    }
  });

  it('positions a mark from page fractions rather than pixels', () => {
    // Pixel geometry would put every highlight on the wrong line after one zoom
    // step. `calc(fraction * 100%)` is what makes it hold at every zoom.
    const rule = css.slice(css.indexOf('.ann-quad {'));
    expect(rule).toMatch(/left:\s*calc\(var\(--ann-x[^)]*\)\s*\*\s*100%\)/);
    expect(rule).toMatch(/width:\s*calc\(var\(--ann-w[^)]*\)\s*\*\s*100%\)/);
    expect(rule).not.toMatch(/^\s*(left|width|top|height):\s*\d+px/m);
  });

  it('reads the mark colour from a custom property', () => {
    // The colour is chosen per annotation at runtime, so it arrives as
    // `--ann-color`. A hard-coded `background` here would override it and paint
    // every mark the same colour.
    const rule = css.slice(css.indexOf('.ann-quad {'));
    expect(rule).toMatch(/background-color:\s*var\(--ann-color/);
  });

  it('blends marks differently on an inverted page', () => {
    // `multiply` on an already-dark backdrop collapses to nothing, so a dark
    // theme has to switch to `screen` or the highlight disappears entirely.
    const invert = css.slice(css.indexOf('.pdf-page-invert .ann-quad {'));
    expect(invert).toMatch(/mix-blend-mode:\s*screen/);
  });

  it('draws underline and strikethrough as rules, not filled boxes', () => {
    for (const selector of ['.ann-underline', '.ann-strikeout']) {
      const rule = css.slice(css.indexOf(`${selector} {`));
      // A translucent fill is what turns an underline into a fat highlight.
      expect(rule, `${selector} must not fill`).toMatch(/background-color:\s*transparent/);
      expect(rule, `${selector} must collapse its band`).toMatch(/--ann-band-height:\s*0/);
      expect(rule).toMatch(/border-/);
    }
  });

  it('makes the layer click-through so selection still works over a mark', () => {
    // The layer sits above the canvas and below the text layer; if it caught
    // pointers, a reader could not select from a highlighted passage.
    const layer = css.slice(css.indexOf('.ann-layer {'));
    expect(layer).toMatch(/pointer-events:\s*none/);
  });
});
