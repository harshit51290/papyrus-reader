/**
 * Reader-facing choices that are policy, prompt construction or formatting,
 * not generation: the page-shadow toggle, executive-summary and explain-mode
 * prompt templates, mind-map jump targets, narrator tone presets, battery
 * auto-pause, title-bar text and a license attribution list (features 47,
 * 672, 681, 682, 696, 754, 875, 929 and 1021).
 *
 * The templates in this file build the *prompt* a local model would receive.
 * They do not generate an answer: the model-backed half of those features is
 * still blocked in `OPEN-DECISIONS.md`. Nothing here silently pretends a
 * summary or an explanation was produced.
 */

// ---- 47. Page shadow toggle ------------------------------------------------

/** The reader's shadow preference, separate from its strength (911). */
export interface PageShadowSetting {
  readonly enabled: boolean;
}

export const DEFAULT_PAGE_SHADOW: PageShadowSetting = { enabled: true };

/** A persisted value is trusted only when it is a real boolean. */
export function parsePageShadow(value: unknown): PageShadowSetting {
  return typeof value === 'boolean' ? { enabled: value } : DEFAULT_PAGE_SHADOW;
}

/** The class a page surface applies, kept as a value for tests. */
export function pageShadowClass(setting: PageShadowSetting): string {
  return setting.enabled ? 'page-shadow' : 'page-shadow-none';
}

// ---- 672/681/682. Prompt construction for reading modes --------------------

/** The modes whose prompts this module can build. */
export type ExplainMode = 'executive' | 'eli5' | 'expert';

export const EXPLAIN_MODES: readonly ExplainMode[] = ['executive', 'eli5', 'expert'];

/** The instruction prefix for each mode; the passage is appended by caller. */
export const EXPLAIN_PROMPTS: Readonly<Record<ExplainMode, string>> = {
  executive:
    'Summarise the following passage for a busy executive. Lead with the decision or conclusion, then give at most three supporting points. Do not add facts that are not in the passage.',
  eli5: 'Explain the following passage to a curious ten-year-old. Use everyday words, short sentences and one concrete analogy. Do not invent facts.',
  expert:
    'Explain the following passage for a specialist in the field. Keep the technical vocabulary, state the assumptions, and note what the passage leaves unresolved.',
};

/** Build the full prompt, refusing a passage that has no words. */
export function explainPrompt(mode: ExplainMode, passage: string): string | null {
  const text = passage.trim();
  if (text === '') return null;
  return `${EXPLAIN_PROMPTS[mode]}\n\nPassage:\n${text}`;
}

export function explainModeLabel(mode: ExplainMode): string {
  switch (mode) {
    case 'executive':
      return 'Executive summary';
    case 'eli5':
      return "Explain like I'm 5";
    case 'expert':
      return 'Explain to an expert';
  }
}

// ---- 696. Mind map jump targets -------------------------------------------

/** A rendered mind-map node and the page its source heading came from. */
export interface MindMapTarget {
  readonly id: string;
  readonly label: string;
  readonly page: number;
}

/** Only nodes with a real page can be clicked through to the document. */
export function clickableNodes(nodes: readonly MindMapTarget[]): MindMapTarget[] {
  return nodes.filter(
    (node) => node.id.trim() !== '' && Number.isInteger(node.page) && node.page > 0,
  );
}

export function jumpLabel(node: MindMapTarget): string {
  return `Go to ${node.label} on page ${node.page}`;
}

// ---- 754. Narrator tone presets -------------------------------------------

/** The tone presets the narration dock offers. */
export type NarratorTone = 'neutral' | 'news' | 'story';

export const NARRATOR_TONES: readonly NarratorTone[] = ['neutral', 'news', 'story'];

/** A preset changes pacing, never the engine's voice identity. */
export interface TonePreset {
  readonly speed: number;
  readonly sentencePauseMultiplier: number;
  readonly label: string;
}

export const TONE_PRESETS: Readonly<Record<NarratorTone, TonePreset>> = {
  neutral: { speed: 1, sentencePauseMultiplier: 1, label: 'Neutral' },
  news: { speed: 1.1, sentencePauseMultiplier: 0.8, label: 'Newsreader' },
  story: { speed: 0.9, sentencePauseMultiplier: 1.4, label: 'Storyteller' },
};

export function tonePreset(tone: NarratorTone): TonePreset {
  return TONE_PRESETS[tone];
}

// ---- 875. Battery-low auto-pause ------------------------------------------

/** A battery percentage, or null when the platform cannot report one. */
export function shouldPauseForBattery(
  percent: number | null,
  charging: boolean,
  threshold = 15,
): boolean {
  if (percent === null || charging || !Number.isFinite(percent)) return false;
  return percent <= Math.max(0, Math.min(100, threshold));
}

// ---- 929. Title bar information -------------------------------------------

/** What the title bar is allowed to show. */
export interface TitleBarInfo {
  readonly title: string;
  readonly page: number;
  readonly pageCount: number;
}

/** One line, with a page number only when the document has pages. */
export function titleBarText(info: TitleBarInfo): string {
  const title = info.title.trim() || 'Untitled';
  if (!Number.isInteger(info.pageCount) || info.pageCount < 1) return title;
  const page = Number.isInteger(info.page) && info.page > 0 ? info.page : 1;
  return `${title} — ${page} / ${info.pageCount}`;
}

// ---- 1021. License attribution --------------------------------------------

/** One dependency the reader must credit. */
export interface LicenseEntry {
  readonly name: string;
  readonly license: string;
  readonly url: string;
}

/** Licences of the components this repository actually uses. */
export const LICENSE_ENTRIES: readonly LicenseEntry[] = [
  {
    name: 'eSpeak NG',
    license: 'GPL-3.0',
    url: 'https://github.com/espeak-ng/espeak-ng',
  },
  {
    name: 'Paradee 8M v1.2',
    license: 'Apache-2.0',
    url: 'https://huggingface.co/sahilmahendrakar/Paradee-8M-v1.2',
  },
  {
    name: 'Kokoro 82M',
    license: 'Apache-2.0',
    url: 'https://huggingface.co/hexgrad/Kokoro-82M',
  },
];

/** One readable line per dependency, sorted by name for a stable panel. */
export function licenseAttribution(): string[] {
  return [...LICENSE_ENTRIES]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => `${entry.name} — ${entry.license} (${entry.url})`);
}
