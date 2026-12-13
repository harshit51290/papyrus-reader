/**
 * The appearance preferences that are not colours: the fonts, the layout
 * choices, the motion controls and the night-mode schedule (features 886,
 * 889–897, 900, 911–914, 919–921, 932–933).
 *
 * Pure domain logic. No React, no Tauri, no DOM. The store in
 * `@/store/appearance` holds the reader's choices; this module holds the
 * vocabulary those choices are made of, so the vocabulary lives in exactly one
 * place and the panel, the store and the stylesheet cannot disagree about
 * what "thin" or "book" means.
 */

/* --------------------------------------------------------------------------
 * Fonts
 * -------------------------------------------------------------------------- */

/** Which of the offered font stacks the reader has chosen. */
export type FontId = 'system' | 'serif' | 'sans' | 'dyslexic' | 'mono';

/** One of the offered font stacks. */
export interface FontStack {
  /** The stable id, used in tests and as a key. */
  id: FontId;
  /** What the reader sees. */
  label: string;
  /** The CSS `font-family` list. */
  stack: string;
  /** A note under the option, for the stacks that need one. */
  note?: string;
}

/**
 * The font stacks on offer (features 890, 891).
 *
 * The stacks are the CSS `font-family` lists themselves rather than a font
 * name plus a fallback policy, because the reader's choice is a *stack*: a
 * font that is not installed has to fall back to something sensible rather
 * than to nothing.
 */
export const FONT_STACKS: readonly FontStack[] = [
  {
    id: 'system',
    label: 'System',
    stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    note: 'Whatever the operating system already uses.',
  },
  {
    id: 'serif',
    label: 'Serif',
    stack: "'Source Serif 4', ui-serif, Georgia, 'Times New Roman', serif",
    note: 'The default reading face.',
  },
  {
    id: 'sans',
    label: 'Sans',
    stack: "'Inter', ui-sans-serif, system-ui, sans-serif",
    note: 'The default interface face.',
  },
  {
    id: 'dyslexic',
    label: 'OpenDyslexic',
    stack: "'OpenDyslexic', 'Comic Sans MS', ui-sans-serif, sans-serif",
    note: 'Only if OpenDyslexic is installed on this machine.',
  },
  {
    id: 'mono',
    label: 'Monospace',
    stack: "ui-monospace, 'SF Mono', 'Cascadia Mono', Menlo, monospace",
    note: 'Fixed width, for code and formulae.',
  },
];

/** The stack for a font id, or `null` when the id is not one of ours. */
export function fontStack(id: FontId): FontStack | null {
  return FONT_STACKS.find((font) => font.id === id) ?? null;
}

/** The font file types the importer accepts (feature 892). */
export const SUPPORTED_FONT_EXTENSIONS = ['.ttf', '.otf'] as const;

/**
 * Whether a file is a font the importer can use.
 *
 * The check is on the **extension**, not on the file's bytes: reading a
 * font's tables means parsing a TrueType header, and a file that claims to
 * be a font and is not will fail at the font engine instead, with a worse
 * message. `.ttf` and `.otf` only — a `.woff` is a web font, and the desktop
 * app has no reason to accept one.
 */
export function isSupportedFontFile(fileName: string): boolean {
  const trimmed = fileName.trim().toLowerCase();
  return SUPPORTED_FONT_EXTENSIONS.some((extension) => trimmed.endsWith(extension));
}

/**
 * The font family name to use for an imported font.
 *
 * A family name goes straight into a `@font-face` rule, so a quote or a
 * brace in it would close the rule early and turn the rest of the name into
 * CSS. Everything that is not a letter, a digit, a space or a hyphen is
 * dropped — the name is a label, not markup.
 */
export function sanitizeFontFamilyName(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9 -]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : 'Imported Font';
}

/**
 * The `@font-face` rule for an imported font.
 *
 * The family name is sanitised and the URL is escaped, so neither can end
 * the rule early. The result is a stylesheet the browser will parse as it
 * stands.
 */
export function fontFaceFromFile(name: string, url: string): string {
  const family = sanitizeFontFamilyName(name);
  const source = escapeCssUrl(url);
  return [
    '@font-face {',
    `  font-family: '${family}';`,
    `  src: url('${source}') format('truetype');`,
    '  font-display: swap;',
    '}',
  ].join('\n');
}

/** Escapes a URL for use inside a CSS string. */
function escapeCssUrl(url: string): string {
  return url.replace(/['"\\\n\r]/g, '').trim();
}

/** The `font-family` stack for an imported font. */
export function importedFontStack(family: string): string {
  return `'${sanitizeFontFamilyName(family)}', ui-sans-serif, system-ui, sans-serif`;
}

/* --------------------------------------------------------------------------
 * Night mode
 * -------------------------------------------------------------------------- */

/** The default night-mode window: dark from eight in the evening until seven. */
export const SUNSET_SCHEDULE: { readonly start: number; readonly end: number } = {
  start: 20,
  end: 7,
};

/**
 * Whether a given hour falls inside the night window.
 *
 * The window wraps midnight, so it is two ranges rather than one: twenty
 * hundred through twenty-three, and zero through seven.
 */
export function isNightHour(
  hour: number,
  schedule: { start: number; end: number } = SUNSET_SCHEDULE,
): boolean {
  if (!Number.isFinite(hour)) return false;
  const current = ((Math.floor(hour) % 24) + 24) % 24;
  const start = ((Math.floor(schedule.start) % 24) + 24) % 24;
  const end = ((Math.floor(schedule.end) % 24) + 24) % 24;

  if (start === end) return true;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

/**
 * Whether the app should be in night mode at a given hour.
 *
 * Three answers, in order:
 *
 * 1. The reader's theme is already dark — the schedule has nothing to say.
 * 2. The schedule is off — the reader's theme stands.
 * 3. Otherwise, the hour decides.
 */
export function nightModeFor(
  hour: number,
  enabled: boolean,
  darkTheme: boolean,
  schedule: { start: number; end: number } = SUNSET_SCHEDULE,
): boolean {
  if (darkTheme) return true;
  if (!enabled) return false;
  return isNightHour(hour, schedule);
}

/* --------------------------------------------------------------------------
 * Icons
 * -------------------------------------------------------------------------- */

/** How the app's icons are drawn (feature 921). */
export type IconTheme = 'outline' | 'filled' | 'duotone';

/** One of the icon themes. */
export interface IconThemeDefinition {
  /** The stable id. */
  id: IconTheme;
  /** What the reader sees. */
  label: string;
  /** The class the app puts on the icon root. */
  className: string;
  /** The classes the icons themselves carry. */
  iconClass: string;
  /** A note under the option. */
  note: string;
}

/** The icon themes on offer. */
export const ICONS_THEMES: readonly IconThemeDefinition[] = [
  {
    id: 'outline',
    label: 'Outline',
    className: 'icon-theme-outline',
    iconClass: 'icon-outline',
    note: 'A line for every shape. The default.',
  },
  {
    id: 'filled',
    label: 'Filled',
    className: 'icon-theme-filled',
    iconClass: 'icon-filled',
    note: 'Solid shapes. Heavier, and easier to pick out at a glance.',
  },
  {
    id: 'duotone',
    label: 'Duotone',
    className: 'icon-theme-duotone',
    iconClass: 'icon-duotone',
    note: 'A solid shape with a lighter body behind the line.',
  },
];

/** The class the app applies for an icon theme. */
export function iconThemeClass(theme: IconTheme): string {
  const definition = ICONS_THEMES.find((candidate) => candidate.id === theme);
  return definition ? definition.className : 'icon-theme-outline';
}

/* --------------------------------------------------------------------------
 * Layout, motion and page preferences
 * -------------------------------------------------------------------------- */

/** Which side the sidebar is on (feature 895). */
export type SidebarPosition = 'left' | 'right';

/** Whether the sidebar collapses on its own (feature 896). */
export type SidebarAutoCollapse = 'never' | 'narrow' | 'always';

/** Where the toolbar sits (feature 897). */
export type ToolbarPosition = 'top' | 'bottom';

/** How the scrollbar is drawn (feature 894). */
export type ScrollbarStyle = 'default' | 'thin' | 'hidden';

/** The pointer shape over the reading surface (feature 893). */
export type CursorStyle = 'default' | 'pointer' | 'crosshair' | 'text' | 'grab';

/** How hard the page casts a shadow (feature 911). */
export type PageShadow = 'none' | 'soft' | 'medium' | 'strong';

/** How fast the app's animations run (feature 912). */
export type AnimationSpeed = 'fast' | 'normal' | 'slow';

/** The paper grain on the app background (feature 884). */
export type TextureStyle = 'none' | 'paper' | 'linen';

/** How the reading progress is drawn (feature 900). */
export type ProgressBarStyle = 'none' | 'bar' | 'label' | 'percentage';

/** The shape of a tab (feature 932). */
export type TabStyle = 'chrome' | 'document';

/** The shape of a cover in the library (feature 919). */
export type CoverKind = 'book' | 'a4' | 'square';

/** How finely a cover is rendered (feature 920). */
export type CoverQuality = 'low' | 'medium' | 'high';

/** The CSS `aspect-ratio` for a cover shape. */
export function coverAspectRatio(kind: CoverKind): string {
  switch (kind) {
    case 'book':
      return '2 / 3';
    case 'a4':
      return '210 / 297';
    case 'square':
      return '1 / 1';
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** The render DPI for a cover quality. */
export function coverRenderDpi(quality: CoverQuality): number {
  switch (quality) {
    case 'low':
      return 72;
    case 'medium':
      return 120;
    case 'high':
      return 200;
    default: {
      const _exhaustive: never = quality;
      return _exhaustive;
    }
  }
}

/** The CSS class for a page shadow strength. */
export function pageShadowClass(shadow: PageShadow): string {
  switch (shadow) {
    case 'none':
      return 'pdf-page-shadow-none';
    case 'soft':
      return 'pdf-page-shadow-soft';
    case 'medium':
      return 'pdf-page-shadow-medium';
    case 'strong':
      return 'pdf-page-shadow-strong';
    default: {
      const _exhaustive: never = shadow;
      return _exhaustive;
    }
  }
}
