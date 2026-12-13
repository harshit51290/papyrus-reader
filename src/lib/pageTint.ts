/**
 * Page tinting (features 885, 160).
 *
 * A PDF is authored for white paper. Painting one verbatim into a dark theme is
 * a sheet of white light in a dark room — genuinely uncomfortable at night, and
 * enough to make the OLED and Midnight themes pointless. The fix is to remap the
 * page's luminance so it lands on the theme's background while keeping the
 * document's own contrast structure.
 *
 * Two treatments, and the honest trade-off of each:
 *
 * - **`invert`** — flips lightness, leaving hue roughly alone. White becomes
 *   near-black, black text becomes near-white. Photographs and diagrams come out
 *   as negatives, which is wrong for an illustrated book but right for the text
 *   that makes up most of a long document.
 * - **`sepia`** — a warm, low-contrast wash. Photographs stay recognisable, but
 *   it is an approximation of the page's real colours rather than a remap, so
 *   the canvas and a screenshot of the original no longer match.
 *
 * `none` is the honest default: never silently recolour a document. Dark themes
 * get `invert` as their *suggestion*, and the reader can always turn it off.
 *
 * The class names live here so `styles.test.ts` can assert the rules stay
 * outside `@layer` — Tailwind purges a rule no component mentions, and a purged
 * page filter is a regression nobody sees.
 */

import { isDarkTheme, type ThemeDefinition } from '@/lib/theme';

/** How a rendered page is recoloured to match the theme. */
export type PageTint = 'none' | 'invert' | 'sepia';

export const PAGE_TINTS: readonly PageTint[] = ['none', 'invert', 'sepia'] as const;

export const PAGE_TINT_LABELS: Record<PageTint, string> = {
  none: 'Original',
  invert: 'Invert for dark',
  sepia: 'Sepia wash',
};

export const TINT_CLASS: Record<PageTint, string> = {
  none: '',
  invert: 'pdf-page-invert',
  sepia: 'pdf-page-sepia',
};

/**
 * Whether a theme is dark.
 *
 * Re-exported from `@/lib/theme` rather than kept here, because the answer
 * belongs with the themes: it is read from the theme's own tokens, so a
 * theme the reader built is judged by the same rule as a shipped one.
 *
 * Solarized is deliberately absent from the dark set: its light variant is the
 * default and reads as warm paper, and inverting a page that already looks
 * like paper inverts the one theme designed to match it.
 */
export { isDarkTheme };

/**
 * The tint to use for a theme, honouring an explicit reader override.
 *
 * `'auto'` follows the theme; any other value is the reader's choice and is
 * returned untouched — which is what makes "always original" possible at all.
 */
export function resolveTint(
  theme: string,
  preference: PageTint | 'auto' = 'auto',
  customThemes: readonly ThemeDefinition[] = [],
): PageTint {
  if (preference !== 'auto') return preference;
  return isDarkTheme(theme, customThemes) ? 'invert' : 'none';
}

/** Coerces an untrusted value (persisted state, an import) to a legal tint. */
export function normalizeTint(value: unknown): PageTint | 'auto' {
  if (value === 'auto') return 'auto';
  return PAGE_TINTS.includes(value as PageTint) ? (value as PageTint) : 'auto';
}
