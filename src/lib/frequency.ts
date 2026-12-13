/**
 * Word frequency lists (feature 434, 436).
 *
 * ## Why there is no bundled top-5k / top-10k list
 *
 * A curated subtitle-ranked list (SUBTLEX-US and friends) is a dataset, not a
 * rule, and it is not in this repository. Rather than inline a "frequency
 * list" lifted from memory - a fabricated dataset wearing a curated one's
 * name - this module ships the *loader and the reader*, both tested against
 * fixtures, and {@link bundledFrequencyTable} answers honestly: no list is
 * bundled. A reader who wants rare-word highlighting needs to install a list;
 * until then the UI says so instead of dimming words from an invented score.
 *
 * The dictionary packs' own `frequency_rank` column is the in-repo source of
 * per-entry ranks (feature 378 shows it in the card); this module is the
 * text-side counterpart for the reading surface.
 *
 * Pure domain logic: no React and no Tauri imports.
 */

/** A ranked vocabulary: lowercase word → 1-based rank (1 = most frequent). */
export type FrequencyTable = ReadonlyMap<string, number>;

/**
 * Parse a ranked frequency list (feature 434).
 *
 * Two line shapes are accepted, because the two list formats in circulation
 * are both honest to read:
 *
 * - `word` alone - the rank is the line number, so a header comment or a
 *   blank line would shift every rank after it. Comments (`#`) and blank
 *   lines are therefore skipped *without* consuming a rank.
 * - `word<TAB or spaces>rank` - the explicit rank wins and the implicit line
 *   counter is not advanced by the line (the two styles must not interleave;
 *   a file mixing them throws, because silently guessing wrong would rank
 *   every following word against a counter the other format bumped).
 *
 * Words are lowercased; the first occurrence wins when a word repeats.
 */
export function parseFrequencyList(text: string): Map<string, number> {
  const table = new Map<string, number>();
  let lineRank = 0;
  let explicitStyle: boolean | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^(\S+)[ \t]+(\d+)$/.exec(line);
    if (match !== null) {
      if (explicitStyle === false) {
        throw new Error('frequency list mixes bare words and explicit ranks');
      }
      explicitStyle = true;
      const word = match[1].toLowerCase();
      const rank = Number(match[2]);
      if (Number.isInteger(rank) && rank >= 1 && !table.has(word)) {
        table.set(word, rank);
      }
      continue;
    }
    if (explicitStyle === true) {
      throw new Error('frequency list mixes bare words and explicit ranks');
    }
    explicitStyle = false;
    lineRank += 1;
    const word = line.toLowerCase();
    if (!table.has(word)) table.set(word, lineRank);
  }
  return table;
}

/** The list bundled with the app. None - see the module note (feature 434). */
export function bundledFrequencyTable(): FrequencyTable | null {
  return null;
}

/**
 * The 1..`limit` slice of a table, lowest ranks first (feature 434).
 *
 * The slice is a new Map in rank order, so a caller can hand the top-5k of a
 * top-50k list to a component without the rest of it being scanned again.
 */
export function frequencySubset(table: FrequencyTable, limit: number): Map<string, number> {
  const entries = [...table.entries()].sort((a, b) => a[1] - b[1]);
  const subset = new Map<string, number>();
  for (const [word, rank] of entries) {
    if (rank > limit) break;
    subset.set(word, rank);
  }
  return subset;
}

/**
 * The rank of `word`, or null when the table does not carry it (feature 436).
 *
 * null is deliberately distinct from a real rank: "this list has no data for
 * this word" is not the same statement as "this word is rare", and the UI
 * renders nothing rather than scaring the reader.
 */
export function frequencyRank(table: FrequencyTable | null, word: string): number | null {
  if (table === null) return null;
  return table.get(word.trim().toLowerCase()) ?? null;
}

/**
 * Whether `word` is at or beyond `threshold` (feature 436).
 *
 * Returns `null` when either the table is absent or the word is missing from
 * it: unknown is not rare.
 */
export function isRareWord(
  table: FrequencyTable | null,
  word: string,
  threshold: number,
): boolean | null {
  const rank = frequencyRank(table, word);
  if (rank === null) return null;
  return rank > threshold;
}
