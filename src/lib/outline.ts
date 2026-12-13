/**
 * Outline (table of contents) logic.
 *
 * Kept as pure functions rather than living inside the component: deciding
 * which entry is "current" is the part most likely to be wrong, and this way
 * it is testable without rendering anything.
 */

import type { OutlineEntry } from '@/lib/api';

/** Indentation in pixels per nesting level. */
export const INDENT_PX = 12;

/** Guards against a malformed outline nesting thousands deep. */
export const MAX_INDENT_LEVEL = 6;

/**
 * Index of the entry that governs `page`, or -1.
 *
 * The current section is the **last** entry at or before the page, in document
 * order. That handles a chapter whose subsections start on the same page: on
 * page 1 you are in "Background", not "Introduction".
 *
 * Entries past the page are ignored, so scanning backwards from the end is
 * both correct and cheap.
 */
export function activeOutlineIndex(entries: OutlineEntry[], page: number): number {
  let active = -1;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].page_number <= page) {
      active = i;
    } else {
      // Document order is not guaranteed to be monotonic by page (a badly
      // generated PDF can point a late heading at an early page), so we keep
      // scanning rather than breaking.
      continue;
    }
  }
  return active;
}

/**
 * The chain of entries enclosing `page`, outermost first.
 *
 * Walking back from the active entry, an entry is an ancestor only if its level
 * is shallower than everything seen since. This reconstructs the hierarchy
 * from a flat list without needing the parent links the backend omits.
 */
export function outlineTrail(entries: OutlineEntry[], page: number): OutlineEntry[] {
  const active = activeOutlineIndex(entries, page);
  if (active < 0) return [];

  const trail: OutlineEntry[] = [entries[active]];
  let currentLevel = entries[active].level;

  for (let i = active - 1; i >= 0; i--) {
    if (entries[i].level < currentLevel) {
      trail.unshift(entries[i]);
      currentLevel = entries[i].level;
      if (currentLevel === 0) break;
    }
  }
  return trail;
}

/** Indentation width for an entry, capped so deep nesting stays readable. */
export function indentFor(entry: OutlineEntry): number {
  return Math.min(entry.level, MAX_INDENT_LEVEL) * INDENT_PX;
}

/**
 * Next entry strictly after `index`, for "next section" navigation.
 *
 * Returns the next entry regardless of level, which is what a reader pressing
 * "next section" expects.
 */
export function nextEntryIndex(entries: OutlineEntry[], index: number): number {
  return index < entries.length - 1 ? index + 1 : -1;
}

/** Previous entry, for "previous section" navigation. */
export function previousEntryIndex(entries: OutlineEntry[], index: number): number {
  return index > 0 ? index - 1 : -1;
}
