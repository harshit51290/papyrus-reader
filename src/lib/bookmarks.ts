/**
 * Bookmark vocabulary (features 508–517).
 *
 * Split out from the API layer for the same reason the annotation vocabulary is:
 * the rail, the panel, the toolbar star and the tests all need to agree on one
 * list, and a kind invented twice is a kind one of them does not handle.
 *
 * The three kinds mirror `BookmarkKind` in Rust exactly. They are all *a place
 * in the document*, which is why they share one table — but the reader treats
 * them differently, so they stay distinct here.
 */

/**
 * What a bookmark is for.
 *
 * - `named` — the reader named it themselves.
 * - `quick` — the one-click star made it.
 * - `auto` — the position the app keeps for them. Never shown in the list; it
 *   is bookkeeping, and a reader opening their bookmarks wants the places they
 *   chose.
 */
export type BookmarkKind = 'named' | 'quick' | 'auto';

export const BOOKMARK_KINDS: readonly BookmarkKind[] = ['named', 'quick', 'auto'] as const;

/**
 * The kinds a reader can actually see and act on.
 *
 * `auto` is excluded on purpose — it would appear in the panel as a nameless
 * row that moves by itself, which reads as a bug.
 */
export const LISTED_BOOKMARK_KINDS: readonly BookmarkKind[] = ['named', 'quick'] as const;

export function isBookmarkKind(value: unknown): value is BookmarkKind {
  return typeof value === 'string' && (BOOKMARK_KINDS as readonly string[]).includes(value);
}

/** A bookmark as it arrives over IPC. Field names are snake_case, as Rust serialises them. */
export interface Bookmark {
  id: string;
  document_id: string;
  page_number: number;
  title: string;
  note: string;
  color: string;
  kind: BookmarkKind;
  folder_id: string | null;
  /** Where on the page the bookmark sits, 0 at the top and 1 at the bottom. */
  y_offset: number;
  created_at: string;
  updated_at: string;
}

/** A folder that groups bookmarks (feature 510). */
export interface BookmarkFolder {
  id: string;
  document_id: string;
  name: string;
  color: string;
  parent_id: string | null;
  created_at: string;
  /** How many bookmarks are filed in it. */
  bookmark_count: number;
}

/** One page the reader has been on (feature 517). */
export interface ReadingPosition {
  page_number: number;
  first_seen: string;
  last_seen: string;
  visits: number;
}

export interface CreateBookmarkParams {
  document_id: string;
  page_number: number;
  title?: string;
  note?: string;
  color?: string;
  kind?: BookmarkKind;
  folder_id?: string | null;
  y_offset?: number;
}

/**
 * A partial update. Only the fields present are written.
 *
 * `unfile` is separate rather than a nullable `folder_id` for the same reason
 * the Rust type has it: an absent key and an explicit `null` are the same thing
 * to `JSON.parse`, so one nullable field cannot say both "leave the folder
 * alone" and "take this bookmark out of its folder".
 */
export interface UpdateBookmarkParams {
  title?: string;
  note?: string;
  color?: string;
  folder_id?: string;
  /** Files the bookmark out of whatever folder it was in. */
  unfile?: boolean;
  y_offset?: number;
}

export interface CreateBookmarkFolderParams {
  document_id: string;
  name: string;
  color?: string;
  parent_id?: string | null;
}

/** The default bookmark colour. Mirrors `DEFAULT_COLOR` in the Rust service. */
export const DEFAULT_BOOKMARK_COLOR = '#6366f1';

/** The colours offered for folders, drawn from the annotation palette. */
export const BOOKMARK_FOLDER_COLORS = [
  { name: 'Indigo', value: '#6366f1' },
  { name: 'Sky', value: '#38bdf8' },
  { name: 'Teal', value: '#2dd4bf' },
  { name: 'Lime', value: '#84cc16' },
  { name: 'Amber', value: '#fbbf24' },
  { name: 'Orange', value: '#fb923c' },
  { name: 'Rose', value: '#fb7185' },
  { name: 'Violet', value: '#a78bfa' },
] as const;

/**
 * Whether a colour is a legal bookmark colour.
 *
 * The colour reaches the DOM as a CSS custom property, exactly as an
 * annotation's does, so the same hex rule applies. The Rust service enforces it
 * too — neither half is optional, since the browser build never reaches Rust.
 */
export function isBookmarkColor(value: unknown): value is string {
  return (
    typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)
  );
}

/**
 * Coerces any value to a legal colour.
 *
 * Falls back rather than rejecting, because a colour is never important enough
 * to lose a bookmark over: the reader keeps their note and gets the default.
 */
export function normalizeBookmarkColor(value: unknown): string {
  return isBookmarkColor(value) ? value.toLowerCase() : DEFAULT_BOOKMARK_COLOR;
}

/** The accessible name of a folder colour, for the picker's tooltips. */
export function folderColorName(value: string): string {
  const found = BOOKMARK_FOLDER_COLORS.find((c) => c.value.toLowerCase() === value.toLowerCase());
  return found?.name ?? value;
}

/**
 * The title the one-click star gives a bookmark (feature 511).
 *
 * Derived rather than stored so the page number in the panel and the one in the
 * list cannot disagree, and so an untitled bookmark still reads as something
 * rather than as a blank row.
 */
export function quickBookmarkTitle(page: number): string {
  return `Page ${page}`;
}

/**
 * What a bookmark shows in the panel when it has no title.
 *
 * The star's auto-title is the normal case for a quick bookmark, but a named
 * bookmark the reader cleared must not become a nameless row, so it falls back
 * to the page.
 */
export function displayTitle(bookmark: Pick<Bookmark, 'title' | 'page_number'>): string {
  return bookmark.title.trim() || `Page ${bookmark.page_number}`;
}

/** Whether the reader can see this bookmark in the list. */
export function isListed(bookmark: Pick<Bookmark, 'kind'>): boolean {
  return bookmark.kind !== 'auto';
}

/** Whether a search term matches a bookmark (feature 514). */
export function matchesQuery(
  bookmark: Pick<Bookmark, 'title' | 'note' | 'page_number'>,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;

  // A bare number is a page number. Offering that is not a special case, it is
  // what a reader typing "42" into a bookmark search means, and they would be
  // disappointed by a text-only search that found nothing.
  if (/^\d+$/.test(needle) && String(bookmark.page_number) === needle) return true;

  return (
    bookmark.title.toLowerCase().includes(needle) ||
    bookmark.note.toLowerCase().includes(needle) ||
    String(bookmark.page_number).includes(needle)
  );
}

/**
 * A page's bookmark count, keyed by page for the rail's markers (feature 149).
 *
 * Accepts the sparse record that arrives over IPC, where an absent page means
 * zero rather than "unknown".
 */
export function pageCountsToMap(counts: Record<string, number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const [page, count] of Object.entries(counts)) {
    const n = Number(page);
    if (Number.isFinite(n) && count > 0) out.set(n, count);
  }
  return out;
}
