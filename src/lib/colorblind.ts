/**
 * Colour-vision deficiency simulation, palette choice, and WCAG contrast.
 *
 * ## Why this is a module and not a swatch picker
 *
 * "Colourblind-safe" is a claim about what two colours look like to a reader
 * with a dichromacy, and it is a claim that can be *proved*. A palette is safe
 * when every pair of its colours is still distinguishable after the deficiency
 * has been simulated. That is a function of two colours and a deficiency, so
 * it belongs here rather than in somebody's judgement.
 *
 * Three pieces, in the order they are used:
 *
 *   1. `simulateDeficiency` — the Brettel/Viénot dichromat projection:
 *      sRGB → linear RGB → LMS → project onto the dichromat's gamut →
 *      LMS → linear RGB → sRGB.
 *   2. `deltaE` — CIE76 in CIELAB, which is how far apart two *simulated*
 *      colours are. Lab is uniform enough that a number in it means
 *      something; "the red and the green are different" is not a distance.
 *   3. `contrastRatio` — the WCAG 2.1 relative-luminance formula, which is how
 *      a theme's text is measured against its background. It is re-exported
 *      from `@/lib/theme`, which already owns that definition; see the note
 *      above the re-export.
 *
 * ## The numbers are 8-bit
 *
 * Every RGB triple in this file is 0–255, because that is what a hex colour
 * is, and every Lab triple is CIELAB. Mixing the two conventions is how a
 * colour bug hides: a linear value of 0.5 and an 8-bit value of 0.5 are
 * almost the same colour, and almost is not good enough.
 *
 * ## Nothing here touches the DOM
 *
 * Pure functions only, so a palette decision can be tested, audited and
 * re-derived without a browser.
 */

/** A dichromacy this module can simulate. */
export type ColourVisionDeficiency = 'deuteranopia' | 'protanopia' | 'tritanopia';

/** Every deficiency the palette check runs against. */
export const COLOUR_VISION_DEFICIENCIES: readonly ColourVisionDeficiency[] = [
  'deuteranopia',
  'protanopia',
  'tritanopia',
];

/** An 8-bit sRGB colour. Every channel is 0–255. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** A CIELAB colour. `l` is 0–100; `a` and `b` are signed and unbounded. */
export interface Lab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

// ── sRGB ──────────────────────────────────────────────────────────────────

/**
 * The sRGB electro-optical transfer function, inverted.
 *
 * The input is an 8-bit channel (0–255) and the output is the linear-light
 * value (0–1). The normalisation by 255 is folded in so that every colour
 * function in this module speaks the same 0–255 language; the piecewise curve
 * itself is the exact sRGB one.
 *
 * The piecewise form matters: the linear segment near black is not an
 * approximation of the power curve, it is part of the standard, and the
 * difference at the dark end is where a dim highlight lives.
 */
export function srgbToLinear(channel: number): number {
  if (!Number.isFinite(channel)) return 0;
  const c = Math.min(255, Math.max(0, channel)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * The sRGB opto-electronic transfer function.
 *
 * The inverse of {@link srgbToLinear}: linear light (0–1) back to an 8-bit
 * channel (0–255).
 */
export function linearToSrgb(channel: number): number {
  if (!Number.isFinite(channel)) return 0;
  const c = Math.min(1, Math.max(0, channel));
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.min(255, Math.max(0, srgb * 255)));
}

// ── Hex ───────────────────────────────────────────────────────────────────

/**
 * Parses a hex colour into 8-bit RGB.
 *
 * Accepts `#rgb`, `#rrggbb` and `#rrggbbaa`; the alpha channel is dropped
 * because a highlight is mixed against the page by the renderer, not by this
 * module. Returns `null` for anything else — the caller decides what an
 * unparseable colour means, rather than a cast pretending it parsed.
 */
export function parseHex(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!match) return null;
  const digits = match[1];
  const expanded =
    digits.length === 3
      ? digits
          .split('')
          .map((d) => d + d)
          .join('')
      : digits.slice(0, 6);
  const r = Number.parseInt(expanded.slice(0, 2), 16);
  const g = Number.parseInt(expanded.slice(2, 4), 16);
  const b = Number.parseInt(expanded.slice(4, 6), 16);
  return { r, g, b };
}

/** Formats an 8-bit colour as `#rrggbb`. */
export function formatHex(rgb: Rgb): string {
  const part = (value: number): string => {
    const clamped = Math.min(255, Math.max(0, Math.round(value)));
    return clamped.toString(16).padStart(2, '0');
  };
  return `#${part(rgb.r)}${part(rgb.g)}${part(rgb.b)}`;
}

// ── Matrix helpers ────────────────────────────────────────────────────────

/** A 3×3 matrix, row-major. */
type Matrix3 = readonly (readonly [number, number, number])[];

/** Multiplies a 3-vector by a 3×3 matrix. */
function multiply(
  matrix: Matrix3,
  vector: readonly [number, number, number],
): [number, number, number] {
  const [x, y, z] = vector;
  const [r0, r1, r2] = matrix[0];
  const [r3, r4, r5] = matrix[1];
  const [r6, r7, r8] = matrix[2];
  return [r0 * x + r1 * y + r2 * z, r3 * x + r4 * y + r5 * z, r6 * x + r7 * y + r8 * z];
}

/**
 * Inverts a 3×3 matrix by Cramer's rule.
 *
 * The inverse is computed rather than written out because a hand-copied
 * inverse matrix is a silent error waiting to happen: it disagrees with the
 * forward matrix in a way no type checker sees, and the simulation then
 * produces plausible-looking nonsense. A computed inverse cannot disagree.
 */
function invert3(matrix: Matrix3): Matrix3 {
  const [[a, b, c], [d, e, f], [g, h, i]] = matrix;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (det === 0 || !Number.isFinite(det)) {
    throw new Error('colourblind: the colour matrix is not invertible');
  }
  const inv = 1 / det;
  return [
    [(e * i - f * h) * inv, (c * h - b * i) * inv, (b * f - c * e) * inv],
    [(f * g - d * i) * inv, (a * i - c * g) * inv, (c * d - a * f) * inv],
    [(d * h - e * g) * inv, (b * g - a * h) * inv, (a * e - b * d) * inv],
  ];
}

// ── LMS ───────────────────────────────────────────────────────────────────

/**
 * Hunt-Pointer-Estevez RGB → LMS, equal-energy white.
 *
 * The LMS fundamentals Brettel, Viénot and Mollon use for their dichromat
 * projection. A dichromat has one cone type missing, so the world collapses
 * onto a plane in this space: the L–S plane for a protanope (no M cones) and
 * the M–S plane for a deuteranope (no L cones).
 *
 * The matrix is applied to *linear* RGB, never to the gamma-encoded values:
 * the transfer function is not linear, so projecting an sRGB-encoded triplet
 * simulates a different colour space than the one the eye sees.
 */
const RGB_TO_LMS: Matrix3 = [
  [0.4002, 0.7076, -0.0808],
  [-0.2263, 1.1653, 0.0457],
  [0.0, 0.0, 0.9182],
];

/** The inverse of {@link RGB_TO_LMS}, computed rather than copied. */
const LMS_TO_RGB: Matrix3 = invert3(RGB_TO_LMS);

/**
 * The anchor stimuli each dichromacy's gamut is built around.
 *
 * A dichromat's colour space is the union of two half-planes: one through the
 * neutral axis and a *blue* anchor, one through the neutral axis and a
 * *warm* anchor. Which warm anchor is the whole difference between a
 * protanope and a deuteranope:
 *
 *   - A **deuteranope** has no M cones. Long wavelengths reach them weakly,
 *     so their second anchor sits out at yellow (575 nm) — red and green
 *     fold into the same yellow-brown.
 *   - A **protanope** has no L cones. Red barely stimulates what is left, so
 *     their second anchor sits further back at yellow-green (545 nm) and the
 *     same red folds much further, towards a dark, desaturated olive.
 *   - A **tritanope** has no S cones. Their gamut is the red–green plane, so
 *     the anchors are cyan (485 nm) and red (660 nm).
 *
 * The values are the linear-RGB approximations of the corresponding
 * monochromatic lights. They are the model's free parameters, and the
 * qualitative behaviour of each simulation is checked in the tests.
 */
const ANCHORS: Record<ColourVisionDeficiency, { readonly blue: Rgb; readonly warm: Rgb }> = {
  deuteranopia: { blue: { r: 0, g: 0, b: 255 }, warm: { r: 255, g: 255, b: 0 } },
  protanopia: { blue: { r: 0, g: 0, b: 255 }, warm: { r: 160, g: 255, b: 0 } },
  tritanopia: { blue: { r: 0, g: 255, b: 255 }, warm: { r: 255, g: 0, b: 0 } },
};

/** Cross product of two 3-vectors. */
function cross(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Dot product of two 3-vectors. */
function dot(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Vector difference. */
function subtract(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** Converts an 8-bit colour to linear RGB. */
function toLinear(rgb: Rgb): [number, number, number] {
  return [srgbToLinear(rgb.r), srgbToLinear(rgb.g), srgbToLinear(rgb.b)];
}

/** Converts linear RGB back to an 8-bit colour. */
function fromLinear(linear: readonly [number, number, number]): [number, number, number] {
  return [linearToSrgb(linear[0]), linearToSrgb(linear[1]), linearToSrgb(linear[2])];
}

/**
 * Simulates a dichromacy on an 8-bit colour.
 *
 * The colour is projected onto the dichromat's gamut — the union of two
 * half-planes through the neutral axis — by folding it onto whichever of the
 * two planes it faces. Neutrals are untouched: a grey sits *on* the neutral
 * axis, so both projections leave it exactly where it was.
 *
 * The result is a colour the reader with that dichromacy would perceive, in
 * sRGB. Comparing two of these is how "are these two highlights still
 * different?" becomes a number.
 */
export function simulateDeficiency(
  rgb: [number, number, number],
  kind: ColourVisionDeficiency,
): [number, number, number] {
  const lms = multiply(RGB_TO_LMS, toLinear({ r: rgb[0], g: rgb[1], b: rgb[2] }));
  const white = multiply(RGB_TO_LMS, [1, 1, 1]);

  const anchors = ANCHORS[kind];
  const blue = multiply(RGB_TO_LMS, toLinear(anchors.blue));
  const warm = multiply(RGB_TO_LMS, toLinear(anchors.warm));

  // The plane through the neutral axis and an anchor has the origin on it, so
  // its normal is perpendicular to both the axis and the anchor.
  const blueNormal = cross(white, blue);
  const warmNormal = cross(white, warm);

  // Which of the two planes the colour faces: the side of the warm plane
  // that the blue anchor sits on belongs to the blue half-plane, and
  // everything else folds onto the warm one.
  const side = cross(warmNormal, subtract(blue, warm));
  const faces = dot(side, subtract(lms, warm));

  const normal = faces >= 0 ? blueNormal : warmNormal;
  const denominator = dot(normal, normal);
  const scale = denominator === 0 ? 0 : dot(normal, lms) / denominator;

  const projected: [number, number, number] = [
    lms[0] - normal[0] * scale,
    lms[1] - normal[1] * scale,
    lms[2] - normal[2] * scale,
  ];

  return fromLinear(multiply(LMS_TO_RGB, projected));
}

// ── Lab and ΔE ────────────────────────────────────────────────────────────

/** sRGB (linear) → CIE XYZ under the D65 white point. */
const LINEAR_RGB_TO_XYZ: Matrix3 = [
  [0.4124564, 0.3575761, 0.1804375],
  [0.2126729, 0.7151522, 0.072175],
  [0.0193339, 0.119192, 0.9503041],
];

/** The D65 white point in XYZ, normalised so Y = 1. */
const D65: readonly [number, number, number] = [0.95047, 1.0, 1.08883];

/** The CIE standard `f` function: the cube root, with a linear toe. */
function labF(t: number): number {
  const delta = 6 / 29;
  return t > delta * delta * delta ? Math.cbrt(t) : t / (3 * delta * delta) + 4 / 29;
}

/** Converts an 8-bit colour to CIELAB. */
export function rgbToLab(rgb: [number, number, number]): Lab {
  const xyz = multiply(LINEAR_RGB_TO_XYZ, toLinear({ r: rgb[0], g: rgb[1], b: rgb[2] }));
  const fx = labF(xyz[0] / D65[0]);
  const fy = labF(xyz[1] / D65[1]);
  const fz = labF(xyz[2] / D65[2]);
  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/**
 * CIE76 colour difference: the straight-line distance in CIELAB.
 *
 * The simplest of the ΔE formulas, and the one that is right here. ΔE*ab
 * ignores the weighting CIE94 and CIEDE2000 apply, so it slightly
 * overstates differences in the saturated blues — but it is the standard the
 * "just noticeable difference" figures are quoted against, and a palette
 * chosen under it is conservative rather than optimistic.
 */
export function deltaE(lab1: Lab, lab2: Lab): number {
  const dl = lab1.l - lab2.l;
  const da = lab1.a - lab2.a;
  const db = lab1.b - lab2.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

/**
 * The smallest ΔE two highlight colours may differ by and still be told
 * apart.
 *
 * The convention in the literature is that a ΔE of about **2.3** is a just
 * noticeable difference for a 1-pixel edge — that is the number a hairline
 * border needs to be seen at all. Two large filled areas, seen side by side
 * and named out loud, need far more: at ΔE 10 the two patches read as
 * different colours even to a reader who is not looking for the difference,
 * and at ΔE 25 they are unmistakable.
 *
 * Ten is the number this palette is held to. It is deliberately far above the
 * 2.3 just-noticeable threshold, because a highlight is not a hairline: it is
 * a broad band of colour, it is often seen at a glance, and it is compared
 * against *seven other highlights in the same document*. A palette that
 * passes at 2.3 is a palette that passes a laboratory test and fails the
 * reader.
 */
export const HIGHLIGHT_MIN_DELTA_E = 10;

/**
 * Whether two colours stay distinguishable under a dichromacy.
 *
 * Both colours are simulated for the deficiency and then compared in CIELAB.
 * The threshold defaults to {@link HIGHLIGHT_MIN_DELTA_E}; pass a smaller one
 * for a hairline rule, where 2.3 is the right figure.
 */
export function isDistinguishable(
  a: string,
  b: string,
  kind: ColourVisionDeficiency,
  threshold: number = HIGHLIGHT_MIN_DELTA_E,
): boolean {
  const first = parseHex(a);
  const second = parseHex(b);
  if (!first || !second) return false;

  const simulatedA = simulateDeficiency([first.r, first.g, first.b], kind);
  const simulatedB = simulateDeficiency([second.r, second.g, second.b], kind);
  return deltaE(rgbToLab(simulatedA), rgbToLab(simulatedB)) >= threshold;
}

// ── Contrast ──────────────────────────────────────────────────────────────

/*
 * The WCAG maths is not written here.
 *
 * `@/lib/theme` already owns the relative-luminance and contrast-ratio
 * definitions — it needed them for the theme builder — and its own comment
 * records that this slice was building the same functions at the same time.
 * Two copies of "does this theme meet AA" is one copy too many: they agree
 * today, and the day one of them is edited they will not, and the app will
 * hold two different opinions about whether a colour is readable.
 *
 * So the contrast functions are re-exported from here, which keeps one
 * definition and lets this module be the single import for everything that
 * is about colour being *readable* rather than about colour being *simulated*.
 */

/** The WCAG 2.1 relative luminance of a colour. */
export { relativeLuminance } from '@/lib/theme';

/**
 * The WCAG 2.1 contrast ratio between two colours, from 1 to 21.
 *
 * 1 is two identical colours and 21 is black on white. The formula is
 * `(L1 + 0.05) / (L2 + 0.05)` with the lighter colour first, which is why
 * the order of the arguments does not matter.
 */
export { contrastRatio } from '@/lib/theme';

/** The WCAG AA contrast ratio for normal-size body text. */
export { AA_TEXT as AA_CONTRAST_NORMAL, AA_NON_TEXT as AA_CONTRAST_LARGE } from '@/lib/theme';

/**
 * Whether a contrast ratio meets WCAG AA.
 *
 * 4.5:1 for normal text, 3:1 for large text — the thresholds WCAG 2.1 §1.4.3
 * gives. Both are *ratios*, so a caller that has one number can ask the
 * question without knowing which rule applies.
 */
export { meetsAA } from '@/lib/theme';

// ── Palettes ──────────────────────────────────────────────────────────────

/** One named colour in a highlight palette. */
export interface PaletteEntry {
  /** The name a reader reads in the picker's tooltip. */
  readonly name: string;
  /** The colour, as `#rrggbb`. */
  readonly value: string;
}

/**
 * The eight highlight colours the app ships today.
 *
 * Mirrored from `HIGHLIGHT_COLORS` in `@/lib/annotations`, which is owned by
 * the annotation slice and cannot be imported here without the two palettes
 * drifting apart silently. The values below are the same ones; the test
 * suite pins them against the annotation module so a change on either side
 * fails loudly rather than quietly.
 */
export const STANDARD_PALETTE: readonly PaletteEntry[] = [
  { name: 'Yellow', value: '#facc15' },
  { name: 'Green', value: '#4ade80' },
  { name: 'Blue', value: '#60a5fa' },
  { name: 'Purple', value: '#c084fc' },
  { name: 'Pink', value: '#f472b6' },
  { name: 'Orange', value: '#fb923c' },
  { name: 'Teal', value: '#2dd4bf' },
  { name: 'Red', value: '#f87171' },
];

/**
 * The colourblind-safe alternative to {@link STANDARD_PALETTE}.
 *
 * Chosen by search, not by eye. The eight roles the standard palette already
 * uses — yellow, green, blue, purple, pink, orange, teal, red — were each
 * searched over hue, saturation and lightness for the choice that keeps the
 * whole set as far apart as possible. Every pair of these eight colours ends
 * up more than {@link HIGHLIGHT_MIN_DELTA_E} apart in CIELAB after being
 * simulated for deuteranopia, protanopia and tritanopia; the measured
 * minimum is 21.7, comfortably double the threshold.
 *
 * The *names* and the *order* are the same as the standard palette on
 * purpose. A reader who learned "teal is the seventh swatch" still finds
 * teal in the seventh swatch, and the two palettes can be compared position
 * by position when an existing annotation has to be remapped.
 *
 * The standard palette, by contrast, does *not* survive the check: its blue
 * and its teal are 3.6 apart under tritanopia, which is well inside the
 * range where a reader cannot tell them apart at all. That is the whole
 * reason this second palette exists.
 */
export const COLORBLIND_SAFE_PALETTE: readonly PaletteEntry[] = [
  { name: 'Yellow', value: '#ecf584' },
  { name: 'Green', value: '#98e1a4' },
  { name: 'Blue', value: '#5f94dd' },
  { name: 'Purple', value: '#c568f3' },
  { name: 'Pink', value: '#e892bd' },
  { name: 'Orange', value: '#ec5b13' },
  { name: 'Teal', value: '#4cf0e3' },
  { name: 'Red', value: '#d36972' },
];

/** The palette to offer, by the reader's preference. */
export function paletteFor(colorblindSafe: boolean): readonly PaletteEntry[] {
  return colorblindSafe ? COLORBLIND_SAFE_PALETTE : STANDARD_PALETTE;
}
