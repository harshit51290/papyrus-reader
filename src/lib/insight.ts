/**
 * Local document intelligence — the pure side.
 *
 * Every function here is deterministic and offline: sentence scoring, term
 * frequency, reading levels, heading detection. No React, no Tauri, no
 * network. The Rust core computes the answers; this module names them,
 * labels them, and turns them into text a reader can paste into a note.
 *
 * ## The shape of an answer
 *
 * An analysis is a **union**, not a bag of optionals:
 *
 * ```ts
 * type Insight<T> = { status: 'analysed'; value: T } | { status: 'no_text' };
 * ```
 *
 * "The analysis ran and found nothing" and "there was nothing to analyse"
 * both show an empty panel, and a reader who cannot tell them apart cannot
 * tell whether the feature is broken or the document was never indexed.
 *
 * ## Every number is labelled
 *
 * A grade level on its own is not something a reader can act on. `Grade 11.4`
 * is; `Grade 11.4 (US school year)` is better still, because it says what
 * the number is a number *of*. The same rule applies to a confidence, a CEFR
 * band and a page number.
 */

/** How long a summary should be. */
export type SummaryLength = 'brief' | 'detailed' | 'outline';

/** Every summary length, in the order the reader meets them. */
export const SUMMARY_LENGTHS: readonly SummaryLength[] = ['brief', 'detailed', 'outline'];

/** Whether a value is one of the three summary lengths. */
export function isSummaryLength(value: unknown): value is SummaryLength {
  return value === 'brief' || value === 'detailed' || value === 'outline';
}

/**
 * One line of a summary: a sentence of the document, and where it came from.
 *
 * A summary is a list of these rather than a string, because the reader has
 * to be able to click a line and land on the page it came from.
 */
export interface SummaryLine {
  /** 1-based page the sentence is on. */
  readonly page_number: number;
  /** The sentence, verbatim from the document. */
  readonly text: string;
  /** How representative the sentence is. Higher is better. */
  readonly score: number;
}

/** A word the document keeps coming back to. */
export interface KeyTerm {
  readonly term: string;
  /** TF-IDF across the document's own pages. Higher is more characteristic. */
  readonly score: number;
  /** The pages the term appears on, ascending. */
  readonly pages: number[];
}

/** A Flesch–Kincaid reading level, with the counts it was computed from. */
export interface ReadingLevel {
  /** US school-year grade level. Negative means easier than grade one. */
  readonly grade: number;
  readonly sentences: number;
  readonly words: number;
  readonly syllables: number;
  /** The words that made it difficult, most difficult first. */
  readonly difficult_words: string[];
}

/**
 * A heading the document appears to have.
 *
 * A **proposal**, not a fact: automatic chapter detection is wrong often
 * enough that presenting it as fact would be a lie.
 */
export interface ChapterProposal {
  readonly title: string;
  readonly page_number: number;
  /** How sure the detector is, from zero to one. */
  readonly confidence: number;
}

/** A paragraph the document repeats, and the page it repeats on. */
export interface DuplicateParagraph {
  readonly first_page: number;
  readonly duplicate_page: number;
  readonly preview: string;
}

/** A rough Common European Framework of Reference band. */
export type CefrBand = 'a1' | 'a2' | 'b1' | 'b2' | 'c1' | 'c2';

/** Every CEFR band, easiest first. */
export const CEFR_BANDS: readonly CefrBand[] = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'];

/** Whether a value is one of the six CEFR bands. */
export function isCefrBand(value: unknown): value is CefrBand {
  return (
    value === 'a1' ||
    value === 'a2' ||
    value === 'b1' ||
    value === 'b2' ||
    value === 'c1' ||
    value === 'c2'
  );
}

/** A word a language learner would struggle with. */
export interface DifficultWord {
  readonly word: string;
  readonly page_number: number;
  readonly syllables: number;
  readonly cefr: CefrBand;
}

/** A term, and the sentence that best explains it. */
export interface GlossaryEntry {
  readonly term: string;
  readonly definition: string;
  readonly page_number: number;
}

/** The same concept written two ways. */
export interface TermDrift {
  readonly first: string;
  readonly second: string;
  readonly first_pages: number[];
  readonly second_pages: number[];
  readonly first_count: number;
  readonly second_count: number;
}

/** One multiple-choice question. */
export interface QuizQuestion {
  /** The sentence, with the answer blanked out. */
  readonly stem: string;
  readonly answer: string;
  /** The wrong answers. Never contains the answer itself. */
  readonly distractors: string[];
  /** Every option, in a fixed order. */
  readonly options: string[];
  readonly page_number: number;
}

/**
 * The outcome of an analysis over a document.
 *
 * Two arms, because the two facts are different: the analysis ran (and may
 * have found nothing), or there was no text to analyse.
 */
export type Insight<T> =
  { readonly status: 'analysed'; readonly value: T } | { readonly status: 'no_text' };

/**
 * The analysed value of an insight, or `null` when there was no text.
 *
 * `null` rather than an empty array because "no text" and "nothing found"
 * are different answers and the caller may want to say so.
 */
export function insightValue<T>(insight: Insight<T>): T | null {
  return insight.status === 'analysed' ? insight.value : null;
}

// ── Labels ─────────────────────────────────────────────────────────────

/**
 * The name of a summary length.
 *
 * A switch with an exhaustiveness arm rather than a lookup table: adding a
 * fourth length makes the compiler fail here rather than render `undefined`.
 */
export function summaryLengthLabel(length: SummaryLength): string {
  switch (length) {
    case 'brief':
      return 'Brief';
    case 'detailed':
      return 'Detailed';
    case 'outline':
      return 'Outline';
    default: {
      const _exhaustive: never = length;
      return _exhaustive;
    }
  }
}

/** How hard a piece of text is, in four bands. */
export type ReadingLevelBand = 'easy' | 'moderate' | 'difficult' | 'very difficult';

/**
 * The Flesch–Kincaid band a grade level falls in.
 *
 * The thresholds, named so they can be argued with:
 *
 * - **easy** — grade 8 or below: about a US eighth-grade reading level.
 * - **moderate** — grade 12 or below: about high-school reading.
 * - **difficult** — grade 16 or below: about university reading.
 * - **very difficult** — above grade 16: beyond university reading.
 *
 * A grade below zero is *easy*, not an error: the Flesch–Kincaid formula
 * reports a negative grade for text simpler than grade one.
 */
export function readingLevelBand(grade: number): ReadingLevelBand {
  if (!Number.isFinite(grade)) return 'moderate';
  if (grade <= 8) return 'easy';
  if (grade <= 12) return 'moderate';
  if (grade <= 16) return 'difficult';
  return 'very difficult';
}

/**
 * The reading level as the reader sees it.
 *
 * "Grade 11.4 (US school year)" rather than "11.4": the number means nothing
 * without saying what it is a number of.
 */
export function readingLevelLabel(grade: number): string {
  if (!Number.isFinite(grade)) return 'Grade unknown';
  return `Grade ${grade.toFixed(1)} (US school year)`;
}

/** The name of a CEFR band, with what it means in plain words. */
export function cefrLabel(band: CefrBand): string {
  switch (band) {
    case 'a1':
      return 'A1 (beginner)';
    case 'a2':
      return 'A2 (elementary)';
    case 'b1':
      return 'B1 (intermediate)';
    case 'b2':
      return 'B2 (upper intermediate)';
    case 'c1':
      return 'C1 (advanced)';
    case 'c2':
      return 'C2 (mastery)';
    default: {
      const _exhaustive: never = band;
      return _exhaustive;
    }
  }
}

/**
 * How sure a chapter proposal is, as the reader sees it.
 *
 * A percentage rather than "high"/"low": the reader is being asked to accept
 * or reject a proposal, and they need the number to decide.
 */
export function confidenceLabel(confidence: number): string {
  if (!Number.isFinite(confidence)) return 'confidence unknown';
  const percent = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return `${percent}% confidence`;
}

/**
 * A page number as the reader sees it.
 *
 * "p. 12" rather than "12", because a bare number next to a sentence is
 * ambiguous: it could be a line, a paragraph or a percentage.
 */
export function pageLabel(page: number): string {
  if (!Number.isFinite(page) || page <= 0) return 'unknown page';
  return `p. ${Math.round(page)}`;
}

/**
 * A reading time as the reader sees it.
 *
 * "about 12 min" — the "about" is not decoration. A reading time is an
 * estimate, and the estimate reads as a promise when it does not say so.
 */
export function formatReadingTime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return 'about 0 min';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `about ${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `about ${hours} h` : `about ${hours} h ${rest} min`;
}

// ── Exports ────────────────────────────────────────────────────────────

/**
 * The glossary as a Markdown document, ready to paste into a note.
 *
 * The page number travels with the definition: a term the reader cannot
 * find again is a term they have to look up.
 */
export function glossaryMarkdown(entries: GlossaryEntry[]): string {
  const lines: string[] = ['# Glossary', ''];
  if (entries.length === 0) {
    lines.push('_No terms found._');
    return lines.join('\n');
  }
  for (const entry of entries) {
    lines.push(`- **${entry.term}** — ${entry.definition} (${pageLabel(entry.page_number)})`);
  }
  return lines.join('\n');
}

/**
 * The quiz as a printable Markdown document, with an answer key.
 *
 * The options are numbered with letters so the answer key can point at them,
 * and the key is at the end where a reader can fold the page over it.
 */
export function quizToMarkdown(questions: QuizQuestion[]): string {
  const lines: string[] = ['# Quiz', ''];
  if (questions.length === 0) {
    lines.push('_No questions generated._');
    return lines.join('\n');
  }
  questions.forEach((question, index) => {
    lines.push(`## ${index + 1}. ${question.stem}`);
    lines.push('');
    question.options.forEach((option, optionIndex) => {
      lines.push(`${letterFor(optionIndex)}. ${option}`);
    });
    lines.push('');
  });
  lines.push('## Answer key', '');
  questions.forEach((question, index) => {
    lines.push(`${index + 1}. ${question.answer} (${pageLabel(question.page_number)})`);
  });
  return lines.join('\n');
}

/**
 * The letter that labels an option: A, B, C, D.
 *
 * Past 26 options the letters run out, so it falls back to a number rather
 * than to a character nobody can read.
 */
function letterFor(index: number): string {
  if (index < 26) return String.fromCharCode(65 + index);
  return String(index + 1);
}

/**
 * The tags of a document, deduplicated case-insensitively and in the order
 * they were given.
 *
 * The Rust service already deduplicates; this is the second line of defence
 * so a chip list can never show the same tag twice because of a payload.
 */
export function uniqueTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (trimmed === '') continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * A tag list as the reader sees it: comma separated, deduplicated, sorted.
 *
 * Sorted rather than in score order so the line reads the same twice, and
 * deduplicated case-insensitively so "Entropy" and "entropy" do not both
 * appear.
 */
export function formatTag(tags: string[]): string {
  return uniqueTags(tags)
    .sort((left, right) => {
      const a = left.toLowerCase();
      const b = right.toLowerCase();
      return a < b ? -1 : a > b ? 1 : 0;
    })
    .join(', ');
}
