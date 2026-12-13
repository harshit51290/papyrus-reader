/**
 * Typed wrappers over the local-insight command surface.
 *
 * Three rules hold across every function here, and each one exists because
 * the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ documentId, limit }` as two positionals is one
 *    reordering away from showing the reader a list they did not ask for.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload past
 *    the only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them, so there is no document text to
 *    analyse and every analysis reports `no_text`. It does **not** invent a
 *    summary: a plausible-looking fake summary of a document the app cannot
 *    read is worse than an honest miss, because the reader cannot tell them
 *    apart.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  CefrBand,
  ChapterProposal,
  DifficultWord,
  DuplicateParagraph,
  GlossaryEntry,
  Insight,
  KeyTerm,
  QuizQuestion,
  ReadingLevel,
  SummaryLength,
  SummaryLine,
  TermDrift,
} from '@/lib/insight';
import { isCefrBand, isSummaryLength } from '@/lib/insight';

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change
 * both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Runs `real` when the Rust core is present, `fallback` when it is not.
 *
 * Split out so the browser decision is made in one place per wrapper rather
 * than re-derived eleven times, where one copy drifting from another would
 * mean a command silently reaching for a bridge that is not there.
 */
async function callOrFake<T>(real: () => Promise<unknown>, fallback: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback();
  return (await real()) as T;
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`insight: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function numArr(value: unknown, field: string): number[] {
  return arr(value, field).map((item, index) => num(item, `${field}[${index}]`));
}

function strArr(value: unknown, field: string): string[] {
  return arr(value, field).map((item, index) => str(item, `${field}[${index}]`));
}

function parseSummaryLine(raw: unknown, field: string): SummaryLine {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    page_number: num(raw.page_number, `${field}.page_number`),
    text: str(raw.text, `${field}.text`),
    score: num(raw.score, `${field}.score`),
  };
}

function parseKeyTerm(raw: unknown, field: string): KeyTerm {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    term: str(raw.term, `${field}.term`),
    score: num(raw.score, `${field}.score`),
    pages: numArr(raw.pages, `${field}.pages`),
  };
}

function parseReadingLevel(raw: unknown, field: string): ReadingLevel {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    grade: num(raw.grade, `${field}.grade`),
    sentences: num(raw.sentences, `${field}.sentences`),
    words: num(raw.words, `${field}.words`),
    syllables: num(raw.syllables, `${field}.syllables`),
    difficult_words: strArr(raw.difficult_words, `${field}.difficult_words`),
  };
}

function parseChapterProposal(raw: unknown, field: string): ChapterProposal {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    title: str(raw.title, `${field}.title`),
    page_number: num(raw.page_number, `${field}.page_number`),
    confidence: num(raw.confidence, `${field}.confidence`),
  };
}

function parseDuplicateParagraph(raw: unknown, field: string): DuplicateParagraph {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    first_page: num(raw.first_page, `${field}.first_page`),
    duplicate_page: num(raw.duplicate_page, `${field}.duplicate_page`),
    preview: str(raw.preview, `${field}.preview`),
  };
}

function parseDifficultWord(raw: unknown, field: string): DifficultWord {
  if (!isRecord(raw)) fail(field, 'an object');
  const cefr = raw.cefr;
  if (!isCefrBand(cefr)) fail(`${field}.cefr`, 'a known CEFR band');
  return {
    word: str(raw.word, `${field}.word`),
    page_number: num(raw.page_number, `${field}.page_number`),
    syllables: num(raw.syllables, `${field}.syllables`),
    cefr,
  };
}

function parseGlossaryEntry(raw: unknown, field: string): GlossaryEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    term: str(raw.term, `${field}.term`),
    definition: str(raw.definition, `${field}.definition`),
    page_number: num(raw.page_number, `${field}.page_number`),
  };
}

function parseTermDrift(raw: unknown, field: string): TermDrift {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    first: str(raw.first, `${field}.first`),
    second: str(raw.second, `${field}.second`),
    first_pages: numArr(raw.first_pages, `${field}.first_pages`),
    second_pages: numArr(raw.second_pages, `${field}.second_pages`),
    first_count: num(raw.first_count, `${field}.first_count`),
    second_count: num(raw.second_count, `${field}.second_count`),
  };
}

function parseQuizQuestion(raw: unknown, field: string): QuizQuestion {
  if (!isRecord(raw)) fail(field, 'an object');
  const distractors = strArr(raw.distractors, `${field}.distractors`);
  const answer = str(raw.answer, `${field}.answer`);
  // The answer must not be one of its own distractors. A question that offers
  // the answer as a wrong option is broken, and the reader has no way to
  // tell which option was meant to be right.
  if (distractors.includes(answer)) {
    fail(`${field}.distractors`, 'options that exclude the answer');
  }
  return {
    stem: str(raw.stem, `${field}.stem`),
    answer,
    distractors,
    options: strArr(raw.options, `${field}.options`),
    page_number: num(raw.page_number, `${field}.page_number`),
  };
}

/**
 * Parses one analysis result.
 *
 * The two arms are checked, not guessed: an unknown status is a malformed
 * payload, and defaulting it to `no_text` would quietly tell the reader the
 * document was never indexed when it very nearly was.
 */
function parseInsight<T>(
  raw: unknown,
  field: string,
  parseValue: (value: unknown) => T,
): Insight<T> {
  if (!isRecord(raw)) fail(field, 'an object');
  const status = str(raw.status, `${field}.status`);
  switch (status) {
    case 'analysed':
      return { status: 'analysed', value: parseValue(raw.value) };
    case 'no_text':
      return { status: 'no_text' };
    default:
      fail(`${field}.status`, "'analysed' or 'no_text'");
  }
}

function parseSummaryLines(raw: unknown): SummaryLine[] {
  return arr(raw, 'summaries').map((item, index) => parseSummaryLine(item, `summaries[${index}]`));
}

function parseKeyTerms(raw: unknown): KeyTerm[] {
  return arr(raw, 'terms').map((item, index) => parseKeyTerm(item, `terms[${index}]`));
}

function parseChapterProposals(raw: unknown): ChapterProposal[] {
  return arr(raw, 'chapters').map((item, index) =>
    parseChapterProposal(item, `chapters[${index}]`),
  );
}

function parseDifficultWords(raw: unknown): DifficultWord[] {
  return arr(raw, 'words').map((item, index) => parseDifficultWord(item, `words[${index}]`));
}

function parseGlossaryEntries(raw: unknown): GlossaryEntry[] {
  return arr(raw, 'glossary').map((item, index) => parseGlossaryEntry(item, `glossary[${index}]`));
}

function parseDuplicateParagraphs(raw: unknown): DuplicateParagraph[] {
  return arr(raw, 'duplicates').map((item, index) =>
    parseDuplicateParagraph(item, `duplicates[${index}]`),
  );
}

function parseTermDrifts(raw: unknown): TermDrift[] {
  return arr(raw, 'drift').map((item, index) => parseTermDrift(item, `drift[${index}]`));
}

function parseQuizQuestions(raw: unknown): QuizQuestion[] {
  return arr(raw, 'questions').map((item, index) => parseQuizQuestion(item, `questions[${index}]`));
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * The browser fallback for every analysis: no text, and no invented text.
 */
function noText<T>(): Promise<Insight<T>> {
  return Promise.resolve({ status: 'no_text' });
}

/** Summarises a document. `length` is `brief`, `detailed` or `outline`. */
export async function insightSummarize(params: {
  documentId: string;
  length: SummaryLength;
}): Promise<Insight<SummaryLine[]>> {
  if (!isSummaryLength(params.length)) throw new Error('insight: unknown summary length');
  const raw = await callOrFake(
    () => invoke('insight_summarize', { document_id: params.documentId, length: params.length }),
    () => noText<SummaryLine[]>(),
  );
  return parseInsight(raw, 'summary', parseSummaryLines);
}

/** The document's key terms, with their scores and the pages they are on. */
export async function insightKeyTerms(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<KeyTerm[]>> {
  const raw = await callOrFake(
    () => invoke('insight_key_terms', { document_id: params.documentId, limit: params.limit }),
    () => noText<KeyTerm[]>(),
  );
  return parseInsight(raw, 'keyTerms', parseKeyTerms);
}

/** The document's chapter headings, proposed rather than asserted. */
export async function insightAutoChapters(params: {
  documentId: string;
}): Promise<Insight<ChapterProposal[]>> {
  const raw = await callOrFake(
    () => invoke('insight_auto_chapters', { document_id: params.documentId }),
    () => noText<ChapterProposal[]>(),
  );
  return parseInsight(raw, 'chapters', parseChapterProposals);
}

/** The document's reading level, with the counts it was computed from. */
export async function insightReadingLevel(params: {
  documentId: string;
}): Promise<Insight<ReadingLevel>> {
  const raw = await callOrFake(
    () => invoke('insight_reading_level', { document_id: params.documentId }),
    () => noText<ReadingLevel>(),
  );
  return parseInsight(raw, 'readingLevel', (value) => parseReadingLevel(value, 'readingLevel'));
}

/** The document's difficult words, each with a rough CEFR band. */
export async function insightDifficultWords(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<DifficultWord[]>> {
  const raw = await callOrFake(
    () =>
      invoke('insight_difficult_words', { document_id: params.documentId, limit: params.limit }),
    () => noText<DifficultWord[]>(),
  );
  return parseInsight(raw, 'difficultWords', parseDifficultWords);
}

/** A glossary built from the document's key terms. */
export async function insightAutoGlossary(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<GlossaryEntry[]>> {
  const raw = await callOrFake(
    () => invoke('insight_auto_glossary', { document_id: params.documentId, limit: params.limit }),
    () => noText<GlossaryEntry[]>(),
  );
  return parseInsight(raw, 'glossary', parseGlossaryEntries);
}

/** The sentences a reader would most want to keep. */
export async function insightSuggestHighlights(params: {
  documentId: string;
  limit: number;
}): Promise<Insight<SummaryLine[]>> {
  const raw = await callOrFake(
    () =>
      invoke('insight_suggest_highlights', { document_id: params.documentId, limit: params.limit }),
    () => noText<SummaryLine[]>(),
  );
  return parseInsight(raw, 'highlights', parseSummaryLines);
}

/** Suggested tags for the document. */
export async function insightSuggestTags(params: {
  documentId: string;
}): Promise<Insight<string[]>> {
  const raw = await callOrFake(
    () => invoke('insight_suggest_tags', { document_id: params.documentId }),
    () => noText<string[]>(),
  );
  return parseInsight(raw, 'tags', (value) => strArr(value, 'tags'));
}

/** Paragraphs the document repeats. */
export async function insightDuplicateParagraphs(params: {
  documentId: string;
}): Promise<Insight<DuplicateParagraph[]>> {
  const raw = await callOrFake(
    () => invoke('insight_duplicate_paragraphs', { document_id: params.documentId }),
    () => noText<DuplicateParagraph[]>(),
  );
  return parseInsight(raw, 'duplicates', parseDuplicateParagraphs);
}

/** Concepts the document writes two ways. */
export async function insightTerminologyDrift(params: {
  documentId: string;
}): Promise<Insight<TermDrift[]>> {
  const raw = await callOrFake(
    () => invoke('insight_terminology_drift', { document_id: params.documentId }),
    () => noText<TermDrift[]>(),
  );
  return parseInsight(raw, 'drift', parseTermDrifts);
}

/** Multiple-choice questions built from the document's key terms. */
export async function insightQuiz(params: {
  documentId: string;
  count: number;
}): Promise<Insight<QuizQuestion[]>> {
  const raw = await callOrFake(
    () => invoke('insight_quiz', { document_id: params.documentId, count: params.count }),
    () => noText<QuizQuestion[]>(),
  );
  return parseInsight(raw, 'quiz', parseQuizQuestions);
}

export type { CefrBand, Insight, SummaryLength };
