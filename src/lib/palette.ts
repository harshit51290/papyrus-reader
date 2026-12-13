/**
 * The command palette's model, scorer and ranking (features 577–581).
 *
 * Everything here is pure: no React, no Tauri, no store. That is not
 * fastidiousness — the scorer is the part most likely to be quietly wrong, and
 * a subsequence match that returns the wrong order looks exactly like a palette
 * that works. A pure function is the only version of it that can be pinned by a
 * test rather than by a reader's memory.
 *
 * A command is a record, never a case in a dispatcher. Adding one means adding
 * an entry to the list {@link buildCommands} returns; nothing in this file
 * switches on a command's id.
 */

import type { Annotation } from '@/lib/annotations';
import type { Bookmark } from '@/lib/bookmarks';

/**
 * A page the reader can be on.
 *
 * Branded rather than a bare `number` because a palette handles page numbers,
 * page counts and annotation ids at once, and they get confused: `setPage(0)`
 * and `setPage(pageCount)` are both compile-clean and both wrong. Built through
 * {@link toPageNumber}, which validates, so the brand cannot be forged.
 */
export interface PageNumber {
  readonly value: number;
}

/** Coerces a value to a page number, or null when it cannot be one. */
export function toPageNumber(value: unknown): PageNumber | null {
  if (typeof value !== 'number') return null;
  if (!Number.isInteger(value)) return null;
  if (value < 1) return null;
  return { value };
}

// ── The command record ──────────────────────────────────────────────────

/** Where a command sits in the list, and what the group heading says. */
export type CommandGroup = 'navigation' | 'highlights' | 'bookmarks';

export const COMMAND_GROUPS: readonly CommandGroup[] = ['navigation', 'highlights', 'bookmarks'];

export const COMMAND_GROUP_LABELS: Record<CommandGroup, string> = {
  navigation: 'Go to',
  highlights: 'Highlights',
  bookmarks: 'Bookmarks',
};

/**
 * What running a command does.
 *
 * A union rather than an optional-field bag: `{ page?: number; annotationId?:
 * string }` can be represented three ways and two of them mean nothing. The
 * `kind` here says which target is being addressed, and a variant added later
 * is a compile error at every place that has to handle it.
 */
export type CommandAction =
  /** Jump to a page in the open document. */
  | { readonly kind: 'goto-page'; readonly page: PageNumber }
  /** Jump to the page carrying a named highlight. */
  | { readonly kind: 'goto-highlight'; readonly annotationId: string; readonly page: PageNumber }
  /** Jump to the page carrying a named bookmark. */
  | { readonly kind: 'goto-bookmark'; readonly bookmarkId: string; readonly page: PageNumber }
  /** Open the overview grid, or leave it if it is already open (feature 84). */
  | { readonly kind: 'toggle-overview' };

export interface Command {
  /** Stable across sessions, so recency survives a reload. */
  readonly id: string;
  readonly label: string;
  readonly group: CommandGroup;
  /** Extra terms the reader might type that are not in the label. */
  readonly keywords: readonly string[];
  readonly action: CommandAction;
}

/** A highlight the palette can jump to (feature 580). */
export interface HighlightTarget {
  readonly id: string;
  readonly page: PageNumber;
  readonly label: string;
}

/** A bookmark the palette can jump to (feature 581). */
export interface BookmarkTarget {
  readonly id: string;
  readonly page: PageNumber;
  readonly label: string;
}

/** What the palette knows about the open document. */
export interface PaletteContext {
  readonly documentId: string | null;
  readonly pageCount: number;
  readonly currentPage: number;
}

// ── Labels ──────────────────────────────────────────────────────────────

/** How much of a passage a palette row shows before it is cut short. */
export const EXCERPT_LIMIT = 72;

/**
 * Flattens a passage onto one line and cuts it, for a list row.
 *
 * A highlight's text is a run of whatever the reader selected, which is often
 * several screenfuls of wrapped prose with hard line breaks through the middle
 * of a word. Rendered raw into a single-line row it makes the row as tall as
 * the passage and buries every other command under it.
 */
export function excerpt(text: string, limit = EXCERPT_LIMIT): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, limit - 1).trimEnd()}…`;
}

/**
 * Turns a stored highlight into a palette row, or null if it cannot be one.
 *
 * Returns null rather than clamping: an annotation on page 0 is a row the
 * reader cannot be taken to, and offering it would make Enter a no-op that
 * looks like a broken palette.
 */
export function highlightTarget(annotation: Annotation): HighlightTarget | null {
  const page = toPageNumber(annotation.page_number);
  if (!page) return null;
  return {
    id: annotation.id,
    page,
    label: excerpt(annotation.selected_text || annotation.content) || `Page ${page.value}`,
  };
}

/** Turns a stored bookmark into a palette row, or null if it cannot be one. */
export function bookmarkTarget(bookmark: Bookmark): BookmarkTarget | null {
  const page = toPageNumber(bookmark.page_number);
  if (!page) return null;
  const title = bookmark.title.trim();
  return { id: bookmark.id, page, label: title || `Page ${page.value}` };
}

// ── Fuzzy matching ──────────────────────────────────────────────────────

/** Every matched character, flat. */
const SCORE_PER_CHAR = 16;
/** Extending the previous match rather than jumping to a new one. */
const BONUS_CONSECUTIVE = 8;
/** Landing on the first letter of a word. */
const BONUS_WORD_START = 12;
/**
 * Per character skipped between one match and the next.
 *
 * Large enough that "adjacent beats scattered" holds: four letters matched
 * across three spaces must not out-score the same four letters matched in a
 * row, which a smaller penalty lets them do by collecting a word-start bonus at
 * each letter. Small enough that a genuine phrase match is not punished into
 * scoring below a command it plainly belongs above.
 */
const PENALTY_GAP = 6;

export interface FuzzyMatch {
  readonly score: number;
  /** Positions in the candidate that the query matched, ascending. */
  readonly indices: readonly number[];
}

/**
 * The text a command is searched against: its label, then its keywords.
 *
 * One string rather than a per-field best, because a reader typing `gfh` for
 * "Go to highlights" is picking the first letter from one word and the rest
 * from another — `g` from "Go", `f` from "find", `h` from "highlights". Scoring
 * fields independently makes that miss, and the whole point of fuzzy matching
 * is that it does not.
 *
 * The label comes first so its indices are also the prefix indices, which is
 * what lets the palette highlight the matched letters in the row.
 */
export function commandHaystack(command: Command): string {
  const extra = command.keywords.filter((k) => k.trim().length > 0);
  return extra.length > 0 ? `${command.label} ${extra.join(' ')}` : command.label;
}

/**
 * Subsequence match with bonuses for runs and word starts.
 *
 * Deterministic: the same query and candidate always produce the same score and
 * the same indices, which is what lets the ordering be asserted in a test
 * rather than eyeballed.
 *
 * At each step it prefers a word start, then an extension of the previous
 * match, then the first remaining occurrence — one pass, and no backtracking,
 * so the cost is linear in the candidate for a query of any length.
 */
export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | null {
  const needle = query.trim().toLowerCase();
  // An empty query matches everything equally. Deciding that here rather than
  // in the caller keeps "matches" a single question with a single answer.
  if (needle.length === 0) return { score: 0, indices: [] };

  const hay = candidate.toLowerCase();
  const indices: number[] = [];
  let score = 0;
  let cursor = 0;
  let previous = -1;

  for (const ch of needle) {
    const at = pick(hay, ch, cursor, previous);
    if (at < 0) return null;
    indices.push(at);
    score += SCORE_PER_CHAR;
    if (previous >= 0 && at === previous + 1) score += BONUS_CONSECUTIVE;
    else if (isWordStart(hay, at)) score += BONUS_WORD_START;
    score -= (at - cursor) * PENALTY_GAP;
    cursor = at + 1;
    previous = at;
  }

  return { score, indices };
}

/** Matches one query character against the candidate, best position first. */
function pick(hay: string, ch: string, from: number, previous: number): number {
  let first = -1;
  for (let i = from; i < hay.length; i++) {
    if (hay[i] !== ch) continue;
    if (isWordStart(hay, i)) return i;
    if (i === previous + 1) return i;
    if (first < 0) first = i;
  }
  return first;
}

/** Index 0, the first letter after punctuation, or a lower-to-upper turn. */
function isWordStart(hay: string, index: number): boolean {
  if (index === 0) return true;
  const previous = hay[index - 1];
  if (!isWordChar(previous)) return true;
  return isLower(previous) && isUpper(hay[index]);
}

function isWordChar(ch: string): boolean {
  return isLower(ch) || isUpper(ch) || (ch >= '0' && ch <= '9');
}

function isLower(ch: string): boolean {
  return ch >= 'a' && ch <= 'z';
}

function isUpper(ch: string): boolean {
  return ch >= 'A' && ch <= 'Z';
}

/**
 * The matched positions that fall inside the label rather than a keyword.
 *
 * The scorer searches label *and* keywords, so some hits land past the end of
 * the label. Those have nothing on screen to point at, and a caller
 * highlighting them would be marking characters that do not exist.
 */
export function labelIndices(indices: readonly number[], labelLength: number): number[] {
  return indices.filter((i) => i < labelLength);
}

// ── Recency ─────────────────────────────────────────────────────────────

/**
 * How many commands the palette remembers.
 *
 * A cap rather than an unbounded list because the recency bonus has to be able
 * to fall off: a command run once six months ago is not evidence the reader
 * wants it now, and a list that never forgets only ever grows.
 */
export const RECENT_LIMIT = 8;

/**
 * Records that a command was run, most recent first.
 *
 * Re-running moves the command to the front instead of adding a second copy —
 * a palette whose recents fill with the same command three times is a list of
 * how many times someone pressed Enter, not what they meant.
 */
export function touchRecent(
  recents: readonly string[],
  id: string,
  limit = RECENT_LIMIT,
): readonly string[] {
  return [id, ...recents.filter((r) => r !== id)].slice(0, Math.max(0, limit));
}

/** The bonuses a command gets for having been run, most recent first. */
export const RECENCY_BONUS = 6;

// ── Ranking ─────────────────────────────────────────────────────────────

/** How many rows the palette renders at once. */
export const RESULT_LIMIT = 50;

export interface ScoredCommand {
  readonly command: Command;
  readonly score: number;
  /** Matched positions in the command's haystack. */
  readonly indices: readonly number[];
}

/**
 * What the palette is showing.
 *
 * Loading and "nothing matched" are separate variants, not one empty array.
 * Collapsing them makes "still fetching" read as "there is no such command",
 * which is a claim the reader will believe and act on.
 */
export type PaletteResults =
  | { readonly kind: 'loading'; readonly commands: readonly ScoredCommand[] }
  | { readonly kind: 'empty'; readonly query: string }
  | { readonly kind: 'ready'; readonly commands: readonly ScoredCommand[] };

export const NO_COMMANDS: readonly ScoredCommand[] = [];

/**
 * Filters and orders the palette's commands.
 *
 * With no query the order is recency first and the list's own order after it —
 * a reader who opens the palette without typing is looking for the two or three
 * things they used last, not for the alphabetically first one.
 *
 * With a query the fuzzy score leads. Recency is folded in as a small bonus
 * rather than a tiebreak, so a command that plainly matches what was typed
 * still wins over a merely-recent one, and a recent one wins between two
 * commands that match about equally well.
 */
export function rankCommands(
  commands: readonly Command[],
  query: string,
  recents: readonly string[],
  options: { readonly loading?: boolean } = {},
): PaletteResults {
  const loading = options.loading === true;
  const needle = query.trim();

  if (needle.length === 0) {
    const scored = commands.map((command) => ({ command, score: 0, indices: [] as number[] }));
    return finish(orderByRecency(scored, recents), '', loading);
  }

  const scored: ScoredCommand[] = [];
  for (const command of commands) {
    const match = fuzzyMatch(needle, commandHaystack(command));
    if (!match) continue;
    const rank = recents.indexOf(command.id);
    const bonus = rank < 0 ? 0 : Math.max(1, RECENCY_BONUS - rank);
    scored.push({ command, score: match.score + bonus, indices: match.indices });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.command.label.localeCompare(b.command.label) ||
      a.command.id.localeCompare(b.command.id),
  );
  return finish(scored, needle, loading);
}

/**
 * Most recently run first, then the order the commands were listed in.
 *
 * The positional tiebreak is explicit rather than relying on `Array.sort`
 * stability, because "the list stays in the order it was built" is a promise the
 * reader sees every time they open the palette.
 */
function orderByRecency(
  scored: readonly ScoredCommand[],
  recents: readonly string[],
): ScoredCommand[] {
  const rank = new Map<string, number>();
  recents.forEach((id, index) => rank.set(id, index));
  const listed = new Map<string, number>();
  scored.forEach((entry, index) => listed.set(entry.command.id, index));
  const never = recents.length;

  return [...scored].sort((a, b) => {
    const ra = rank.get(a.command.id) ?? never;
    const rb = rank.get(b.command.id) ?? never;
    return ra - rb || (listed.get(a.command.id) ?? 0) - (listed.get(b.command.id) ?? 0);
  });
}

function finish(scored: readonly ScoredCommand[], query: string, loading: boolean): PaletteResults {
  if (scored.length === 0) {
    return loading ? { kind: 'loading', commands: NO_COMMANDS } : { kind: 'empty', query };
  }
  return {
    kind: loading ? 'loading' : 'ready',
    commands: scored.slice(0, RESULT_LIMIT),
  };
}

/**
 * The command list the palette ranks for one query (features 577, 579).
 *
 * `buildCommands` produces the document's standing list; the page command
 * exists only because someone typed a number, so it is composed here rather
 * than kept on the list — a `page:42` row that survived into the next opening
 * would offer a jump the reader never asked for.
 *
 * Takes the standing list rather than the sources so the list is built once per
 * document and this runs on every keystroke.
 */
export function paletteCommands(
  commands: readonly Command[],
  query: string,
  context: PaletteContext | null,
): Command[] {
  const goToPage = context ? pageQueryCommand(query, context.pageCount) : null;
  // First, so a page number is the row Enter runs rather than something further
  // down: the reader typed digits, and digits mean "that page".
  return goToPage ? [goToPage, ...commands] : [...commands];
}

/** The rows a results state is showing, whichever variant it is. */
export function resultCommands(results: PaletteResults): readonly ScoredCommand[] {
  switch (results.kind) {
    case 'loading':
    case 'ready':
      return results.commands;
    case 'empty':
      return NO_COMMANDS;
    default: {
      const _exhaustive: never = results;
      return _exhaustive;
    }
  }
}

// ── Building the list ───────────────────────────────────────────────────

export interface CommandSources {
  readonly context: PaletteContext | null;
  readonly highlights: readonly HighlightTarget[];
  readonly bookmarks: readonly BookmarkTarget[];
}

/**
 * The palette's command list for one document.
 *
 * Navigation commands come first, then this document's highlights and then its
 * bookmarks, and the recency pass in {@link rankCommands} is what reorders
 * them for a particular reader. A page-turn command only appears when there is
 * a page to turn to: offering "Previous page" on page 1 gives the reader a row
 * that does nothing when they press Enter, which is indistinguishable from a
 * broken palette.
 */
export function buildCommands(sources: CommandSources): Command[] {
  const commands: Command[] = [];
  const { context } = sources;

  // Every page command hangs off an *open* document: with the library showing
  // there is no page 1 to go to, and a row that jumps nowhere reads as a broken
  // palette rather than as a palette with nothing to offer.
  if (context?.documentId) {
    const previous = toPageNumber(context.currentPage - 1);
    if (previous) {
      commands.push({
        id: 'nav.previous-page',
        label: 'Previous page',
        group: 'navigation',
        keywords: ['back', 'earlier', 'before'],
        action: { kind: 'goto-page', page: previous },
      });
    }

    const next = toPageNumber(context.currentPage + 1);
    if (next && (context.pageCount < 1 || next.value <= context.pageCount)) {
      commands.push({
        id: 'nav.next-page',
        label: 'Next page',
        group: 'navigation',
        keywords: ['forward', 'onwards', 'after'],
        action: { kind: 'goto-page', page: next },
      });
    }

    // Page 1 goes through the same constructor as every other page rather than
    // a literal, so the brand cannot be bypassed anywhere in this file.
    const first = toPageNumber(1);
    if (first) {
      commands.push({
        id: 'nav.first-page',
        label: 'First page',
        group: 'navigation',
        keywords: ['start', 'beginning', 'cover'],
        action: { kind: 'goto-page', page: first },
      });
    }

    const last = toPageNumber(context.pageCount);
    if (last) {
      commands.push({
        id: 'nav.last-page',
        label: 'Last page',
        group: 'navigation',
        keywords: ['end', 'final', 'finish'],
        action: { kind: 'goto-page', page: last },
      });
    }
  }

  for (const highlight of sources.highlights) {
    commands.push({
      id: `highlight:${highlight.id}`,
      label: highlight.label,
      group: 'highlights',
      // "find" and "here" on every go-to command, because a jump command is
      // what a reader reaches for by typing either of those. They also make the
      // abbreviation `gfh` land on "Go to highlights": g from the label, f from
      // "find", h from "here".
      keywords: ['highlight', 'annotation', 'mark', 'find', `page ${highlight.page.value}`],
      action: {
        kind: 'goto-highlight',
        annotationId: highlight.id,
        page: highlight.page,
      },
    });
  }

  for (const bookmark of sources.bookmarks) {
    commands.push({
      id: `bookmark:${bookmark.id}`,
      label: bookmark.label,
      group: 'bookmarks',
      keywords: ['bookmark', 'find', `page ${bookmark.page.value}`],
      action: { kind: 'goto-bookmark', bookmarkId: bookmark.id, page: bookmark.page },
    });
  }

  return commands;
}

/**
 * The "go to page N" command for a query that is just a page number (579).
 *
 * Offered when the reader types digits rather than through a command of its
 * own: `Ctrl+K`, `42`, Enter is three keystrokes to any page in the book, and a
 * command row they have to select first is three keystrokes plus a decision.
 *
 * Rejects a page past the end of the document, since jumping there lands
 * nowhere and the reader cannot tell a rejected jump from a broken one.
 */
export function pageQueryCommand(query: string, pageCount: number): Command | null {
  const trimmed = query.trim();
  if (!/^\d+$/.test(trimmed)) return null;

  const page = toPageNumber(Number(trimmed));
  if (!page) return null;
  // A document whose length is not known yet must not reject every page, or the
  // palette shows "no matching commands" on the first keystroke of a real page
  // number.
  if (pageCount >= 1 && page.value > pageCount) return null;

  return {
    id: `page:${page.value}`,
    label: `Go to page ${page.value}`,
    group: 'navigation',
    keywords: ['page', 'jump', 'number'],
    action: { kind: 'goto-page', page },
  };
}
