/**
 * Dictionary lookup and spaced-repetition vocabulary (features 361–382, 391–399, 401–412, 413–432, 442–445).
 *
 * The TypeScript mirror of the Rust structs in `database/models.rs`. The wire
 * shapes cross the IPC boundary in snake_case, so these types keep snake_case
 * field names rather than being renamed on arrival — a half-renamed type is
 * one refactor away from a panel that renders empty strings everywhere.
 *
 * Split out from the API layer for the same reason the annotation vocabulary
 * is: the popover, the saved-words panel, the deck screen and the tests must
 * all agree on one set of transformations, and a normaliser written twice is
 * a normaliser that disagrees once.
 *
 * Pure domain logic: no React and no Tauri imports.
 */

// ---------------------------------------------------------------------------
// Types — the wire contract, mirrored field for field
// ---------------------------------------------------------------------------

/** One installed offline dictionary (a WordNet pack, a glossary, …). */
export interface DictionaryPack {
  id: string;
  language: string;
  name: string;
  /** `wordnet`, `wiktionary`, `glossary` or `translation`. */
  kind: string;
  version: string;
  entry_count: number;
  installed_at: string;
}

/**
 * A headword at one part of speech, carrying its pronunciation.
 *
 * Senses are deliberately NOT here: a reader asking for "present" gets two
 * entries back (the noun, the participle), each with its own numbered senses
 * underneath. See `Definition` for how the popover consumes that.
 */
export interface DictionaryEntry {
  id: string;
  pack_id: string;
  /** As the pack spells it, which is what the reader clicked. */
  headword: string;
  /** The normalised lookup key: lowercased and de-inflected. */
  lemma: string;
  /** Empty when the pack merges every part of speech into one entry. */
  pos: string;
  ipa: string;
  phonetic: string;
  /**
   * Pack-relative pronunciation audio. Empty means the pack ships none, which
   * is the signal that the speech fallback has to speak the word instead.
   */
  audio_key: string;
  syllables: number;
  /** One-based index of the stressed syllable. 0 when unknown. */
  stress_index: number;
  /**
   * Rank in a frequency list. 0 means the pack carries no frequency data —
   * a different statement from "the word is rare". See `frequencyBucket`.
   */
  frequency_rank: number;
  /** Separates two entries sharing a lemma *and* a part of speech. */
  homograph: number;
}

/**
 * One numbered sense with its lexical relations.
 *
 * The relation lists are newline-separated on the Rust side because they are
 * read whole and written whole; `parseRelationList` is the one place that
 * turns them into a list.
 */
export interface DictionarySense {
  id: string;
  entry_id: string;
  sense_index: number;
  pos: string;
  gloss: string;
  examples: string;
  synonyms: string;
  antonyms: string;
  hypernyms: string;
  hyponyms: string;
  /** Domain, register and regional flags, one per line. */
  labels: string;
  etymology: string;
}

/**
 * A definition, shaped for the popover: exactly one part of speech in the
 * heading and a fixed sense order, decided on the Rust side so the grouping
 * does not exist twice.
 */
export interface Definition {
  entry: DictionaryEntry;
  senses: DictionarySense[];
}

/**
 * What one lookup produced, including what it failed to find.
 *
 * Populated `suggestions` means "no definition for `seperate`, but here is
 * what you might have meant"; an empty vector with `found: true` means the
 * lookup succeeded and the word genuinely has no entry.
 */
export interface LookupResult {
  query: string;
  /** The lemma actually searched for, which differs from `query` after lemmatisation. */
  lemma: string;
  definitions: Definition[];
  suggestions: string[];
  found: boolean;
}

/** A word the reader kept, with where they met it. */
export interface SavedWord {
  id: string;
  headword: string;
  lemma: string;
  language: string;
  context: string;
  /**
   * Empty when the word was saved outside a document. Deliberately not a
   * foreign key: losing a document must not silently delete vocabulary the
   * learner spent effort collecting.
   */
  document_id: string;
  page_number: number;
  note: string;
  starred: boolean;
  created_at: string;
  last_reviewed_at: string | null;
}

/**
 * Arguments for saving a word.
 *
 * Object-shaped because this crosses the IPC boundary: a five-positional call
 * whose last two arguments are both strings is one mistake away from saving a
 * word with the page number in the note field.
 */
export interface SaveWordParams {
  headword: string;
  lemma: string;
  language?: string;
  context?: string;
  document_id?: string;
  page_number?: number;
  note?: string;
  starred?: boolean;
}

/** How the saved list is filtered (feature 399). */
export type SavedWordFilter = 'all' | 'starred' | 'document' | 'unreviewed';

export const SAVED_WORD_FILTERS: readonly SavedWordFilter[] = [
  'all',
  'starred',
  'document',
  'unreviewed',
] as const;

/**
 * Whether a value from outside TypeScript is a legal filter.
 *
 * The filter crosses the IPC boundary, so an unknown string is rejected here
 * rather than defaulted to `'all'`: a filter the reader did not choose would
 * silently show them the wrong list of words.
 */
export function isSavedWordFilter(value: unknown): value is SavedWordFilter {
  return typeof value === 'string' && (SAVED_WORD_FILTERS as readonly string[]).includes(value);
}

/** A row from the lookup history (feature 438). */
export interface DictionaryHistoryEntry {
  id: string;
  headword: string;
  found: boolean;
  looked_up_at: string;
}

/** A named pile of cards. */
export interface Deck {
  id: string;
  name: string;
  /** `manual`, `saved_words` or `import`. */
  source: string;
  created_at: string;
}

/** What a card asks (serde `rename_all = snake_case` in Rust). */
export type CardKind = 'basic' | 'cloze' | 'image_occlusion';

export const CARD_KINDS: readonly CardKind[] = ['basic', 'cloze', 'image_occlusion'] as const;

/**
 * Whether a value from outside TypeScript is a legal card kind.
 *
 * The kind crosses the IPC boundary and is what the renderer branches on to
 * pick a card face; an unrecognised string is rejected rather than coerced to
 * `'basic'`, because a cloze card drawn as a basic card shows the answer on
 * the front.
 */
export function isCardKind(value: unknown): value is CardKind {
  return typeof value === 'string' && (CARD_KINDS as readonly string[]).includes(value);
}

/**
 * A flashcard plus its live SM-2 state.
 *
 * The scheduler state lives on the card row rather than in the review log
 * because every review has to read it to compute the next interval.
 */
export interface Card {
  id: string;
  deck_id: string;
  saved_word_id: string;
  front: string;
  back: string;
  kind: CardKind;
  audio_key: string;
  image_ref: string;
  tags: string;
  /** SM-2 ease factor, floored at 1.3 by the scheduler. */
  ease: number;
  interval_days: number;
  repetitions: number;
  /** Times the reader forgot a card after having learned it. */
  lapses: number;
  /** An ISO-8601 instant, so the due list is one indexed range scan. */
  due_at: string;
  last_reviewed_at: string | null;
  suspended: boolean;
  created_at: string;
}

/** One grading event, kept so a learner can see a card's history. */
export interface CardReview {
  id: string;
  card_id: string;
  /** 0 (again) through 5 (easy), the SM-2 quality scale. */
  grade: number;
  reviewed_at: string;
  ease_after: number;
  interval_after: number;
}

/** A card plus its history, which is what the review screen renders. */
export interface CardWithHistory {
  card: Card;
  history: CardReview[];
}

/** Arguments for creating a card. */
export interface CreateCardParams {
  deck_id: string;
  front: string;
  back?: string;
  kind?: CardKind;
  saved_word_id?: string;
  audio_key?: string;
  image_ref?: string;
  tags?: string;
}

/** Arguments for grading a card. 0 (again) through 5 (easy). */
export interface ReviewCardParams {
  card_id: string;
  grade: number;
}

/** Progress counts for the study dashboard (features 762, 809, 810). */
export interface DeckStats {
  deck_id: string;
  total: number;
  due_now: number;
  new_cards: number;
  learning: number;
  mature: number;
  suspended: number;
  /** Cards the reader has seen at least once. */
  seen: number;
}

// ---------------------------------------------------------------------------
// Normalisation and display
// ---------------------------------------------------------------------------

/**
 * Characters stripped from the ends of a headword.
 *
 * A selection drags in whatever surrounds the word: quotes, brackets and
 * sentence punctuation, in both ASCII and the CJK punctuation a Chinese or
 * Japanese reader selects with. Apostrophes are here so `"dog's"` unwraps,
 * which costs one honest trade-off: an archaic leading `'` (`'tis`) is
 * stripped too. The inner apostrophe of `don't` and `o'clock` is never
 * touched — stripping only ever runs at the two ends.
 */
const WRAPPING_CHARS = new Set([
  '"',
  "'",
  '`',
  '\u2018', // ‘
  '\u2019', // ’
  '\u201c', // “
  '\u201d', // ”
  '«',
  '»',
  '‹',
  '›',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  '\u2026', // …
  '\u300c', // 「
  '\u300d', // 」
  '\u300e', // 『
  '\u300f', // 』
  '\u300a', // 《
  '\u300b', // 》
  '\u3008', // 〈
  '\u3009', // 〉
  '\u3001', // 、
  '\u3002', // 。
  '\uff0c', // ，
  '\uff01', // ！
  '\uff1f', // ？
]);

/**
 * Trim a headword down to the word itself, for the "did you mean" path and
 * before saving a word.
 *
 * Case is preserved — this is display cleanup, not the lowercased lookup key
 * the Rust side calls `lemma`. CJK characters are untouched: none of them are
 * in the stripping set, so `词汇` and `「词汇」` behave exactly as `word`
 * and `"word"` do.
 */
export function normaliseHeadword(raw: string): string {
  let word = raw.trim();
  let prev: string;
  do {
    prev = word;
    if (word.length > 0 && WRAPPING_CHARS.has(word[0])) word = word.slice(1);
    if (word.length > 0 && WRAPPING_CHARS.has(word[word.length - 1])) word = word.slice(0, -1);
  } while (word !== prev);
  // English possessive: `dog's` → `dog`. Applied after unwrapping so the
  // quotes of `"dog's"` are gone and the `s` is reachable; the apostrophe-only
  // possessive (`dogs'`) was already removed by the loop above.
  word = word.replace(/['\u2019]s$/, '');
  return word.trim();
}

/** One part of speech's worth of numbered senses, ready for the popover. */
export interface SenseNumberGroup {
  pos: string;
  senses: Array<{ index: number; gloss: string }>;
}

/**
 * Flatten every definition's senses into ONE continuous numbering per part of
 * speech.
 *
 * This is the crux of the homograph display: a reader asking for "present"
 * gets a noun and a participle, and the popover must show senses 1, 2, 3
 * under "noun" and 1, 2 under "participle" — not a single run of five, and
 * not two runs that each restart because the counts live per definition.
 * Numbering is continuous per part of speech even across entries (two noun
 * entries give senses 1–3 then 4), while the returned groups are adjacent
 * runs, so the display order stays the order the lookup returned.
 *
 * A sense carries its own `pos` because a merged pack (empty `entry.pos`)
 * still knows each sense's part of speech; the entry's `pos` is the fallback.
 */
export function senseNumbers(definitions: Definition[]): SenseNumberGroup[] {
  const groups: SenseNumberGroup[] = [];
  const counters = new Map<string, number>();
  let current: SenseNumberGroup | null = null;
  for (const definition of definitions) {
    for (const sense of definition.senses) {
      const pos = sense.pos.trim() !== '' ? sense.pos.trim() : definition.entry.pos.trim();
      const index = (counters.get(pos) ?? 0) + 1;
      counters.set(pos, index);
      if (current === null || current.pos !== pos) {
        current = { pos, senses: [] };
        groups.push(current);
      }
      current.senses.push({ index, gloss: sense.gloss });
    }
  }
  return groups;
}

export type FrequencyBucket = 'unknown' | 'common' | 'uncommon' | 'rare';

/**
 * The frequency bands, as ranks.
 *
 * The top-1,000 and top-10,000 cut lines are the standard vocabulary bands
 * of SUBTLEX-US (Brysbaert & New, Behavior Research Methods 2009), the
 * subtitle corpus most offline English frequency lists are ranked against:
 * the first thousand is the everyday reading vocabulary, the first ten
 * thousand reaches a high-school graduate's passive vocabulary, and beyond
 * that a reader is genuinely meeting a rare word.
 */
export const FREQUENCY_COMMON_MAX_RANK = 1_000;
export const FREQUENCY_UNCOMMON_MAX_RANK = 10_000;

/**
 * Which frequency band a headword falls in (feature 378).
 *
 * Rank 0 (and any negative — the column is an i64) means the pack ships no
 * frequency data for this entry. That is a different statement from "rare":
 * the UI shows no frequency hint at all rather than scaring the reader off a
 * perfectly ordinary word.
 */
export function frequencyBucket(rank: number): FrequencyBucket {
  if (rank <= 0) return 'unknown';
  if (rank <= FREQUENCY_COMMON_MAX_RANK) return 'common';
  if (rank <= FREQUENCY_UNCOMMON_MAX_RANK) return 'uncommon';
  return 'rare';
}

// ---------------------------------------------------------------------------
// Relation lists
// ---------------------------------------------------------------------------

/**
 * Split a newline-separated relation list into terms (feature 373).
 *
 * Synonyms, antonyms, hypernyms, hyponyms and labels are stored as one
 * newline-separated column. Lines are trimmed, blanks dropped, and duplicates
 * collapsed case-insensitively while the first-seen spelling and order are
 * kept — a reader's synonym row should read the way the pack wrote it.
 */
export function parseRelationList(raw: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const term = line.trim();
    if (term === '') continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * How many relation terms to show before the "+N more" affordance swallows
 * the rest (feature 373).
 */
export function relationPreview(
  terms: string[],
  limit: number,
): { shown: string[]; hiddenCount: number } {
  const shown = limit > 0 ? terms.slice(0, limit) : [];
  return { shown, hiddenCount: terms.length - shown.length };
}

// ---------------------------------------------------------------------------
// Cloze cards (feature 764)
// ---------------------------------------------------------------------------

/** One piece of a cloze prompt: either plain text or a blank to hide. */
export interface ClozeSegment {
  kind: 'text' | 'blank';
  value: string;
}

/** An Anki cloze opener: `{{c1::`, `{{c2::`, … up to any number of digits. */
const CLOZE_OPEN = /\{\{c(\d+)::/;

/**
 * Where the marker whose body starts at `bodyStart` closes, as the index of
 * its `}}`, or -1 when it is unterminated.
 *
 * Brace DEPTH is counted rather than jumping to the first `}}` because Anki
 * allows nesting: `{{c1::a {{c2::b}} c}}` is ONE blank whose text spans the
 * inner marker. Taking the first `}}` would end the outer blank at the inner
 * close and leave ` c}}` as stray text — two blanks where the reader wrote
 * one.
 */
function findClozeEnd(prompt: string, bodyStart: number): number {
  let depth = 1;
  let i = bodyStart;
  while (i < prompt.length - 1) {
    if (prompt[i] === '{' && prompt[i + 1] === '{') {
      depth++;
      i += 2;
    } else if (prompt[i] === '}' && prompt[i + 1] === '}') {
      depth--;
      if (depth === 0) return i;
      i += 2;
    } else {
      i++;
    }
  }
  return -1;
}

/**
 * Split a cloze prompt into text and blanks (feature 764).
 *
 * Anki syntax is `{{c1::word}}`; the group number runs to at least `c9` and
 * is read as "any digits", so a deck that reached c17 parses too. A prompt
 * with no markers is one text segment. A `{{` that is not a marker, or a
 * marker with no closing `}}`, is kept verbatim as text — a reader's note
 * full of braces must not vanish, and guessing where an unterminated marker
 * ends would corrupt it.
 */
export function renderCloze(prompt: string): ClozeSegment[] {
  const segments: ClozeSegment[] = [];
  let plainStart = 0;
  let scan = 0;
  while (scan < prompt.length) {
    const openAt = prompt.indexOf('{{', scan);
    if (openAt === -1) break;
    const marker = CLOZE_OPEN.exec(prompt.slice(openAt));
    const bodyStart = openAt + (marker === null ? 0 : marker[0].length);
    const endAt = marker === null ? -1 : findClozeEnd(prompt, bodyStart);
    if (endAt === -1) {
      // Not a marker (or unterminated): keep scanning past the braces.
      scan = openAt + 2;
      continue;
    }
    if (openAt > plainStart) {
      segments.push({ kind: 'text', value: prompt.slice(plainStart, openAt) });
    }
    segments.push({ kind: 'blank', value: prompt.slice(bodyStart, endAt) });
    plainStart = endAt + 2;
    scan = plainStart;
  }
  if (plainStart < prompt.length) {
    segments.push({ kind: 'text', value: prompt.slice(plainStart) });
  }
  return segments;
}

/**
 * Blank the chosen words of a sentence into Anki cloze syntax (feature 764).
 *
 * Indices are one-BASED word positions, and each blank's cloze number equals
 * its position — `makeCloze('a b c', [2])` gives `a {{c2::b}} c` — because
 * the number is the card Anki will generate from the blank, and tying it to
 * the position keeps that mapping visible in the text. An index that is not
 * an integer inside the sentence is skipped, leaving its word plain, so the
 * result is always a prompt Anki can import.
 *
 * The sentence is reassembled with single spaces between words: original
 * indentation carries no meaning for a flashcard front.
 */
export function makeCloze(text: string, indices: number[]): string {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const blanked = new Set(
    indices.filter((index) => Number.isInteger(index) && index >= 1 && index <= words.length),
  );
  return words
    .map((word, position) => (blanked.has(position + 1) ? `{{c${position + 1}::${word}}}` : word))
    .join(' ');
}

// ---------------------------------------------------------------------------
// Anki interchange (features 430, 431)
// ---------------------------------------------------------------------------

/**
 * The header line every export starts with, and the one the importer skips
 * back out. Three columns: front, back, tags.
 */
export const ANKI_TSV_HEADER = 'front\tback\ttags';

/** How each Anki-escaped character is written back out. */
const ANKI_ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n' };

/**
 * Escape one Anki field.
 *
 * Anki's plain-text importer unescapes `\n`, `\t` and `\\` inside a field
 * (docs.ankiweb.net, "Importing"): a literal tab or newline is written as
 * those two-character sequences, because a raw tab breaks field separation
 * and a raw newline breaks row separation. Each character maps
 * independently, so there is no ordering hazard between escaping a backslash
 * and escaping a tab.
 *
 * CRLF and lone CR become LF first: Anki's escape vocabulary has no `\r`, so
 * a bare carriage return would survive as a literal and split rows
 * differently depending on which OS wrote the card.
 */
function escapeAnkiField(value: string): string {
  let out = '';
  for (const ch of value.replace(/\r\n?/g, '\n')) {
    out += ANKI_ESCAPES[ch] ?? ch;
  }
  return out;
}

/** Inverse of `escapeAnkiField`: a left-to-right scan, never a global replace. */
function unescapeAnkiField(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = value[i + 1];
    if (next === 'n') {
      out += '\n';
      i++;
    } else if (next === 't') {
      out += '\t';
      i++;
    } else if (next === '\\') {
      out += '\\';
      i++;
    } else {
      // An unknown escape is kept verbatim rather than dropped: a reader's
      // Windows path like C:\new stays recognisable instead of gaining a
      // stray newline.
      out += ch;
    }
  }
  return out;
}

/** What one Anki import produced. */
export interface AnkiImport {
  cards: Array<{ front: string; back: string; tags: string }>;
  skipped: number;
}

/** What one Anki export produced. */
export interface AnkiExport {
  tsv: string;
  skipped: number;
}

/**
 * Export cards as an Anki plain-text file (feature 430).
 *
 * A card whose front or back is empty is skipped and counted: a reader
 * exporting two hundred cards must learn that three did not make it, not be
 * told the export worked.
 */
export function toAnkiTsv(cards: Card[]): AnkiExport {
  const rows: string[] = [ANKI_TSV_HEADER];
  let skipped = 0;
  for (const card of cards) {
    if (card.front.trim() === '' || card.back.trim() === '') {
      skipped++;
      continue;
    }
    rows.push(
      `${escapeAnkiField(card.front)}\t${escapeAnkiField(card.back)}\t${escapeAnkiField(card.tags)}`,
    );
  }
  return { tsv: rows.join('\n'), skipped };
}

/**
 * Import cards from an Anki plain-text file (feature 431).
 *
 * The inverse of `toAnkiTsv`, and equally forgiving: a row that is not two or
 * three tab-separated fields, or whose front or back is empty after
 * unescaping, is skipped and counted rather than throwing — one bad row in a
 * hand-edited file must not cost the reader the other hundred. Blank lines
 * (including the trailing newline of any well-formed file) are ignored
 * without counting.
 */
export function fromAnkiTsv(tsv: string): AnkiImport {
  const cards: AnkiImport['cards'] = [];
  let skipped = 0;
  let firstLine = true;
  for (const line of tsv.split('\n')) {
    if (line.trim() === '') continue;
    if (firstLine && line === ANKI_TSV_HEADER) {
      firstLine = false;
      continue;
    }
    firstLine = false;
    const fields = line.split('\t');
    if (fields.length !== 2 && fields.length !== 3) {
      skipped++;
      continue;
    }
    const front = unescapeAnkiField(fields[0]).trim();
    const back = unescapeAnkiField(fields[1]).trim();
    if (front === '' || back === '') {
      skipped++;
      continue;
    }
    const tags = fields.length === 3 ? unescapeAnkiField(fields[2]).trim() : '';
    cards.push({ front, back, tags });
  }
  return { cards, skipped };
}

// ---------------------------------------------------------------------------
// Wildcard search (features 442, 444)
// ---------------------------------------------------------------------------

/**
 * Glob match, case-insensitive: `*` is any run of characters (including
 * none), `?` exactly one.
 *
 * Hand-rolled backtracking rather than `new RegExp`: the pattern is reader
 * input from the search box, and every metacharacter a reader can paste —
 * `d?ck (`, `a[b`, `2+2=` — is a literal to us but a syntax error or a
 * silent character class to the regex constructor. Escaping the pattern
 * before handing it to RegExp would have to track the engine's grammar
 * forever; this scan has no such coupling.
 */
export function wildcardMatch(pattern: string, target: string): boolean {
  const p = pattern.toLowerCase();
  const t = target.toLowerCase();
  let pi = 0;
  let ti = 0;
  let starPi = -1; // the most recent `*` in the pattern
  let starTi = 0; // how far that `*` has consumed so far
  while (ti < t.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
      pi++;
      ti++;
    } else if (pi < p.length && p[pi] === '*') {
      starPi = pi;
      starTi = ti;
      pi++;
    } else if (starPi !== -1) {
      // No match at this position: rewind to the last `*` and let it eat one
      // more character. This is the whole backtracking step.
      pi = starPi + 1;
      starTi++;
      ti = starTi;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === '*') pi++;
  return pi === p.length;
}

/**
 * Crossword-grid match: the same `*`/`?` vocabulary as `wildcardMatch`, but
 * the target must be exactly the pattern's length (feature 444).
 *
 * The length rule makes every pattern cell one character wide, so in this
 * mode `*` can only ever consume a single character — it behaves like `?`.
 * That is deliberate: a grid solver types the slot they can see (`d?ck` for
 * a four-cell run) and wants ONLY four-letter words, while the free-form
 * search box keeps `*` as the run it always was. The difference is exactly
 * `wildcardMatch('*ing', 'coming')` (true) vs `crosswordMatch('*ing',
 * 'coming')` (false).
 */
export function crosswordMatch(pattern: string, target: string): boolean {
  return target.length === pattern.length && wildcardMatch(pattern, target);
}

// ---------------------------------------------------------------------------
// Grouping for the UI
// ---------------------------------------------------------------------------

/** One document's worth of saved words (feature 168). */
export interface SavedWordGroup {
  documentId: string;
  title: string;
  words: SavedWord[];
}

/**
 * Group saved words by the document they were met in, filed words first.
 *
 * `title` is the document id, not a human title: a `SavedWord` row carries
 * only the id — losing a document must not delete the word, so there is no
 * joined title — and the panel substitutes the real title from the library
 * when it has one. The unfiled group has an empty id and title, which is the
 * panel's cue to render its "outside any document" label.
 *
 * The unfiled group sorts LAST. A plain sort puts it first — the empty
 * string precedes every id — which would bury the words the reader saved
 * from memory under a heading that looks like a bug.
 */
export function groupSavedWordsByDocument(words: SavedWord[]): SavedWordGroup[] {
  const buckets = new Map<string, SavedWord[]>();
  for (const word of words) {
    const bucket = buckets.get(word.document_id);
    if (bucket === undefined) buckets.set(word.document_id, [word]);
    else bucket.push(word);
  }
  const groups: SavedWordGroup[] = [];
  for (const [documentId, bucket] of buckets) {
    groups.push({ documentId, title: documentId, words: bucket });
  }
  groups.sort((a, b) => {
    if (a.documentId === '') return 1;
    if (b.documentId === '') return -1;
    // Document ids are unique per group, so this is already a total order —
    // and byte-wise rather than locale-aware, so the panel does not reshuffle
    // between machines.
    return a.documentId < b.documentId ? -1 : 1;
  });
  return groups;
}

/**
 * The cards a study session would show right now, soonest due first.
 *
 * `due_at` is compared as an instant rather than as text: ISO-8601 strings
 * only sort lexicographically when they share one offset convention, and a
 * card due at `+07:00` would otherwise beat a Z-suffixed due time that is
 * actually later. An unparsable `due_at` yields NaN, which fails the
 * comparison and keeps the card out of the session rather than firing at a
 * random point.
 *
 * Ordered by `due_at` then `id` for a total order: two cards due at the same
 * second still need a stable order, or the session list reshuffles between
 * renders and the reader loses their place. `suspended === false` is an
 * explicit equality for the same reason `isLive` checks `deleted_at ===
 * null`: a truthiness test would let an unexpected value through.
 */
export function dueCardsNow(cards: Card[], now: Date): Card[] {
  const nowMs = now.getTime();
  return cards
    .filter((card) => card.suspended === false && Date.parse(card.due_at) <= nowMs)
    .map((card) => ({ card, dueMs: Date.parse(card.due_at) }))
    .sort((a, b) => {
      if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs;
      return a.card.id < b.card.id ? -1 : 1;
    })
    .map((row) => row.card);
}

/** Which study bucket a card is in (feature 433). */
export type MasteryLabel = 'new' | 'learning' | 'mature';

/**
 * The interval at which a card counts as mature, in days.
 *
 * Anki's own definition (docs.ankiweb.net, "Study Options"), which the deck
 * dashboard's new/learning/mature counters must agree with: a card the review
 * screen calls mature while the dashboard counts it as learning reads as a
 * sync bug.
 */
export const MATURE_INTERVAL_DAYS = 21;

/**
 * Classify a card as new, learning or mature (feature 433).
 *
 * "Never reviewed" is `last_reviewed_at === null`, NOT `repetitions === 0`:
 * SM-2 resets repetitions when the reader forgets a learned card, so a card
 * they have lapsed twice would report itself as new and the study list would
 * bury a card that is actually in trouble. Anything reviewed starts at
 * learning and graduates at `MATURE_INTERVAL_DAYS`.
 */
export function masteryLabel(card: Card): MasteryLabel {
  if (card.last_reviewed_at === null) return 'new';
  if (card.interval_days >= MATURE_INTERVAL_DAYS) return 'mature';
  return 'learning';
}
