/**
 * Pronunciation logic for dictionary entries (features 383, 384, 386, 388,
 * 389, 390).
 *
 * The pack carries exactly one IPA string per entry (`DictionaryEntry.ipa`),
 * one human respelling (`phonetic`), a stress index and nothing else. Every
 * display on top of that is derived here so the panel and the tests agree.
 *
 * ## What is derived, what is not
 *
 * - Syllables are derived by a maximal-onset heuristic over the *pack's own*
 *   IPA (feature 388). When the IPA has no vowel nuclei at all the input is
 *   returned unsplit - a missing structure is never invented.
 * - Stress markers are read out of the pack's IPA (feature 389). A pack that
 *   ships no `ˈ` marker yields `stressIndex() === 0`, which the UI renders as
 *   "no stress marks in this pack", not as a guessed syllable.
 * - The accent toggle rewrites a *small, documented* set of vowel contrasts
 *   between the two English standards. The pack ships one reading; this is a
 *   display heuristic, not a second pronunciation, and the UI says so
 *   (feature 386). Rhoticity is never inferred - that would silently rewrite
 *   every /r/ the pack chose to print or omit.
 * - Homophone detection compares a normalised token string of the pack's IPA
 *   (feature 390). It groups only what is already in hand; it does not query
 *   a pronunciation index (there is none in the IPC surface).
 *
 * Pure domain logic: no React and no Tauri imports.
 */

// ---------------------------------------------------------------------------
// Tokenisation
// ---------------------------------------------------------------------------

/** A single IPA "atom": one base character plus any combining modifiers. */
export interface IpaAtom {
  /** The base character and everything attached to it (length, nasalisation…). */
  text: string;
  kind: 'vowel' | 'consonant' | 'syllabic-consonant' | 'primary' | 'secondary' | 'dot' | 'other';
}

const PRIMARY = 'ˈ';
const SECONDARY = 'ˌ';

const VOWELS = new Set(
  [
    'i',
    'y',
    'ɨ',
    'ʉ',
    'ɯ',
    'u', // close
    'ɪ',
    'ʏ',
    'ʊ', // near-close
    'e',
    'ø',
    'ɘ',
    'ɵ',
    'o', // close-mid
    'ɛ',
    'œ',
    'ɜ',
    'ɞ',
    'ʌ',
    'ɔ', // open-mid
    'æ',
    'ɐ',
    'ɑ',
    'ɒ',
    'a',
    'ɶ', // open/low
    'ə',
    'ɚ',
    'ɝ',
    'ɤ', // mid-central-ish (ɚ/ɝ are rhotic-coloured but still nuclei)
  ].flatMap((ch) => Array.from(ch)),
);

/**
 * Characters that combine with the previous atom. Treating them as their own
 * atoms would put a nasalisation tilde between a vowel and its nucleus.
 *
 * U+0361 (tie bar) is category Mn, so it is caught by the Unicode check; the
 * length marks ː (U+02D0) and ˑ (U+02D1) are letters, so they are named here,
 * plus ˞ (U+02DE, rhotic hook).
 */
const ATTACH_TO_PREVIOUS = new Set(['ː', 'ˑ', '˞']);

const MAX_ONSET_3 = new Set(['spr', 'str', 'skr', 'spl', 'skw']);

/**
 * Two-consonant onsets this display will carry into the next syllable.
 *
 * A heuristic, not a phonotactics engine: stops and labiodental/dental/alveolar
 * fricatives plus s + voiceless stop/nasal/approximant. Anything outside the
 * list falls back to one consonant in the coda, which errs toward shorter
 * onsets - the safe direction for a display.
 */
const ONSET_2 = new Set([
  // s + voiceless stop / labial-dental fricative / nasal / lateral / approximant
  'sp',
  'st',
  'sk',
  'sf',
  'sl',
  'sm',
  'sn',
  'sw',
  // stop + liquid
  'pl',
  'pr',
  'bl',
  'br',
  'tw',
  'tr',
  'dr',
  'kl',
  'kr',
  'kw',
  'gl',
  'gr',
  'gw',
  'fl',
  'fr',
  'θr',
  'ʃr',
  // stop + glide (kw/gw already listed)
  'pj',
  'kj',
  'sj',
]);

export function isVowelAtom(atom: IpaAtom): boolean {
  return atom.kind === 'vowel';
}

/** Split an IPA string into atoms. Unknown characters are kept as `other`. */
export function ipaAtoms(ipa: string): IpaAtom[] {
  const atoms: IpaAtom[] = [];
  for (const ch of ipa) {
    if (/\p{Mn}/u.test(ch) || ATTACH_TO_PREVIOUS.has(ch)) {
      const prev = atoms[atoms.length - 1];
      if (prev) {
        prev.text += ch;
        // A syllabic consonant carries a combining vertical line below.
        if (ch === '̩' && prev.kind === 'consonant') {
          prev.kind = 'syllabic-consonant';
        }
        continue;
      }
      // A combining mark with no base is data we do not understand; keep it.
      atoms.push({ text: ch, kind: 'other' });
      continue;
    }
    if (ch === PRIMARY) {
      atoms.push({ text: ch, kind: 'primary' });
    } else if (ch === SECONDARY) {
      atoms.push({ text: ch, kind: 'secondary' });
    } else if (ch === '.' || ch === '·') {
      atoms.push({ text: ch, kind: 'dot' });
    } else if (VOWELS.has(ch)) {
      atoms.push({ text: ch, kind: 'vowel' });
    } else if (/\p{L}/u.test(ch) || /\p{Ll}/u.test(ch)) {
      // Letters that are not vowels are consonants for our purposes. This
      // includes n, m, l and ŋ, which become nuclei when marked syllabic.
      atoms.push({ text: ch, kind: 'consonant' });
    } else if (ch === ' ' || ch === '[') {
      // Open brackets and spaces are structural, not segmental.
      continue;
    } else if (ch === '/' || ch === ']' || ch === '-') {
      atoms.push({ text: ch, kind: 'other' });
    } else {
      atoms.push({ text: ch, kind: 'other' });
    }
  }
  return atoms;
}

/** Group the atom list into nucleus runs (diphthongs) and everything else. */
interface Nucleus {
  start: number;
  end: number; // exclusive
}

function nucleusGroups(atoms: IpaAtom[]): Nucleus[] {
  const nuclei: Nucleus[] = [];
  let i = 0;
  while (i < atoms.length) {
    const atom = atoms[i];
    const startsNucleus = atom.kind === 'vowel' || atom.kind === 'syllabic-consonant';
    if (!startsNucleus) {
      i += 1;
      continue;
    }
    let j = i + 1;
    // A vowel run with no consonant between its atoms is one diphthong nucleus.
    if (atom.kind === 'vowel') {
      while (j < atoms.length && atoms[j].kind === 'vowel') j += 1;
    }
    nuclei.push({ start: i, end: j });
    i = j;
  }
  return nuclei;
}

/** How many trailing atoms of `run` may open the next syllable. */
function validOnsetLength(run: IpaAtom[]): number {
  const n = run.length;
  if (n === 0) return 0;
  if (n >= 3) {
    const tri = run
      .slice(-3)
      .map((a) => baseChar(a))
      .join('');
    if (MAX_ONSET_3.has(tri)) return 3;
  }
  if (n >= 2) {
    const pair = run
      .slice(-2)
      .map((a) => baseChar(a))
      .join('');
    if (ONSET_2.has(pair)) return 2;
    return 1;
  }
  return 1;
}

function isStress(atom: IpaAtom): boolean {
  return atom.kind === 'primary' || atom.kind === 'secondary';
}

/** The base letter of an atom (first code point), for cluster lookup. */
function baseChar(atom: IpaAtom): string {
  return Array.from(atom.text)[0] ?? '';
}

export interface Syllable {
  /** The pack's own characters for this syllable, including its stress mark. */
  text: string;
  /** Stress markers seen on the syllable, if any. */
  stress: 'primary' | 'secondary' | null;
}

/**
 * Syllabify an IPA string with the maximal-onset heuristic (feature 388).
 *
 * Returns the syllables as they appear in the input, stress marks attached to
 * the syllable that follows them. An IPA with no vowel nuclei (a citation
 * form like "-pt-") is returned as a single unsplit syllable rather than
 * given an invented structure.
 */
export function syllabify(ipa: string): Syllable[] {
  const trimmed = ipa.trim();
  if (trimmed === '') return [];
  const atoms = ipaAtoms(trimmed);
  const nuclei = nucleusGroups(atoms);
  if (nuclei.length === 0) {
    return [{ text: trimmed, stress: null }];
  }
  // Boundary positions: atom indices where a new syllable starts.
  const boundaries = new Set<number>([0]);
  for (let i = 0; i < nuclei.length - 1; i += 1) {
    const runStart = nuclei[i].end;
    const runEnd = nuclei[i + 1].start;
    const run = atoms.slice(runStart, runEnd);
    const onset = validOnsetLength(run);
    let boundary = runEnd - onset;
    // A stress mark is never a coda. It prefixes the syllable it names, so a
    // boundary computed inside a run slides left past any stress atoms to
    // keep them with the syllable that follows them.
    while (boundary > runStart && isStress(atoms[boundary - 1])) boundary -= 1;
    boundaries.add(boundary);
  }
  const points = [...boundaries].sort((a, b) => a - b);
  const syllables: Syllable[] = [];
  for (let s = 0; s < points.length; s += 1) {
    const from = points[s];
    const to = s + 1 < points.length ? points[s + 1] : atoms.length;
    const slice = atoms.slice(from, to);
    const text = slice.map((a) => a.text).join('');
    const stress = slice.some((a) => a.kind === 'primary')
      ? ('primary' as const)
      : slice.some((a) => a.kind === 'secondary')
        ? ('secondary' as const)
        : null;
    syllables.push({ text, stress });
  }
  return syllables;
}

/**
 * The IPA with a middle dot between syllables (feature 388).
 *
 * Returns the input unchanged when there is nothing to split - the reader
 * sees the pack's own string rather than a fabricated segmentation.
 */
export function syllableDots(ipa: string): string {
  const syllables = syllabify(ipa);
  if (syllables.length <= 1) return ipa.trim();
  return syllables.map((s) => s.text).join('·');
}

/**
 * The 1-based index of the primarily stressed syllable, or 0 when the pack's
 * IPA carries no primary marker (feature 389).
 */
export function stressIndex(ipa: string): number {
  const syllables = syllabify(ipa);
  for (let i = 0; i < syllables.length; i += 1) {
    if (syllables[i].stress === 'primary') return i + 1;
  }
  return 0;
}

/** Whether the pack's IPA carries any stress marker at all (feature 389). */
export function hasStressMarkers(ipa: string): boolean {
  return ipa.includes(PRIMARY) || ipa.includes(SECONDARY);
}

// ---------------------------------------------------------------------------
// Accent display (feature 386)
// ---------------------------------------------------------------------------

export type Accent = 'en-us' | 'en-gb';

/**
 * Rewrite the small set of vowel contrasts this display renders for the other
 * standard (feature 386).
 *
 * The pack ships exactly one of the two. This heuristic rewrites only the
 * contrasts that are (a) common, (b) unambiguous *in the direction shown* and
 * (c) impossible to confuse with something else - and it is labelled in the UI
 * as a heuristic. Rhoticity is deliberately out of scope: /r/ is printed or
 * omitted by the pack, and quietly adding or dropping it would mispronounce
 * most rhotic words.
 *
 * GB → US: `əʊ` → `oʊ`, `ɒ` → `ɑ`, `ɑː` → `ɑ`.
 * US → GB: `oʊ` → `əʊ`, `ɑ` → `ɒ`. The second of these is the lossy one: US
 * writes the lot vowel and the father vowel as /ɑ/ alike, so both render as
 * `ɒ` here. Better a labelled approximation than a wrong certainty.
 */
export function accentIpa(ipa: string, accent: Accent): string {
  if (accent === 'en-us') {
    return ipa.replace(/əʊ/g, 'oʊ').replace(/ɒ/g, 'ɑ').replace(/ɑː/g, 'ɑ');
  }
  return ipa.replace(/oʊ/g, 'əʊ').replace(/ɑ(?!ː)/g, 'ɒ');
}

// ---------------------------------------------------------------------------
// Homophones (feature 390)
// ---------------------------------------------------------------------------

/**
 * Normalise an IPA string to the token used for homophone grouping.
 *
 * Stress marks, syllable dots, brackets, slashes, spaces and tie bars are
 * removed; the segmental inventory the pack chose to print is kept as-is. Two
 * entries whose keys are equal are homophones *as far as this pack is
 * concerned* - a pack whose IPA for "see" and "sea" differs by a length mark
 * will not have them grouped, and that is honest.
 */
export function homophoneKey(ipa: string): string {
  return ipa
    .replace(/[ˈˌ.·/[\]]/g, '')
    .replace(/͡/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** Whether two IPA strings are homophones under {@link homophoneKey}. */
export function areHomophones(a: string, b: string): boolean {
  if (a.trim() === '' || b.trim() === '') return false;
  return homophoneKey(a) === homophoneKey(b);
}

/**
 * Group definitions that share a pronunciation key (feature 390).
 *
 * Returns the shared keys together with the definitions that carry them, for
 * display as "sounds like" suggestions. Only the current lookup result is in
 * scope - there is no pronunciation index over the whole dictionary in the
 * IPC surface, and inventing one client-side is not a thing this display does.
 */
export function homophoneGroups<T extends { entry: { ipa: string } }>(
  definitions: readonly T[],
): Array<{ key: string; definitions: T[] }> {
  const byKey = new Map<string, T[]>();
  for (const definition of definitions) {
    const key = homophoneKey(definition.entry.ipa);
    if (key === '') continue;
    const bucket = byKey.get(key);
    if (bucket) bucket.push(definition);
    else byKey.set(key, [definition]);
  }
  const groups: Array<{ key: string; definitions: T[] }> = [];
  for (const [key, defs] of byKey) {
    if (defs.length > 1) groups.push({ key, definitions: defs });
  }
  return groups;
}
