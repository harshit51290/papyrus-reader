/**
 * Annotation vocabulary and colours (features 451–474, 477–479).
 *
 * Split out from the API layer so the toolbar, the renderer, the panel and the
 * tests all agree on one list. Duplicating this is how a highlight comes to
 * exist in a state the CSS has no rule for.
 *
 * Two lists live here, and the difference matters:
 *
 * - [`MARK_TYPES`] is the **closed set** — every kind of mark the reader can
 *   make. It mirrors `MARK_TYPES` in Rust, and the Rust service refuses
 *   anything outside it.
 * - [`ANNOTATION_TYPES`] is the subset that applies to a **text selection**,
 *   which is what the selection popover offers. Ink, shapes and stamps are
 *   drawn rather than applied to a selection, so they are not in it.
 */

import type { PagePoint, Quad } from '@/lib/annotationGeometry';

/**
 * Every kind of mark the reader can make.
 *
 * A closed set, deliberately: it is the contract between the toolbar's picker,
 * the validation in the Rust service, the renderer and the markdown exporter.
 * Free-form types would let an import poison the renderer, which looks up a
 * CSS rule per type.
 */
export type AnnotationType =
  // Marks applied to a text selection.
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'caret'
  // Notes anchored to a passage.
  | 'margin_note'
  | 'sticky_note'
  // Freehand ink.
  | 'ink'
  | 'highlighter'
  // Shapes.
  | 'rectangle'
  | 'ellipse'
  | 'line'
  | 'arrow'
  // Placed objects.
  | 'text_box'
  | 'stamp'
  | 'signature'
  | 'datetime'
  | 'link';

/**
 * Every mark type, in the order the reader meets them.
 *
 * Mirrors `MARK_TYPES` in Rust. The two lists have to agree exactly: the
 * Rust service validates against its copy, and a type that exists on one side
 * only is a type the reader can create and the renderer cannot draw.
 */
export const MARK_TYPES: readonly AnnotationType[] = [
  'highlight',
  'underline',
  'strikeout',
  'squiggly',
  'caret',
  'margin_note',
  'sticky_note',
  'ink',
  'highlighter',
  'rectangle',
  'ellipse',
  'line',
  'arrow',
  'text_box',
  'stamp',
  'signature',
  'datetime',
  'link',
] as const;

/**
 * The marks that apply to a text selection.
 *
 * What the selection popover offers. A squiggly underline and a caret are
 * selection marks — they are anchored to words — while ink, shapes and stamps
 * are drawn on the page and have no passage to apply to.
 */
export const ANNOTATION_TYPES: readonly AnnotationType[] = [
  'highlight',
  'underline',
  'strikeout',
  'squiggly',
  'caret',
] as const;

export const ANNOTATION_TYPE_LABELS: Record<AnnotationType, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'Strike through',
  squiggly: 'Squiggly underline',
  caret: 'Caret',
  margin_note: 'Margin note',
  sticky_note: 'Sticky note',
  ink: 'Ink',
  highlighter: 'Highlighter',
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
  text_box: 'Text box',
  stamp: 'Stamp',
  signature: 'Signature',
  datetime: 'Date and time',
  link: 'Link',
};

/**
 * The shapes the reader can draw.
 *
 * Separate from the mark-type union on purpose: a rectangle, an ellipse, a
 * line and an arrow are four different *shapes*, and they share a tool
 * ("shape") rather than a mark type. The mark type says what kind of mark it
 * is; the shape says how the reader drew it.
 */
export type ShapeKind = 'rectangle' | 'ellipse' | 'line' | 'arrow';

export const SHAPE_KINDS: readonly ShapeKind[] = ['rectangle', 'ellipse', 'line', 'arrow'] as const;

export const SHAPE_KIND_LABELS: Record<ShapeKind, string> = {
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  line: 'Line',
  arrow: 'Arrow',
};

/**
 * A stamp: a small named image placed on the page.
 *
 * Two kinds, and the difference is not cosmetic: a text stamp is drawn by the
 * renderer from the text, while an image stamp is the reader's own uploaded
 * picture and has to be carried as data.
 */
export type Stamp = { kind: 'text'; text: string } | { kind: 'image'; data: string; mime: string };

/** The stamps the reader gets without uploading anything (features 470–471). */
export const BUILT_IN_STAMPS: readonly Stamp[] = [
  { kind: 'text', text: 'Approved' },
  { kind: 'text', text: 'Draft' },
] as const;

/**
 * A saved signature: a picture the reader drew once, to stamp again.
 *
 * **Not an annotation.** A signature is a tool; the annotation it makes is a
 * stamp. Keeping the two apart is what lets a reader sign twenty pages
 * without storing twenty copies of the same handwriting.
 *
 * `data` is base64-encoded PNG.
 */
export interface Signature {
  id: string;
  name: string;
  /** base64-encoded PNG. */
  data: string;
  created_at: string;
}

/**
 * A layer: a named group of marks, shown or hidden as a whole.
 *
 * A layer is a *filter* over the listing rather than a place of its own — the
 * marks stay in one list and the layers panel says which names are visible.
 */
export interface Layer {
  /** The layer's name. The empty string is the default layer. */
  name: string;
  /** How many live marks are in it. */
  count: number;
}

/** What an XFDF import did (feature 492). */
export interface ImportReport {
  /** How many marks were created. */
  imported: number;
  /** How many were skipped, and why they could not be read. */
  skipped: string[];
  /** How many distinct pages the file mentioned. */
  pages: number;
}

/** What a burn-in did (feature 493). */
export interface BurnReport {
  /** How many pages carry at least one mark. */
  pages: number;
  /** How many marks were flattened into the copy. */
  burned: number;
  /** The marks that could not be flattened, and why. */
  skipped: string[];
}

/**
 * A mark's precise geometry.
 *
 * Separate from the mark-type union, and deliberately a *union of geometry
 * kinds* rather than one shape with optional fields: an ink stroke is a list
 * of points, a rectangle is a box, a line is two points, an arrow is two
 * points and a head. One bag of optionals would let a line be drawn with a
 * rectangle's fill.
 *
 * Every coordinate is a fraction of the page, in the frame the page was
 * displayed in when the mark was made. The angle that frame was at is stored
 * with the mark, not here.
 */
export type MarkGeometry =
  /** No precise geometry: the mark is described by its rectangles alone. */
  | { kind: 'none' }
  /** A freehand stroke, with the width of the pen that drew it. */
  | { kind: 'points'; points: PagePoint[]; width: number }
  /** A box. */
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  /** An ellipse, with its centre and radii. */
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  /** A line between two points. */
  | { kind: 'segment'; from: PagePoint; to: PagePoint }
  /** An arrow between two points; the head is drawn from them. */
  | { kind: 'arrow'; from: PagePoint; to: PagePoint }
  /** A caret: an insertion point and the height of the mark. */
  | { kind: 'caret'; x: number; y: number; h: number }
  /**
   * An image placed on the page: a picture, and where it sits.
   *
   * The payload travels with the geometry because a placed picture *is* the
   * mark — there is nothing else to describe it. A signature and an uploaded
   * stamp are both this.
   */
  | { kind: 'image'; x: number; y: number; w: number; h: number; data: string; mime: string };

/** The geometry of a mark that has none. */
export const NO_GEOMETRY: MarkGeometry = { kind: 'none' };

/**
 * The eight preset highlight colours (feature 452).
 *
 * Chosen for legibility as a wash *and* for being distinguishable from one
 * another under the two common colour-vision deficiencies — no red/green pair
 * carries meaning here, so hue is decoration and yellow vs blue is doing the
 * work. The palette spans warm to cool with a large lightness gap between the
 * two greens, so the sets remain separable in greyscale.
 *
 * Opacity is applied per type rather than baked into these values: a highlighter
 * and a strike-through want very different weights, and a colour that suits one
 * looks wrong on the other.
 */
export const HIGHLIGHT_COLORS = [
  { name: 'Yellow', value: '#facc15' },
  { name: 'Green', value: '#4ade80' },
  { name: 'Blue', value: '#60a5fa' },
  { name: 'Purple', value: '#c084fc' },
  { name: 'Pink', value: '#f472b6' },
  { name: 'Orange', value: '#fb923c' },
  { name: 'Teal', value: '#2dd4bf' },
  { name: 'Red', value: '#f87171' },
] as const;

export const DEFAULT_HIGHLIGHT_COLOR = HIGHLIGHT_COLORS[0].value;

/**
 * Whether a colour is a legal highlight value.
 *
 * The colour reaches the DOM as an inline style, so this is a correctness check
 * rather than tidiness: without it, `#fff; background: url(...)` would be a
 * stored value the reader could not have typed but the renderer would obey. The
 * Rust service enforces the same rule, and this is the frontend half of that
 * pair — one is not enough, since the browser build never reaches Rust.
 */
export function isHighlightColor(value: unknown): value is string {
  return (
    typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)
  );
}

/** Coerces any value to a legal colour, falling back to the default. */
export function normalizeHighlightColor(value: unknown): string {
  return isHighlightColor(value) ? value.toLowerCase() : DEFAULT_HIGHLIGHT_COLOR;
}

/** The accessible name of a preset colour, for the picker's tooltips. */
export function colorName(value: string): string {
  const found = HIGHLIGHT_COLORS.find((c) => c.value.toLowerCase() === value.toLowerCase());
  return found?.name ?? value;
}

/**
 * How much of the page a mark covers, per type.
 *
 * Highlight is a broad translucent wash; underline and strikethrough are thin
 * rules placed *below* or *across* the glyphs. The three are therefore not the
 * same shape at different widths — an underline drawn as a fat translucent box
 * reads as a highlight of the wrong colour.
 *
 * Every mark that is *not* a band across a text selection — ink, shapes,
 * notes, stamps — has no band at all: zero height and no opacity, because it
 * is painted by the ink layer rather than by the annotation band. See
 * [`BAND_LAYER_TYPES`].
 */
export const TYPE_OPACITY: Record<AnnotationType, number> = {
  highlight: 0.38,
  underline: 1,
  strikeout: 1,
  squiggly: 0,
  caret: 0,
  margin_note: 0,
  sticky_note: 0,
  ink: 0,
  highlighter: 0,
  rectangle: 0,
  ellipse: 0,
  line: 0,
  arrow: 0,
  text_box: 0,
  stamp: 0,
  signature: 0,
  datetime: 0,
  link: 0,
};

/**
 * Where a mark sits within its line box, as fractions.
 *
 * A highlight fills the line; an underline and a strikethrough are *rules* drawn
 * across a zero-height band — the stylesheet gives them borders instead of a
 * fill. Drawing an underline as a fat translucent box reads as a highlight in
 * the wrong colour, which is the whole reason this table exists.
 *
 * `underline` at 0.95 clears the descenders; `strikeout` at 0.5 lands on the
 * middle of the x-height, which is where a real strikethrough goes.
 */
export const TYPE_BAND: Record<AnnotationType, { offset: number; height: number }> = {
  highlight: { offset: 0, height: 1 },
  underline: { offset: 0.95, height: 0 },
  strikeout: { offset: 0.5, height: 0 },
  // Not band marks. A zero-height, zero-opacity band paints nothing, which is
  // what lets the annotation layer leave them to the ink layer without
  // having to know which ones they are.
  squiggly: { offset: 0, height: 0 },
  caret: { offset: 0, height: 0 },
  margin_note: { offset: 0, height: 0 },
  sticky_note: { offset: 0, height: 0 },
  ink: { offset: 0, height: 0 },
  highlighter: { offset: 0, height: 0 },
  rectangle: { offset: 0, height: 0 },
  ellipse: { offset: 0, height: 0 },
  line: { offset: 0, height: 0 },
  arrow: { offset: 0, height: 0 },
  text_box: { offset: 0, height: 0 },
  stamp: { offset: 0, height: 0 },
  signature: { offset: 0, height: 0 },
  datetime: { offset: 0, height: 0 },
  link: { offset: 0, height: 0 },
};

/**
 * The marks the annotation band layer paints.
 *
 * The band layer is the one that sits between the canvas and the text layer
 * and washes over the paper. Everything else — ink, shapes, notes, stamps, the
 * squiggly and the caret — is painted by the ink layer, which sits above the
 * text layer because those marks are *drawn on* the page rather than under the
 * words.
 *
 * Named rather than inferred from the opacity table: an inference from a
 * number is the kind of thing that quietly stops being true.
 */
export const BAND_LAYER_TYPES: readonly AnnotationType[] = [
  'highlight',
  'underline',
  'strikeout',
] as const;

/** Listing order (features 481–483). */
export type AnnotationSort = 'page' | 'color' | 'date';

export const ANNOTATION_SORT_LABELS: Record<AnnotationSort, string> = {
  page: 'Page',
  color: 'Colour',
  date: 'Date',
};

/** An annotation as it arrives over IPC. */
export interface Annotation {
  id: string;
  document_id: string;
  page_number: number;
  annotation_type: AnnotationType;
  content: string;
  color: string;
  selected_text: string;
  rects: Quad[];
  tags: string[];
  rotation: number;
  /**
   * The layer this mark belongs to (feature 478).
   *
   * The empty string is the default layer — a mark made before the reader
   * used layers belongs to no particular one, and saying so with a name would
   * be a lie.
   */
  layer: string;
  /**
   * The mark's precise geometry, when it has any (features 461–469).
   *
   * `none` for the band marks: a highlight is described by its rectangles
   * alone, and giving it an empty geometry would be one more thing to keep
   * in step.
   */
  geometry: MarkGeometry;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface AnnotationFilter {
  annotation_type?: string | null;
  color?: string | null;
  tag?: string | null;
  page?: number | null;
  include_deleted?: boolean;
}

export interface CreateAnnotationParams {
  document_id: string;
  page_number: number;
  annotation_type?: AnnotationType;
  content?: string;
  color?: string;
  selected_text: string;
  rects: Quad[];
  rotation?: number;
  tags?: string[];
  /** The mark's precise geometry, for the kinds that have one. */
  geometry?: MarkGeometry;
  /** The layer to file the mark in; omitted means the default layer. */
  layer?: string;
}

export interface UpdateAnnotationParams {
  annotation_type?: AnnotationType;
  content?: string;
  color?: string;
  rects?: Quad[];
  rotation?: number;
  tags?: string[];
}

/**
 * Whether an annotation is live, i.e. not in the trash.
 *
 * An explicit `deleted_at === null` rather than a truthiness test, to match the
 * `deleted_at IS NULL` the Rust service filters on. The two must agree: if this
 * said an empty string was live while the backend said trashed, the panel would
 * count annotations the page never paints, and feature 484's jump-to would land
 * on a mark that is not there.
 */
export function isLive(annotation: Annotation): boolean {
  return annotation.deleted_at === null;
}
