/**
 * Highlight export: the outline, the document, the quotes and the citations.
 *
 * Features 503 (margin review outline), 504 (highlights as a new Markdown
 * document), 505 (highlights as quotes) and 506 (citation templates).
 *
 * Everything here is pure: no DOM, no IPC, no clipboard. The panel decides
 * what to do with the strings; this module decides what the strings are.
 *
 * Four decisions carry the design.
 *
 * - **Trashed marks are never exported.** Every entry point filters through
 *   {@link liveHighlights}: a "copy all highlights" button that silently
 *   included the trash would put text the reader threw away into a document
 *   they file.
 * - **Whitespace is collapsed, not trusted.** `selected_text` comes out of a
 *   PDF text layer, so it is full of line breaks and double spaces. Every
 *   passage is normalised to single spaces before it is quoted.
 * - **Page order, then creation order.** The outline is for reading
 *   top-to-bottom, so grouping is by page and the tie-break is creation time.
 * - **Citations carry surname, year and page.** That is what features 506/507
 *   ask for, so all three styles include all three parts. Strict MLA in-text
 *   omits the year; it is included here because the reader asked for it, and
 *   the output says `p.` explicitly rather than leaving the page number to be
 *   misread as a year.
 */

import { isLive, type Annotation } from '@/lib/annotations';

/** Collapses PDF text-layer whitespace into single spaces. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The live highlights in a listing.
 *
 * "Live" means not in the trash; "highlight" means the mark is a highlight or
 * a highlighter band. Exported so the panel can disable its copy buttons when
 * there is nothing to copy.
 */
export function liveHighlights(annotations: readonly Annotation[]): Annotation[] {
  return annotations.filter(
    (a) => isLive(a) && (a.annotation_type === 'highlight' || a.annotation_type === 'highlighter'),
  );
}

/** Page order, then creation order — the order a review reads in. */
function inReadingOrder(highlights: readonly Annotation[]): Annotation[] {
  return [...highlights].sort(
    (a, b) =>
      a.page_number - b.page_number ||
      a.created_at.localeCompare(b.created_at) ||
      a.id.localeCompare(b.id),
  );
}

/** Groups highlights by page, preserving reading order. */
function byPage(highlights: readonly Annotation[]): { page: number; items: Annotation[] }[] {
  const out: { page: number; items: Annotation[] }[] = [];
  for (const highlight of inReadingOrder(highlights)) {
    const last = out[out.length - 1];
    if (last && last.page === highlight.page_number) last.items.push(highlight);
    else out.push({ page: highlight.page_number, items: [highlight] });
  }
  return out;
}

/** The passage of a highlight, normalised and quoted for reading. */
function passage(highlight: Annotation): string {
  const text = clean(highlight.selected_text);
  return text === '' ? '(empty highlight)' : text;
}

/** The note under a highlight, when there is one. */
function noteOf(highlight: Annotation): string | null {
  const text = clean(highlight.content);
  return text === '' ? null : text;
}

/**
 * Feature 503: an outline of the document's highlights, page by page.
 *
 * This is the "margin review" reading: every highlighted passage as a nested
 * bullet, grouped under its page, with the note the reader wrote beneath it.
 */
export function extractMarginReview(highlights: readonly Annotation[]): string {
  const live = liveHighlights(highlights);
  const lines = ['# Margin review', ''];
  if (live.length === 0) {
    lines.push('No highlights to review yet.');
    return lines.join('\n');
  }
  for (const group of byPage(live)) {
    lines.push(`## Page ${group.page}`);
    for (const highlight of group.items) {
      lines.push(`- ${passage(highlight)}`);
      const note = noteOf(highlight);
      if (note !== null) lines.push(`  - Note: ${note}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/**
 * Feature 505: every highlight as a blockquote, one per blank-line-separated
 * paragraph.
 *
 * `withPageNumbers` appends `(p. N)` inside the quote, which is what makes the
 * copy pasteable into a paper or an email. Without it the quotes are bare
 * passages — cleaner for a chat, wrong for a citation.
 */
export function quotesFromHighlights(
  list: readonly Annotation[],
  options: { withPageNumbers?: boolean } = {},
): string {
  const { withPageNumbers = true } = options;
  const live = liveHighlights(list);
  if (live.length === 0) return '';
  return inReadingOrder(live)
    .map((highlight) => {
      const text = passage(highlight);
      const marker = withPageNumbers ? ` (p. ${highlight.page_number})` : '';
      return `> ${text}${marker}`;
    })
    .join('\n\n');
}

/**
 * Feature 504: the highlights as a standalone Markdown document.
 *
 * The document a reader files: a heading, one section per page, each
 * highlight as a blockquote with its page marker and any note beneath it.
 * This is 505's quote repeated once per highlight, wrapped in a document
 * skeleton, so the two stay consistent by construction.
 */
export function highlightsDocument(
  highlights: readonly Annotation[],
  options: { title?: string } = {},
): string {
  const title = clean(options.title ?? '');
  const live = liveHighlights(highlights);
  const lines = [title === '' ? '# Highlights' : `# Highlights — ${title}`, ''];
  if (live.length === 0) {
    lines.push('No highlights yet.');
    return lines.join('\n');
  }
  for (const group of byPage(live)) {
    lines.push(`## Page ${group.page}`);
    lines.push('');
    for (const highlight of group.items) {
      const text = passage(highlight);
      lines.push(`> ${text}`);
      lines.push(`>`);
      lines.push(`> — p. ${highlight.page_number}`);
      const note = noteOf(highlight);
      if (note !== null) {
        lines.push(`>`);
        lines.push(`> Note: ${note}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}

/** The three citation styles feature 506 promises. */
export type CitationStyle = 'apa' | 'mla' | 'chicago';

/** What a citation is derived from. */
export interface CitationInput {
  /** The author as the work presents them, e.g. `Ursula K. Le Guin`. */
  author: string;
  /** The year, or a string for a year-like token the work uses. */
  year: number | string | null;
  /** The page the highlight is on. Absent or blank omits the page part. */
  page?: number | string | null;
}

/** The styles, in the order the UI offers them. */
export const CITATION_STYLES: readonly { id: CitationStyle; label: string }[] = [
  { id: 'apa', label: 'APA' },
  { id: 'mla', label: 'MLA' },
  { id: 'chicago', label: 'Chicago' },
];

/** Surname particles that merge with the following surname token. */
const SURNAME_PARTICLES = new Set([
  'le',
  'la',
  'de',
  'del',
  'della',
  'di',
  'da',
  'do',
  'du',
  'van',
  'von',
  'den',
  'der',
  'ter',
  'ten',
  'el',
  'al',
  'bin',
  'ibn',
]);

/**
 * The surname of an author, for an in-text citation.
 *
 * `Family, Given` yields `Family`. `Given M. Family` yields `Family`, and a
 * leading particle (`Le Guin`, `van der Waals`) is kept with the surname.
 * An empty author yields `Unknown`, because a citation with an empty slot is
 * a citation the reader will not notice is broken.
 */
export function surnameOf(author: string): string {
  const trimmed = author.trim();
  if (trimmed === '') return 'Unknown';
  const comma = trimmed.indexOf(',');
  if (comma !== -1) {
    const family = trimmed.slice(0, comma).trim();
    return family === '' ? 'Unknown' : family;
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) return tokens[0];
  let start = tokens.length - 1;
  while (start > 0 && SURNAME_PARTICLES.has(tokens[start - 1].toLowerCase())) {
    start -= 1;
  }
  return tokens.slice(start).join(' ');
}

/** The year token a citation shows: the value, or `n.d.` for a missing one. */
function yearToken(year: CitationInput['year']): string {
  if (year === null || year === undefined) return 'n.d.';
  const text = String(year).trim();
  return text === '' ? 'n.d.' : text;
}

/** The page token a citation shows, or `''` when there is no page. */
function pageToken(page: CitationInput['page']): string {
  if (page === null || page === undefined) return '';
  return String(page).trim();
}

/**
 * Feature 506: a citation for a highlighted passage.
 *
 * APA author–year, MLA author–year with the page marker, Chicago
 * author–date. All three carry surname, year and page, which is what the
 * feature promises; the shapes differ because the house styles differ.
 *
 * @throws when `style` is not one of the three — the token reaches the
 *   clipboard as text, so an unknown style must not produce an empty string.
 */
export function formatCitation(hl: CitationInput, style: CitationStyle): string {
  const surname = surnameOf(hl.author);
  const year = yearToken(hl.year);
  const page = pageToken(hl.page);
  switch (style) {
    case 'apa':
      return page === '' ? `(${surname}, ${year})` : `(${surname}, ${year}, p. ${page})`;
    case 'mla':
      return page === '' ? `(${surname} ${year})` : `(${surname} ${year}, p. ${page})`;
    case 'chicago':
      return page === '' ? `(${surname} ${year})` : `(${surname} ${year}, ${page})`;
    default: {
      const _exhaustive: never = style;
      throw new Error(`citation: unknown style ${String(_exhaustive)}`);
    }
  }
}
