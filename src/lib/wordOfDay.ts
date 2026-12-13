/**
 * Word of the day (feature 440).
 *
 * Deterministic by date: the pick is the date's day-of-year modulo the list
 * length, computed against UTC so the word is the same everywhere at the
 * same instant and the tests are stable across machines and timezones. The
 * same calendar date always yields the same word; consecutive dates advance
 * by one entry, wrapping at the end.
 *
 * ## The list is the content
 *
 * A word-of-the-day feature whose word list is invented on the fly would be
 * a slogan generator, not a learning feature. The list below is a small,
 * hand-picked set of genuinely useful English words with a real gloss each -
 * deliberately modest in size, and every entry is an ordinary dictionary
 * word. Growing it is data work: add an entry, keep it honest, bump nothing.
 *
 * Pure module: no React, no Tauri.
 */

export interface WordOfTheDay {
  word: string;
  pos: string;
  gloss: string;
}

export const WORD_OF_THE_DAY_LIST: readonly WordOfTheDay[] = [
  { word: 'serendipity', pos: 'noun', gloss: 'the occurrence of happy accidents by chance' },
  { word: 'ephemeral', pos: 'adjective', gloss: 'lasting for a very short time' },
  { word: 'ubiquitous', pos: 'adjective', gloss: 'present or found everywhere' },
  { word: 'meticulous', pos: 'adjective', gloss: 'showing great attention to detail' },
  { word: 'pragmatic', pos: 'adjective', gloss: 'dealing with problems in a practical way' },
  { word: 'eloquent', pos: 'adjective', gloss: 'fluent and persuasive in expression' },
  { word: 'resilient', pos: 'adjective', gloss: 'able to recover quickly from difficulty' },
  { word: 'ambiguity', pos: 'noun', gloss: 'uncertainty of meaning or intention' },
  { word: 'leverage', pos: 'verb', gloss: 'use something to maximum advantage' },
  { word: 'consensus', pos: 'noun', gloss: 'a general agreement among a group' },
  { word: 'empirical', pos: 'adjective', gloss: 'based on observation or experiment' },
  { word: 'nuance', pos: 'noun', gloss: 'a subtle difference in meaning or expression' },
  { word: 'mitigate', pos: 'verb', gloss: 'make less severe, serious or painful' },
  {
    word: 'notional',
    pos: 'adjective',
    gloss: 'existing as an idea or suggestion, not in reality',
  },
  { word: 'salient', pos: 'adjective', gloss: 'most noticeable or important' },
  { word: 'caveat', pos: 'noun', gloss: 'a warning or proviso of specific limitations' },
  { word: 'holistic', pos: 'adjective', gloss: 'considering the whole, not just the parts' },
  {
    word: 'inherent',
    pos: 'adjective',
    gloss: 'existing as an essential, permanent part of something',
  },
  { word: 'lucid', pos: 'adjective', gloss: 'expressed clearly; easy to understand' },
  { word: 'obsolete', pos: 'adjective', gloss: 'no longer produced or used; out of date' },
  { word: 'plausible', pos: 'adjective', gloss: 'seeming reasonable or probable' },
  { word: 'rigorous', pos: 'adjective', gloss: 'extremely thorough and careful' },
  { word: 'sporadic', pos: 'adjective', gloss: 'occurring at irregular intervals' },
  { word: 'tenacious', pos: 'adjective', gloss: 'holding firmly to something; persistent' },
  { word: 'volatile', pos: 'adjective', gloss: 'likely to change rapidly and unpredictably' },
  { word: 'apt', pos: 'adjective', gloss: 'suitable or appropriate in the circumstances' },
  { word: 'candid', pos: 'adjective', gloss: 'truthful and straightforward; frank' },
  { word: 'diligent', pos: 'adjective', gloss: 'showing care and effort in one’s work' },
  { word: 'frugal', pos: 'adjective', gloss: 'sparing or economical with money or food' },
  { word: 'astute', pos: 'adjective', gloss: 'having or showing sharp judgment' },
  { word: 'concise', pos: 'adjective', gloss: 'giving a lot of information clearly and briefly' },
  { word: 'deliberate', pos: 'adjective', gloss: 'done consciously and intentionally' },
  { word: 'fastidious', pos: 'adjective', gloss: 'very attentive to accuracy and detail' },
  { word: 'mundane', pos: 'adjective', gloss: 'lacking interest or excitement; ordinary' },
  { word: 'steadfast', pos: 'adjective', gloss: 'resolutely firm and unwavering' },
  {
    word: 'tactful',
    pos: 'adjective',
    gloss: 'having or showing sensitivity in dealing with others',
  },
] as const;

/** Milliseconds per day, for the UTC day index. */
const MS_PER_DAY = 86_400_000;

/** The UTC day number of a local-timezone Date (feature 440). */
export function utcDayNumber(date: Date): number {
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / MS_PER_DAY,
  );
}

/**
 * The deterministic pick for `date` (feature 440).
 *
 * The same date always returns the same entry, including across timezones
 * and DST boundaries, because the index is computed from the UTC calendar
 * day and not from a millisecond timestamp.
 */
export function wordOfTheDay(
  date: Date,
  list: readonly WordOfTheDay[] = WORD_OF_THE_DAY_LIST,
): WordOfTheDay {
  if (list.length === 0) {
    throw new Error('the word-of-the-day list is empty');
  }
  const index = ((utcDayNumber(date) % list.length) + list.length) % list.length;
  return list[index];
}
