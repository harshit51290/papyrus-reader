/**
 * The UI customization features that are pure state and formatting, with no
 * window management or fenced component work: rounded corners, a favorites
 * shelf, a breadcrumb trail, a presentation timer and HUD opacity/size
 * (features 888, 930, 931, 938 and 940).
 *
 * Per-workspace layouts, multi-window drag, window snapping and the tab bar
 * need `App.tsx` and the Tauri window API, so they stay in `OPEN-DECISIONS.md`
 * as blocked rather than being pretended here.
 */

// ---- 888. Rounded corners --------------------------------------------------

/** The three corner choices offered in the appearance panel. */
export type CornerStyle = 'sharp' | 'soft' | 'round';

export const CORNER_STYLES: readonly CornerStyle[] = ['sharp', 'soft', 'round'];

/** CSS radius for each choice, in px. */
export const CORNER_RADIUS_PX: Readonly<Record<CornerStyle, number>> = {
  sharp: 0,
  soft: 6,
  round: 12,
};

export function cornerStyleLabel(style: CornerStyle): string {
  switch (style) {
    case 'sharp':
      return 'Sharp corners';
    case 'soft':
      return 'Soft corners';
    case 'round':
      return 'Round corners';
  }
}

/** Read a corner style from a persisted value, falling back to the default. */
export function parseCornerStyle(value: unknown): CornerStyle {
  return typeof value === 'string' && (CORNER_STYLES as readonly string[]).includes(value)
    ? (value as CornerStyle)
    : 'soft';
}

// ---- 930. Bookmarks bar / favorites shelf ---------------------------------

/** A pinned destination on the favorites shelf. */
export interface Favorite {
  readonly id: string;
  readonly documentId: string;
  readonly title: string;
  readonly page: number;
}

/** The most favorites the shelf can show before it overflows. */
export const MAX_FAVORITES = 12;

/** Validate a favorite from storage or an import. */
export function parseFavorite(value: unknown): Favorite | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.trim() === '') return null;
  if (typeof record.documentId !== 'string' || record.documentId.trim() === '') return null;
  if (typeof record.title !== 'string' || record.title.trim() === '') return null;
  if (!Number.isInteger(record.page) || (record.page as number) < 1) return null;
  return {
    id: record.id,
    documentId: record.documentId,
    title: record.title,
    page: record.page as number,
  };
}

/** Pin a favorite, replacing one with the same id and dropping the oldest. */
export function upsertFavorite(list: readonly Favorite[], favorite: Favorite): Favorite[] {
  // One shelf slot per document: pinning a new page in the same document
  // moves the favorite rather than adding a second one.
  const kept = list.filter(
    (entry) => entry.id !== favorite.id && entry.documentId !== favorite.documentId,
  );
  return [...kept, favorite].slice(-MAX_FAVORITES);
}

/** The shelf for one document, in the order it was pinned. */
export function favoritesForDocument(list: readonly Favorite[], documentId: string): Favorite[] {
  return list.filter((favorite) => favorite.documentId === documentId);
}

// ---- 931. Breadcrumb navigation bar ---------------------------------------

/** One rendered crumb, each with the page it points back to. */
export interface Crumb {
  readonly label: string;
  readonly page: number | null;
}

/** Build a trail from the section path and the reader's current page. */
export function breadcrumbTrail(
  sections: readonly string[],
  currentLabel: string,
  currentPage: number,
): Crumb[] {
  const trail: Crumb[] = sections
    .filter((label) => label.trim() !== '')
    .map((label, index) => ({ label, page: index === 0 ? 1 : null }));
  trail.push({
    label: currentLabel,
    page: Number.isInteger(currentPage) && currentPage > 0 ? currentPage : null,
  });
  return trail;
}

/** The single-line text the bar shows when it is too narrow for every crumb. */
export function breadcrumbLabel(trail: readonly Crumb[]): string {
  return trail.map((crumb) => crumb.label).join(' › ');
}

// ---- 938. Presentation timer overlay --------------------------------------

/** The remaining time, and whether the presenter has run out. */
export interface PresentationTimer {
  readonly remainingMs: number;
  readonly finished: boolean;
}

/** Time left on a countdown started at `startedAtMs`. */
export function presentationTimer(
  startedAtMs: number,
  durationMs: number,
  nowMs: number,
): PresentationTimer {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return { remainingMs: 0, finished: true };
  }
  const remainingMs = Math.max(0, startedAtMs + durationMs - nowMs);
  return { remainingMs, finished: remainingMs === 0 };
}

/** `m:ss`, the only format that fits in a small overlay. */
export function timerLabel(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

// ---- 940. HUD opacity and size ---------------------------------------------

/** The two numbers the HUD customization panel exposes. */
export interface HudSettings {
  readonly opacity: number;
  readonly scale: number;
}

export const DEFAULT_HUD: HudSettings = { opacity: 0.9, scale: 1 };

/** Clamp both numbers into a usable range, refusing corrupt values. */
export function clampHud(value: Partial<HudSettings> = {}): HudSettings {
  const safe = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === 'number' && Number.isFinite(candidate)
      ? Math.min(max, Math.max(min, candidate))
      : fallback;
  return {
    opacity: safe(value.opacity, DEFAULT_HUD.opacity, 0.2, 1),
    scale: safe(value.scale, DEFAULT_HUD.scale, 0.7, 1.6),
  };
}

/** The inline style the overlay applies, kept as a plain value for tests. */
export function hudStyle(settings: HudSettings): { opacity: number; fontSize: string } {
  const clamped = clampHud(settings);
  return { opacity: clamped.opacity, fontSize: `${(clamped.scale * 100).toFixed(0)}%` };
}
