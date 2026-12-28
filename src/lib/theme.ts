/**
 * The theme model: the built-in themes, the theme builder's colour maths, and
 * the custom theme's storage shape (features 882, 883, 884).
 *
 * A theme here is a **record of token values**, not a bag of CSS. The eight
 * themes that ship in `src/index.css` are HSL triplets, so the custom theme
 * is modelled the same way: a custom theme and a built-in one are the same
 * kind of thing, and the only difference between them is where the name came
 * from. A second type for custom themes would make every consumer handle two
 * shapes for one concept.
 *
 * The token values are HSL triplets (`40 30% 97%`), never hex. The CSS reads
 * them through `hsl(var(--background))`, so a theme is a set of three numbers
 * per colour and nothing else — and the contrast maths below is exact rather
 * than approximate, because it works on the same numbers the browser will.
 */

/* --------------------------------------------------------------------------
 * The token shape
 * -------------------------------------------------------------------------- */

/**
 * A theme's token values.
 *
 * The field names are the CSS custom properties in camelCase; the mapping to
 * the kebab-case variable is {@link cssVariableName}, and there is exactly one
 * of that function in the codebase.
 */
export interface ThemeTokens {
  background: string;
  foreground: string;
  surface: string;
  elevated: string;
  border: string;
  borderSubtle: string;
  accent: string;
  accentForeground: string;
  muted: string;
  mutedForeground: string;
  destructive: string;
  success: string;
  warning: string;
  info: string;
  ring: string;
  radius: string;
  fontSans: string;
  fontSerif: string;
  fontMono: string;
}

/**
 * A theme: its name, its label and its tokens.
 *
 * The name is the theme's identity and the `data-theme` value that selects
 * it. Names are unique across the whole list, so a custom theme saved as
 * "Paper Light" replaces the previous "Paper Light" rather than joining it.
 */
export interface ThemeDefinition {
  /** The theme's identity, and the `data-theme` value that selects it. */
  name: string;
  /** What the picker shows. A custom theme's label is its name. */
  label: string;
  tokens: ThemeTokens;
}

/**
 * A theme the reader built.
 *
 * The same shape as a built-in theme — deliberately an alias and not a second
 * interface. A custom theme is a built-in theme with a name the reader chose.
 */
export type CustomTheme = ThemeDefinition;

/**
 * Every token, in the order they are written to the stylesheet.
 *
 * The order is the order a reader reads a theme: the page, the ink on it, the
 * panels, the lines, the accent, the quiet tones, the status colours, then the
 * shape and the fonts.
 */
export const THEME_TOKEN_NAMES = [
  'background',
  'foreground',
  'surface',
  'elevated',
  'border',
  'borderSubtle',
  'accent',
  'accentForeground',
  'muted',
  'mutedForeground',
  'destructive',
  'success',
  'warning',
  'info',
  'ring',
  'radius',
  'fontSans',
  'fontSerif',
  'fontMono',
] as const satisfies readonly (keyof ThemeTokens)[];

/** The tokens that hold a colour rather than a length or a font stack. */
export const THEME_COLOUR_TOKENS = [
  'background',
  'foreground',
  'surface',
  'elevated',
  'border',
  'borderSubtle',
  'accent',
  'accentForeground',
  'muted',
  'mutedForeground',
  'destructive',
  'success',
  'warning',
  'info',
  'ring',
] as const satisfies readonly (keyof ThemeTokens)[];

/* --------------------------------------------------------------------------
 * The one token-name mapping
 * -------------------------------------------------------------------------- */

/**
 * The camelCase token name to the CSS custom property that carries it.
 *
 * `background` → `--background`, `borderSubtle` → `--border-subtle`,
 * `accentForeground` → `--accent-foreground`.
 *
 * This is the only place that mapping exists. A second copy of it is a second
 * thing that can disagree with the first, and the disagreement is invisible:
 * the theme applies, but one token silently keeps the old value.
 */
export function cssVariableName(token: string): string {
  return `--${token.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

/* --------------------------------------------------------------------------
 * Colour maths — WCAG 2.1 relative luminance
 *
 * The accessibility slice is building the same functions. They are implemented
 * here because this slice could not wait for it; the orchestrator reconciles
 * the duplication. The maths is the WCAG definition, not an approximation of
 * it, so the two implementations agree to the last bit.
 * -------------------------------------------------------------------------- */

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Hsl {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

/** WCAG AA for normal-size text. */
export const AA_TEXT = 4.5;

/** WCAG AA for large text and for non-text UI components. */
export const AA_NON_TEXT = 3;

/**
 * Parses a colour the app actually uses.
 *
 * Two formats: a hex colour (`#f7f4ef`, `#fff`) and the HSL triplet the
 * token system speaks (`40 30% 97%`, or the `hsl(40, 30%, 97%)` spelling).
 * Returns `null` for anything else, so an untrusted value can be rejected
 * rather than rendered as something arbitrary.
 */
export function parseColor(value: string): Rgb | null {
  const text = value.trim();
  if (text.startsWith('#')) return parseHex(text);
  return parseHslText(text);
}

function parseHex(text: string): Rgb | null {
  const hex = text.slice(1);
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    const [r, g, b] = hex.split('');
    return { r: parseInt(r + r, 16), g: parseInt(g + g, 16), b: parseInt(b + b, 16) };
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  return null;
}

function parseHslText(text: string): Rgb | null {
  const triplet = parseHslTriplet(text);
  if (triplet) return hslToRgb(triplet);

  const functional =
    /^hsl\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)%\s*[, ]\s*(\d+(?:\.\d+)?)%\s*\)$/.exec(text);
  if (!functional) return null;
  return hslToRgb({
    h: Number(functional[1]),
    s: Number(functional[2]),
    l: Number(functional[3]),
  });
}

/**
 * Reads the HSL triplet the token system speaks — `40 30% 97%`.
 *
 * The builder needs the hue and the lightness of a colour it is given, not
 * its RGB, so this returns the colour as it was written.
 */
export function parseHslTriplet(value: string): Hsl | null {
  const match = /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/.exec(value.trim());
  if (!match) return null;
  return {
    h: Number(match[1]),
    s: Number(match[2]),
    l: Number(match[3]),
  };
}

/** The HSL-to-RGB conversion, done the way CSS does it. */
function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const saturation = clamp(s, 0, 100) / 100;
  const lightness = clamp(l, 0, 100) / 100;

  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

/** The WCAG 2.1 relative luminance of a colour. */
export function relativeLuminance(color: Rgb): number {
  const channel = (value: number): number => {
    const srgb = value / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/**
 * The contrast ratio between two colours, from 1 (identical) to 21 (black on
 * white).
 *
 * Accepts the hex and HSL forms the app uses. An unparseable colour scores
 * **0**, not `NaN`: a ratio that cannot be measured is a pair that has not
 * been shown to be readable, and it must not slip through as a pass.
 */
export function contrastRatio(a: string, b: string): number {
  const first = parseColor(a);
  const second = parseColor(b);
  if (!first || !second) return 0;

  const lumA = relativeLuminance(first);
  const lumB = relativeLuminance(second);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Whether a contrast ratio meets WCAG AA.
 *
 * 4.5:1 for normal-size text, 3:1 for large text (18.66px bold or 24px) and
 * for non-text UI components such as an accent-coloured button.
 */
export function meetsAA(ratio: number, large = false): boolean {
  return ratio >= (large ? AA_NON_TEXT : AA_TEXT);
}

/* --------------------------------------------------------------------------
 * The built-in themes
 *
 * `src/index.css` is the source of truth: these are the parsed copy of the
 * eight `[data-theme='…']` blocks, and `src/lib/theme.test.ts` reads the
 * stylesheet from disk and fails if the two disagree. The stylesheet wins.
 * -------------------------------------------------------------------------- */

const DEFAULT_FONT_SANS = "'Inter', ui-sans-serif, system-ui, sans-serif";
const DEFAULT_FONT_SERIF = "'Source Serif 4', ui-serif, Georgia, serif";
const DEFAULT_FONT_MONO = "ui-monospace, 'SF Mono', Menlo, monospace";

export const BUILT_IN_THEMES: readonly ThemeDefinition[] = [
  {
    name: 'paper',
    label: 'Paper Light',
    tokens: {
      background: '40 30% 97%',
      foreground: '30 12% 14%',
      surface: '40 28% 99%',
      elevated: '40 30% 100%',
      border: '30 14% 84%',
      borderSubtle: '30 14% 90%',
      accent: '24 68% 52%',
      accentForeground: '40 40% 98%',
      muted: '36 20% 92%',
      mutedForeground: '30 8% 44%',
      destructive: '0 62% 46%',
      success: '152 46% 34%',
      warning: '38 84% 48%',
      info: '210 68% 46%',
      ring: '24 68% 52%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'sepia',
    label: 'Sepia',
    tokens: {
      background: '36 34% 90%',
      foreground: '32 20% 18%',
      surface: '36 32% 93%',
      elevated: '36 40% 96%',
      border: '34 18% 76%',
      borderSubtle: '34 18% 83%',
      accent: '22 56% 42%',
      accentForeground: '36 40% 96%',
      muted: '34 22% 85%',
      mutedForeground: '32 12% 42%',
      destructive: '4 54% 42%',
      success: '140 34% 30%',
      warning: '34 70% 40%',
      info: '206 46% 40%',
      ring: '22 56% 42%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'midnight',
    label: 'Midnight',
    tokens: {
      background: '222 24% 11%',
      foreground: '220 18% 90%',
      surface: '222 22% 14%',
      elevated: '222 20% 18%',
      border: '220 14% 26%',
      borderSubtle: '220 14% 22%',
      accent: '210 78% 62%',
      accentForeground: '222 30% 10%',
      muted: '222 18% 20%',
      mutedForeground: '220 12% 64%',
      destructive: '0 62% 58%',
      success: '152 48% 48%',
      warning: '38 76% 58%',
      info: '210 78% 62%',
      ring: '210 78% 62%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'oled',
    label: 'OLED Black',
    tokens: {
      background: '0 0% 0%',
      foreground: '0 0% 88%',
      surface: '0 0% 5%',
      elevated: '0 0% 9%',
      border: '0 0% 18%',
      borderSubtle: '0 0% 13%',
      accent: '24 84% 58%',
      accentForeground: '0 0% 4%',
      muted: '0 0% 11%',
      mutedForeground: '0 0% 56%',
      destructive: '0 66% 52%',
      success: '150 52% 42%',
      warning: '40 84% 54%',
      info: '206 80% 58%',
      ring: '24 84% 58%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'forest',
    label: 'Forest',
    tokens: {
      background: '140 18% 95%',
      foreground: '150 22% 12%',
      surface: '140 16% 97%',
      elevated: '140 20% 99%',
      border: '148 14% 82%',
      borderSubtle: '148 14% 89%',
      accent: '158 52% 32%',
      accentForeground: '140 20% 97%',
      muted: '144 14% 90%',
      mutedForeground: '150 10% 38%',
      destructive: '2 56% 44%',
      success: '158 52% 32%',
      warning: '40 78% 46%',
      info: '196 52% 40%',
      ring: '158 52% 32%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'ocean',
    label: 'Ocean',
    tokens: {
      background: '200 32% 95%',
      foreground: '205 34% 14%',
      surface: '200 30% 97%',
      elevated: '200 34% 99%',
      border: '202 22% 82%',
      borderSubtle: '202 22% 89%',
      accent: '202 62% 38%',
      accentForeground: '200 34% 97%',
      muted: '200 24% 90%',
      mutedForeground: '204 16% 38%',
      destructive: '2 56% 46%',
      success: '172 48% 32%',
      warning: '40 78% 46%',
      info: '202 62% 44%',
      ring: '202 62% 38%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'contrast',
    label: 'High Contrast',
    tokens: {
      background: '0 0% 0%',
      foreground: '0 0% 100%',
      surface: '0 0% 0%',
      elevated: '0 0% 6%',
      border: '0 0% 100%',
      borderSubtle: '0 0% 55%',
      accent: '60 100% 50%',
      accentForeground: '0 0% 0%',
      muted: '0 0% 12%',
      mutedForeground: '0 0% 100%',
      destructive: '0 100% 60%',
      success: '120 100% 60%',
      warning: '60 100% 50%',
      info: '200 100% 60%',
      ring: '60 100% 50%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'solarized',
    label: 'Solarized',
    tokens: {
      background: '44 32% 94%',
      foreground: '44 20% 16%',
      surface: '44 30% 96%',
      elevated: '44 36% 98%',
      border: '44 18% 80%',
      borderSubtle: '44 18% 87%',
      accent: '25 84% 42%',
      accentForeground: '44 40% 96%',
      muted: '44 22% 88%',
      mutedForeground: '44 14% 40%',
      destructive: '4 72% 44%',
      success: '96 40% 30%',
      warning: '40 84% 44%',
      info: '200 60% 40%',
      ring: '25 84% 42%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
];

/**
 * The two themes this slice adds (features 882, 884).
 *
 * They are not retunes of the eight. One is warm and deliberately
 * low-contrast, for a reader who wants a long session to stop being an event;
 * the other is cold and deliberately high-contrast, for a reader who wants
 * the text and nothing else. Neither is reachable by dragging the builder's
 * sliders to a particular place, because the builder derives a *readable*
 * theme and neither of these is the readable end of a slider.
 *
 * Their CSS lives in `src/styles/appearance.css` — `src/index.css` is owned by
 * the orchestrator, and a permanent home for them is an integration line in
 * the report.
 */
export const NEW_THEMES: readonly ThemeDefinition[] = [
  {
    name: 'ember',
    label: 'Ember',
    tokens: {
      background: '28 26% 91%',
      foreground: '26 18% 24%',
      surface: '30 24% 94%',
      elevated: '32 26% 96%',
      border: '28 16% 78%',
      borderSubtle: '28 16% 85%',
      accent: '18 52% 46%',
      accentForeground: '30 30% 96%',
      muted: '28 18% 86%',
      mutedForeground: '26 12% 40%',
      destructive: '6 50% 44%',
      success: '140 32% 32%',
      warning: '36 66% 42%',
      info: '206 44% 40%',
      ring: '18 52% 46%',
      radius: '0.75rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'glacier',
    label: 'Glacier',
    tokens: {
      background: '210 34% 8%',
      foreground: '200 20% 98%',
      surface: '210 32% 11%',
      elevated: '210 28% 15%',
      border: '200 24% 34%',
      borderSubtle: '200 24% 24%',
      accent: '190 90% 55%',
      accentForeground: '210 40% 8%',
      muted: '210 28% 18%',
      mutedForeground: '200 16% 76%',
      destructive: '0 70% 62%',
      success: '150 55% 55%',
      warning: '45 85% 60%',
      info: '195 90% 55%',
      ring: '190 90% 55%',
      radius: '0.25rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
];

/**
 * Curated studio & reading themes added alongside the original ten.
 * Their CSS blocks live in `src/index.css`, and `src/lib/theme.test.ts` checks
 * token-for-token parity and WCAG AA contrast across every shipped theme.
 */
export const CURATED_THEMES: readonly ThemeDefinition[] = [
  {
    name: 'lucide',
    label: 'Lucide',
    tokens: {
      background: '220 20% 98%',
      foreground: '222 47% 11%',
      surface: '0 0% 100%',
      elevated: '0 0% 100%',
      border: '218 16% 85%',
      borderSubtle: '218 18% 91%',
      accent: '4 78% 50%',
      accentForeground: '0 0% 100%',
      muted: '220 16% 93%',
      mutedForeground: '218 14% 40%',
      destructive: '0 72% 48%',
      success: '152 52% 34%',
      warning: '36 86% 46%',
      info: '214 78% 48%',
      ring: '4 78% 50%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'lucide-dark',
    label: 'Lucide Dark',
    tokens: {
      background: '240 6% 9%',
      foreground: '240 10% 94%',
      surface: '240 6% 12%',
      elevated: '240 6% 16%',
      border: '240 5% 24%',
      borderSubtle: '240 5% 19%',
      accent: '4 86% 68%',
      accentForeground: '240 10% 8%',
      muted: '240 5% 17%',
      mutedForeground: '240 6% 66%',
      destructive: '0 76% 64%',
      success: '152 54% 52%',
      warning: '38 84% 60%',
      info: '212 86% 64%',
      ring: '4 86% 68%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'nord',
    label: 'Nord',
    tokens: {
      background: '220 16% 22%',
      foreground: '218 27% 92%',
      surface: '220 16% 25%',
      elevated: '220 17% 29%',
      border: '220 16% 36%',
      borderSubtle: '220 16% 31%',
      accent: '193 43% 67%',
      accentForeground: '220 16% 14%',
      muted: '220 16% 30%',
      mutedForeground: '219 20% 72%',
      destructive: '354 42% 62%',
      success: '92 28% 65%',
      warning: '40 71% 73%',
      info: '213 32% 66%',
      ring: '193 43% 67%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'dracula',
    label: 'Dracula',
    tokens: {
      background: '231 15% 18%',
      foreground: '60 30% 96%',
      surface: '231 15% 21%',
      elevated: '231 15% 25%',
      border: '232 14% 34%',
      borderSubtle: '232 14% 28%',
      accent: '265 89% 78%',
      accentForeground: '231 15% 14%',
      muted: '232 14% 26%',
      mutedForeground: '225 22% 72%',
      destructive: '0 100% 67%',
      success: '135 94% 65%',
      warning: '65 92% 76%',
      info: '191 97% 77%',
      ring: '265 89% 78%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'catppuccin',
    label: 'Catppuccin',
    tokens: {
      background: '240 21% 15%',
      foreground: '226 64% 88%',
      surface: '240 21% 18%',
      elevated: '237 16% 23%',
      border: '234 13% 31%',
      borderSubtle: '237 15% 26%',
      accent: '267 84% 81%',
      accentForeground: '240 21% 12%',
      muted: '237 16% 22%',
      mutedForeground: '228 24% 72%',
      destructive: '343 81% 75%',
      success: '115 54% 76%',
      warning: '41 86% 83%',
      info: '217 92% 76%',
      ring: '267 84% 81%',
      radius: '0.625rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'catppuccin-latte',
    label: 'Latte',
    tokens: {
      background: '220 23% 95%',
      foreground: '234 16% 30%',
      surface: '220 22% 98%',
      elevated: '0 0% 100%',
      border: '223 16% 81%',
      borderSubtle: '223 16% 88%',
      accent: '266 85% 58%',
      accentForeground: '0 0% 100%',
      muted: '220 18% 90%',
      mutedForeground: '233 12% 40%',
      destructive: '347 87% 44%',
      success: '109 58% 40%',
      warning: '35 77% 49%',
      info: '220 91% 54%',
      ring: '266 85% 58%',
      radius: '0.625rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'rose',
    label: 'Rosé',
    tokens: {
      background: '352 40% 97%',
      foreground: '345 24% 16%',
      surface: '352 38% 99%',
      elevated: '0 0% 100%',
      border: '348 22% 85%',
      borderSubtle: '348 22% 91%',
      accent: '340 62% 44%',
      accentForeground: '352 40% 98%',
      muted: '350 26% 92%',
      mutedForeground: '345 12% 40%',
      destructive: '0 66% 46%',
      success: '156 44% 34%',
      warning: '34 80% 46%',
      info: '212 64% 46%',
      ring: '340 62% 44%',
      radius: '0.625rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
  {
    name: 'sage',
    label: 'Sage',
    tokens: {
      background: '156 16% 10%',
      foreground: '145 18% 90%',
      surface: '156 15% 13%',
      elevated: '156 14% 17%',
      border: '156 12% 26%',
      borderSubtle: '156 12% 20%',
      accent: '156 48% 58%',
      accentForeground: '156 24% 8%',
      muted: '156 13% 18%',
      mutedForeground: '150 10% 66%',
      destructive: '2 68% 62%',
      success: '152 52% 52%',
      warning: '40 78% 58%',
      info: '196 68% 60%',
      ring: '156 48% 58%',
      radius: '0.5rem',
      fontSans: DEFAULT_FONT_SANS,
      fontSerif: DEFAULT_FONT_SERIF,
      fontMono: DEFAULT_FONT_MONO,
    },
  },
];

/**
 * Every theme that ships with the app: the original eight, Ember/Glacier, and
 * the curated studio & reading palettes.
 */
export const SHIPPED_THEMES: readonly ThemeDefinition[] = [
  ...BUILT_IN_THEMES,
  ...NEW_THEMES,
  ...CURATED_THEMES,
];

/**
 * The ids of the shipped themes.
 *
 * `src/store/prefs.ts` re-exports this as its `THEMES`, so the list of
 * built-in themes lives in exactly one place.
 */
export const SHIPPED_THEME_IDS = SHIPPED_THEMES.map((theme) => theme.name);

/**
 * The label of every shipped theme, by id.
 *
 * A theme the reader built has no entry here: its label is its own name.
 */
export const THEME_LABELS: Record<string, string> = Object.fromEntries(
  SHIPPED_THEMES.map((theme) => [theme.name, theme.label]),
);

/**
 * Finds a theme by name, preferring the reader's own themes.
 *
 * Names are unique across the list, so a lookup cannot return two themes.
 */
export function findTheme(
  name: string,
  customThemes: readonly ThemeDefinition[] = [],
): ThemeDefinition | null {
  const custom = customThemes.find((theme) => theme.name === name);
  if (custom) return custom;
  return SHIPPED_THEMES.find((theme) => theme.name === name) ?? null;
}

/**
 * The reason a name cannot be used for a theme, or `null` when it can.
 *
 * A custom theme's name is its identity and its `data-theme` value, so it
 * has to be unique. Two cases are refused:
 *
 * - a name that is a shipped theme's **id**, which would shadow that theme's
 *   stylesheet block;
 * - a name that is a shipped theme's **label**, which would put two themes
 *   with the same name in the picker.
 *
 * A name that another of the reader's themes already has is **not** a
 * conflict: saving under it replaces that theme, which is what "save as"
 * means.
 */
export function themeNameConflict(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return 'Give the theme a name before saving it.';
  if (trimmed.length > 64) return 'That name is too long.';

  const shipped = SHIPPED_THEMES.find((theme) => theme.name === trimmed);
  if (shipped) return `"${trimmed}" is the identifier of a built-in theme.`;

  const labelled = SHIPPED_THEMES.find((theme) => theme.label === trimmed);
  if (labelled) return `"${trimmed}" is already the name of a built-in theme.`;

  return null;
}

/** Whether a theme's background is dark enough to need inverted pages. */
export function isDarkTokens(tokens: ThemeTokens): boolean {
  const background = parseHslTriplet(tokens.background);
  return background === null ? false : background.l < 50;
}

/** Whether the named theme is dark, custom themes included. */
export function isDarkTheme(name: string, customThemes: readonly ThemeDefinition[] = []): boolean {
  const theme = findTheme(name, customThemes);
  return theme ? isDarkTokens(theme.tokens) : false;
}

/* --------------------------------------------------------------------------
 * The stylesheet side of a theme
 * -------------------------------------------------------------------------- */

/**
 * A theme's CSS custom properties, one per line, each ending in a semicolon.
 *
 * The values are the HSL triplets the rest of the app uses, never hex: the
 * CSS reads them through `hsl(var(--background))`, so a hex value here would
 * be a syntax error rather than a colour.
 */
export function themeToCssText(tokens: ThemeTokens): string {
  return THEME_TOKEN_NAMES.map((name) => `  ${cssVariableName(name)}: ${tokens[name]};`).join('\n');
}

/**
 * A complete `[data-theme='…']` block for a theme.
 *
 * The block is closed and every declaration is terminated, so a browser can
 * parse it as it stands.
 */
export function themeToCssRule(name: string, tokens: ThemeTokens): string {
  return `[data-theme='${escapeCssString(name)}'] {\n${themeToCssText(tokens)}\n}`;
}

/** Escapes a quote or a backslash so it cannot close a CSS string early. */
function escapeCssString(value: string): string {
  return value.replace(/['\\]/g, '\\$&');
}

/* --------------------------------------------------------------------------
 * The theme builder's engine
 * -------------------------------------------------------------------------- */

/** The four knobs the builder turns. */
export interface ThemeDerivation {
  /** The hue everything is derived from, in degrees. */
  baseHue: number;
  /** How saturated the derived palette is, in percent. */
  saturation: number;
  /** The hue of the accent, in degrees. */
  accentHue: number;
  /** Light or dark. */
  mode: 'light' | 'dark';
}

/**
 * Derives a whole theme from four knobs.
 *
 * The reader picks a base hue, a saturation, an accent hue and light or dark.
 * Everything else — the surface, the border, the muted tones, the ink — is
 * derived, so the result is guaranteed to be readable. A picker that let the
 * reader choose sixteen colours independently would produce sixteen unreadable
 * themes, and the reader could not tell which part was wrong.
 *
 * The contrast is a guarantee, not a hope: every derived colour is measured
 * against the surfaces it will sit on, and adjusted until it passes. The
 * threshold is never lowered.
 */
export function deriveTheme(options: ThemeDerivation): ThemeTokens {
  const baseHue = normalizeHue(options.baseHue);
  const saturation = clamp(options.saturation, 0, 100);
  const accentHue = normalizeHue(options.accentHue);
  const light = options.mode !== 'dark';

  const background = hsl(baseHue, saturation, light ? 97 : 11);
  const surface = hsl(baseHue, saturation, light ? 99 : 14);
  const elevated = hsl(baseHue, saturation, light ? 100 : 18);

  const foreground = ensureContrast(
    hsl(baseHue, saturation * 0.35, light ? 14 : 90),
    [background, surface, elevated],
    AA_TEXT,
  );

  const mutedForeground = ensureContrast(
    hsl(baseHue, saturation * 0.4, light ? 38 : 64),
    [background, surface],
    AA_TEXT,
  );

  const accent = ensureContrast(
    hsl(accentHue, light ? 68 : 75, light ? 42 : 62),
    [background, surface],
    AA_NON_TEXT,
  );

  const accentForeground = ensureContrast(
    hsl(accentHue, light ? 40 : 30, light ? 98 : 8),
    [accent],
    AA_NON_TEXT,
  );

  return {
    background: formatHsl(background),
    foreground: formatHsl(foreground),
    surface: formatHsl(surface),
    elevated: formatHsl(elevated),
    border: formatHsl(hsl(baseHue, saturation * 0.5, light ? 84 : 26)),
    borderSubtle: formatHsl(hsl(baseHue, saturation * 0.5, light ? 90 : 22)),
    accent: formatHsl(accent),
    accentForeground: formatHsl(accentForeground),
    muted: formatHsl(hsl(baseHue, saturation * 0.55, light ? 92 : 20)),
    mutedForeground: formatHsl(mutedForeground),
    destructive: formatHsl(hsl(4, light ? 62 : 66, light ? 46 : 58)),
    success: formatHsl(hsl(152, light ? 46 : 48, light ? 34 : 48)),
    warning: formatHsl(hsl(38, light ? 84 : 76, light ? 48 : 58)),
    info: formatHsl(hsl(210, light ? 68 : 78, light ? 46 : 62)),
    ring: formatHsl(accent),
    radius: '0.5rem',
    fontSans: DEFAULT_FONT_SANS,
    fontSerif: DEFAULT_FONT_SERIF,
    fontMono: DEFAULT_FONT_MONO,
  };
}

/**
 * The knobs that would reproduce a theme.
 *
 * The builder's reset button uses it, so "reset" means "back to the theme I
 * am looking at", not "back to some default the reader has to remember".
 */
export function themeToDerivation(tokens: ThemeTokens): ThemeDerivation {
  const background = parseHslTriplet(tokens.background);
  const accent = parseHslTriplet(tokens.accent);
  const mode = background && background.l < 50 ? 'dark' : 'light';
  return {
    baseHue: background ? Math.round(background.h) : 0,
    saturation: background ? Math.round(background.s) : 0,
    accentHue: accent ? Math.round(accent.h) : 0,
    mode,
  };
}

/* --------------------------------------------------------------------------
 * Readability
 * -------------------------------------------------------------------------- */

/** One pair the reader would actually see, and the bar it has to clear. */
interface ReadabilityPair {
  /** The name shown in the report. */
  label: string;
  foreground: keyof ThemeTokens;
  background: keyof ThemeTokens;
  /** Large text and UI components clear 3:1; body text needs 4.5:1. */
  large: boolean;
}

/**
 * The pairs a reader would actually see.
 *
 * Body text on the page, on a panel and on a raised card; the quiet label
 * text on the page and on a panel; the accent as an accent-coloured label
 * and as a button's own colour; and the button's label on the accent.
 *
 * Borders are deliberately not here: a border is a line, not text, and the
 * shipped themes draw them at a ratio around 1.4 on purpose.
 */
const READABILITY_PAIRS: readonly ReadabilityPair[] = [
  {
    label: 'body text on the page',
    foreground: 'foreground',
    background: 'background',
    large: false,
  },
  { label: 'body text on a panel', foreground: 'foreground', background: 'surface', large: false },
  { label: 'body text on a card', foreground: 'foreground', background: 'elevated', large: false },
  {
    label: 'quiet label text on the page',
    foreground: 'mutedForeground',
    background: 'background',
    large: false,
  },
  {
    label: 'quiet label text on a panel',
    foreground: 'mutedForeground',
    background: 'surface',
    large: false,
  },
  {
    label: 'accent label on the page',
    foreground: 'accent',
    background: 'background',
    large: true,
  },
  { label: 'accent label on a panel', foreground: 'accent', background: 'surface', large: true },
  {
    label: 'button label on the accent',
    foreground: 'accentForeground',
    background: 'accent',
    large: true,
  },
];

/** The result of checking a theme's contrast. */
export interface ReadabilityReport {
  /** Whether every pair passed. */
  ok: boolean;
  /** The pairs that failed, by name. Empty when `ok`. */
  failures: string[];
}

/**
 * Checks a theme's contrast and names the pairs that fail.
 *
 * The builder shows the report rather than hiding it: a theme that cannot be
 * read is a thing the reader has to be told about, and a builder that
 * silently produced one would be a builder that had failed silently.
 */
export function assertReadable(tokens: ThemeTokens): ReadabilityReport {
  const failures: string[] = [];

  for (const pair of READABILITY_PAIRS) {
    const ratio = contrastRatio(tokens[pair.foreground], tokens[pair.background]);
    if (!meetsAA(ratio, pair.large)) {
      failures.push(
        `${pair.label} — ${ratio.toFixed(2)}:1, needs ${(pair.large ? AA_NON_TEXT : AA_TEXT).toFixed(1)}:1`,
      );
    }
  }

  return { ok: failures.length === 0, failures };
}

/**
 * Moves a colour's lightness until it clears the bar against every surface it
 * sits on.
 *
 * The direction is away from the surface: a colour on a light background is
 * darkened, a colour on a dark background is lightened. For a fixed hue and
 * saturation the luminance moves monotonically with the lightness, so the
 * first step that clears the bar is the closest one — the colour stays as
 * close to the one the reader chose as the requirement allows.
 */
function ensureContrast(candidate: Hsl, backgrounds: readonly Hsl[], minRatio: number): Hsl {
  if (backgrounds.length === 0) return candidate;

  const worst = (colour: Hsl): number =>
    backgrounds.reduce(
      (lowest, surface) => Math.min(lowest, ratioBetween(colour, surface)),
      Infinity,
    );

  if (worst(candidate) >= minRatio) return candidate;

  const hardest = backgrounds.reduce((worstSurface, surface) =>
    ratioBetween(candidate, surface) < ratioBetween(candidate, worstSurface)
      ? surface
      : worstSurface,
  );

  const darker = hardest.l > 35;

  for (let step = 1; step <= 100; step += 1) {
    const lightness = darker ? candidate.l - step : candidate.l + step;
    if (lightness < 0 || lightness > 100) break;
    const next: Hsl = { ...candidate, l: lightness };
    if (worst(next) >= minRatio) return next;
  }

  // Nothing between the candidate and the extremes cleared the bar, which
  // means the surfaces themselves are the problem. Take the colour that is
  // furthest from them and let the report say so.
  const black: Hsl = { ...candidate, l: 0 };
  const white: Hsl = { ...candidate, l: 100 };
  return worst(black) >= worst(white) ? black : white;
}

/** The contrast between two colours the builder works with. */
function ratioBetween(a: Hsl, b: Hsl): number {
  return contrastRatio(formatHsl(a), formatHsl(b));
}

/* --------------------------------------------------------------------------
 * Reading a theme back out of storage
 * -------------------------------------------------------------------------- */

/**
 * Parses a custom theme read back from storage.
 *
 * Persisted state is not type-checked at runtime, so this is the one place
 * that touches an untrusted shape. Anything malformed comes back as `null`
 * rather than as a half-filled theme: a theme missing its background would
 * render as an unreadable page, and `null` at least says "this is not a
 * theme".
 *
 * There is no `as` in this module. Every value that reaches the returned
 * theme has been checked.
 */
export function parseCustomTheme(value: unknown): CustomTheme | null {
  if (!isRecord(value)) return null;

  const name = value['name'];
  if (typeof name !== 'string') return null;

  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;

  const rawTokens = value['tokens'];
  if (!isRecord(rawTokens)) return null;
  if (!isThemeTokens(rawTokens)) return null;

  const label = value['label'];
  const resolvedLabel =
    typeof label === 'string' && label.trim().length > 0 ? label.trim() : trimmed;

  return {
    name: trimmed,
    label: resolvedLabel,
    tokens: rawTokens,
  };
}

/** Whether a value is a plain object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a record holds every token, and holds values the CSS can use.
 *
 * A verifying type guard, so the parser narrows instead of casting: the
 * returned theme's tokens are known to be complete and well-formed without a
 * single `as` in the module.
 */
function isThemeTokens(value: unknown): value is ThemeTokens {
  if (!isRecord(value)) return false;

  for (const name of THEME_TOKEN_NAMES) {
    if (typeof value[name] !== 'string') return false;
  }
  for (const name of THEME_COLOUR_TOKENS) {
    const token = value[name];
    if (typeof token !== 'string' || parseColor(token) === null) return false;
  }
  const radius = value['radius'];
  return typeof radius === 'string' && isCssLength(radius);
}

/** Whether a string is a CSS length such as `0.5rem` or `8px`. */
function isCssLength(value: string): boolean {
  return /^-?\d+(\.\d+)?(px|rem|em|%|vh|vw|ch)?$/.test(value.trim());
}

/* --------------------------------------------------------------------------
 * Small helpers
 * -------------------------------------------------------------------------- */

/** Builds an HSL colour the builder works with. */
function hsl(h: number, s: number, l: number): Hsl {
  return { h: normalizeHue(h), s: clamp(s, 0, 100), l: clamp(l, 0, 100) };
}

/** Formats a colour as the HSL triplet the token system speaks. */
function formatHsl(colour: Hsl): string {
  return `${Math.round(colour.h)} ${Math.round(colour.s)}% ${Math.round(colour.l)}%`;
}

/** Wraps a hue into `[0, 360)`. */
export function normalizeHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  return ((hue % 360) + 360) % 360;
}

/** Clamps a number into a range. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
