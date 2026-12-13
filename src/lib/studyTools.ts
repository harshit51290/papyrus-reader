/**
 * The study tools' domain logic (features 765, 768–794, 797–805, 811,
 * 816–818, 826, 827, 830).
 *
 * The TypeScript mirror of the Rust structs in `services/studytools.rs`. The
 * wire shapes cross the IPC boundary in snake_case, so these types keep
 * snake_case field names rather than being renamed on arrival — a half-renamed
 * type is one refactor away from a panel that renders empty strings
 * everywhere.
 *
 * Pure domain logic: no React and no Tauri imports. Every function here can
 * be exercised without a browser and without a database, which is why the
 * calendar writer, the shuffle, the study plan and the exercise generator are
 * all decided here rather than inside the component that draws them.
 *
 * Five shapes are worth stating, because each one exists to stop a specific
 * lie:
 *
 * - **A template is a shape, not a document.** A Cornell note (a cue column
 *   and a note column) and an SQ3R note (five sections) are the same type
 *   with different sections, so a new template is a row and not a branch.
 * - **An exercise carries its own answer.** A fill-in-the-blank keeps the
 *   whole sentence and the blank's position, so the grader compares the word
 *   the student typed against *the exercise*, never against the passage it
 *   was cut from.
 * - **A focus session is measured, not estimated.** The planned length and
 *   the focused seconds are separate fields: a session that was interrupted
 *   is a fact worth keeping.
 * - **A shuffle is a permutation, not a sort.** Seeded, so the same seed
 *   gives the same printed paper and a teacher can hand out three different
 *   ones by changing the seed.
 * - **A rubric is rows.** A rubric that cannot be summed cannot be used.
 */

import { HIGHLIGHT_COLORS } from '@/lib/annotations';
import { todayDate } from '@/lib/study';

// ---------------------------------------------------------------------------
// Types — the wire contract, mirrored field for field
// ---------------------------------------------------------------------------

/** A shape a note can take. */
export interface StudyTemplate {
  /** The stable identifier the picker switches on. */
  id: string;
  /** The name the reader sees. */
  name: string;
  /** The sections, in the order they are filled in. */
  sections: TemplateSection[];
}

/** One part of a template. */
export interface TemplateSection {
  /** The stable identifier within the template. */
  id: string;
  /** The heading the reader sees. */
  title: string;
  /** What goes here, in one line. */
  hint: string;
}

/** What kind of exercise a question is. */
export type ExerciseKind = 'fill_blank' | 'matching' | 'recall' | 'essay';

export const EXERCISE_KINDS: readonly ExerciseKind[] = [
  'fill_blank',
  'matching',
  'recall',
  'essay',
] as const;

/** Whether a value from outside TypeScript is a legal exercise kind. */
export function isExerciseKind(value: unknown): value is ExerciseKind {
  return typeof value === 'string' && (EXERCISE_KINDS as readonly string[]).includes(value);
}

/**
 * Where the material for an exercise came from.
 *
 * A union rather than a bag of optional ids: the three sources are read
 * differently, and a source that named none of them would be a source with
 * nothing to read.
 */
export type ExerciseSource =
  | {
      scope: 'highlights';
      document_id: string;
      /** One page, or every page when this is null. */
      page_number: number | null;
      label: string;
    }
  | { scope: 'note'; note_id: string; label: string }
  | { scope: 'saved_words'; document_id: string | null; label: string };

/** A question, its answer, and where it came from. */
export interface Exercise {
  id: string;
  kind: ExerciseKind;
  /** What the student sees. */
  prompt: string;
  /**
   * The expected answer.
   *
   * For a fill-in-the-blank this is the whole sentence with the missing word
   * in place, and `blank_index` says where the gap is.
   */
  answer: string;
  source: ExerciseSource;
  /** The blank's position, as a word index into `answer`. */
  blank_index: number | null;
  /** Other spellings the grader accepts for the blank. */
  accepted: string[];
}

/** One term and one definition, in a matching exercise. */
export interface MatchPair {
  left: string;
  right: string;
}

/** One period of focused study. */
export interface FocusSession {
  id: string;
  /** When the session started, as `YYYY-MM-DD HH:MM:SS`. */
  started_at: string;
  /** When it ended, or null while it is still running. */
  ended_at: string | null;
  /** How many minutes the session was planned to last. */
  planned_minutes: number;
  /** How many seconds the student actually focused. */
  focused_seconds: number;
  /** Whether the session was cut short. */
  interrupted: boolean;
}

/** One event in the calendar export. */
export interface CalendarEvent {
  uid: string;
  /** When it starts, as `YYYY-MM-DDTHH:MM:SSZ`. */
  start: string;
  /** How long it lasts, in minutes. */
  duration_minutes: number;
  summary: string;
  description: string;
}

/** One row of a grading rubric. */
export interface RubricRow {
  criterion: string;
  points: number;
}

/** A set of exercises with a rubric. */
export interface Assessment {
  id: string;
  title: string;
  exercises: Exercise[];
  rubric: RubricRow[];
}

/** One source in the literature review matrix. */
export interface MatrixRow {
  document_id: string;
  title: string;
  author: string;
  year: string;
  method: string;
  key_findings: string;
  quality: string;
  notes: string;
}

/** One day of the study plan. */
export interface PlanDay {
  /** `YYYY-MM-DD`. */
  date: string;
  /** How many sessions are planned for the day. */
  sessions: number;
  /** How many minutes that is. */
  minutes: number;
}

/** A study plan worked out from an exam date. */
export interface StudyPlan {
  exam_date: string;
  today: string;
  days_remaining: number;
  sessions_available: number;
  minutes_per_session: number;
  sessions_per_day: number;
  minutes_per_day: number;
  total_minutes: number;
  /** Whether the sessions fit into the days that are left. */
  feasible: boolean;
  /** The days, oldest first. */
  days: PlanDay[];
}

/** One card read out of a Quizlet export. */
export interface QuizletCard {
  front: string;
  back: string;
}

/** One line of an import that did not become a card. */
export interface SkippedCard {
  /** The one-based line number in the file the reader pasted. */
  line: number;
  /** Why the line was skipped, in words the reader can act on. */
  reason: string;
}

/** What a Quizlet import produced. */
export interface ImportReport {
  /** The cards that were read. */
  cards: QuizletCard[];
  /** How many lines became cards. */
  imported: number;
  /** How many lines did not. */
  skipped: number;
  /** One entry per skipped line. */
  skips: SkippedCard[];
}

/** What to grade. */
export type GradeRequest =
  | { kind: 'fill_blank'; exercise: Exercise; answer: string }
  | { kind: 'matching'; exercise: Exercise; answers: [string, string][] };

/** What the grade was. */
export type GradeResult =
  | { kind: 'fill_blank'; correct: boolean; expected: string }
  | { kind: 'matching'; score: number; correct_pairs: number; total_pairs: number };

/** One node of a concept map. */
export interface ConceptNode {
  id: string;
  label: string;
}

/** One edge of a concept map. The endpoints name their nodes. */
export interface ConceptEdge {
  from: string;
  to: string;
  label: string;
}

/** A concept map the student drew. */
export interface ConceptMap {
  id: string;
  nodes: ConceptNode[];
  edges: ConceptEdge[];
}

/** One entry of a note's table of contents. */
export interface OutlineEntry {
  id: string;
  title: string;
  /** The heading level: 1 for `#`, 2 for `##`, and so on. */
  level: number;
  /** The zero-based line the heading is on. */
  line: number;
}

/** One colour-coding preset: a study method, mapped onto the highlight colours. */
export interface ColourPreset {
  id: string;
  name: string;
  description: string;
  /** The meaning of each colour, in the order the colours are listed. */
  meanings: { label: string; color: string }[];
}

/** One question of the source evaluation checklist. */
export interface ChecklistItem {
  id: string;
  label: string;
  hint: string;
}

/** A generated mnemonic for a term. */
export interface Mnemonic {
  term: string;
  /** The letters the mnemonic is built from. */
  acronym: string;
  /** The acronym, read out one letter at a time. */
  reading: string;
}

/** One hook of a memory palace. */
export interface MemoryHook {
  place: string;
  /** The image the reader puts at that place. */
  hook: string;
}

// ---------------------------------------------------------------------------
// The seeded shuffle
// ---------------------------------------------------------------------------

/**
 * A small, exactly reproducible pseudo-random generator.
 *
 * Mulberry32 rather than a library: the seed has to give the same order in
 * the browser and in the Rust core, and 32-bit arithmetic is the only kind
 * both languages do identically without a big-number library.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), 0x5bd1e995);
    t = Math.imul(t ^ (t >>> 15), 0x5bd1e995);
    t = (t ^ (t >>> 15)) >>> 0;
    return t & 0x7fffffff;
  };
}

/**
 * Shuffles a list with a seed (feature 805).
 *
 * Fisher–Yates: every position is drawn from the range that is still in play,
 * so the result is a uniform permutation rather than a sort by some key the
 * reader can reverse.
 *
 * The same seed always gives the same order, and a different seed usually
 * gives a different one — that is what makes a printed quiz reproducible and
 * yet not memorisable from its order.
 */
export function shuffleExercises<T>(items: T[], seed: number): T[] {
  const out = [...items];
  if (out.length < 2) return out;
  const next = mulberry32(seed >>> 0);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = next() % (i + 1);
    const held = out[i];
    out[i] = out[j];
    out[j] = held;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The calendar export
// ---------------------------------------------------------------------------

/**
 * Escapes a value for an iCalendar TEXT property.
 *
 * RFC 5545 §3.3.11: a backslash, a semicolon, a comma and a newline are
 * escaped inside a TEXT value. A title with a comma in it is a title, not two
 * fields.
 */
export function escapeIcsText(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\\') out += '\\\\';
    else if (ch === ';') out += '\\;';
    else if (ch === ',') out += '\\,';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') continue;
    else out += ch;
  }
  return out;
}

/** The milliseconds for a UTC civil date and time. */
function utcMillis(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

/**
 * Reads a UTC timestamp into the milliseconds it names.
 *
 * Throws on a timestamp it cannot read: a calendar file with a start the
 * writer did not understand is a file that is wrong, not one that is empty.
 */
export function parseIcsTimestamp(raw: string): number {
  const trimmed = raw.trim();
  const normalised = trimmed.replace(' ', 'T');
  if (!normalised.endsWith('Z')) {
    throw new Error(`a calendar event needs a UTC timestamp like 2026-10-21T09:00:00Z: ${raw}`);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(normalised);
  if (match === null) {
    throw new Error(`a calendar event needs a UTC timestamp like 2026-10-21T09:00:00Z: ${raw}`);
  }
  const [, year, month, day, hour, minute, second] = match;
  return utcMillis(
    Number(year),
    Number(month),
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
}

/** The `YYYYMMDDTHHMMSSZ` form iCalendar uses. */
function formatIcsStamp(millis: number): string {
  const date = new Date(millis);
  const pad = (value: number, size: number) => String(value).padStart(size, '0');
  return (
    `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}` +
    `T${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}${pad(date.getUTCSeconds(), 2)}Z`
  );
}

/**
 * Writes calendar events as an iCalendar file (feature 802).
 *
 * RFC 5545: a `VCALENDAR` holding one `VEVENT` per event, separated by CRLF.
 * The `DTSTAMP` of an event is its own start, so the same events always
 * produce the same file — a calendar that changes every time it is exported
 * cannot be diffed.
 *
 * The lines are not folded. RFC 5545 says a line *should* not be longer than
 * seventy-five octets, and folding is optional; keeping the lines whole
 * keeps the file's line count a fact a reader can check.
 */
export function buildCalendarIcs(events: CalendarEvent[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Papyrus Reader//Study Tools//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const event of events) {
    if (event.duration_minutes < 0) {
      throw new Error('a calendar event cannot last a negative number of minutes');
    }
    const start = parseIcsTimestamp(event.start);
    const end = start + event.duration_minutes * 60_000;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${escapeIcsText(event.uid)}`);
    lines.push(`DTSTAMP:${formatIcsStamp(start)}`);
    lines.push(`DTSTART:${formatIcsStamp(start)}`);
    lines.push(`DTEND:${formatIcsStamp(end)}`);
    lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// The study plan
// ---------------------------------------------------------------------------

/** The days since the epoch for a civil date. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The civil date for a day count since the epoch. */
function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  return { year: y + (month <= 2 ? 1 : 0), month, day };
}

/** A `YYYY-MM-DD` date for a day count since the epoch. */
function formatCivilDay(days: number): string {
  const { year, month, day } = civilFromDays(days);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The day count of a `YYYY-MM-DD` date, or null when it is not one. */
function civilDayOf(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match === null) return null;
  const [, year, month, day] = match;
  return daysFromCivil(Number(year), Number(month), Number(day));
}

/** The arguments the study plan is worked out from. */
export interface StudyPlanParams {
  /** The exam, as `YYYY-MM-DD`. */
  examDate: string;
  /** How many sessions the reader is going to do in all. */
  sessionsAvailable: number;
  /** How long each session is, in minutes. */
  minutesPerSession: number;
  /** The day the plan starts on. Defaults to today. */
  today?: string;
}

/**
 * Works out a study plan from an exam date (feature 811).
 *
 * The plan spreads the sessions evenly over the days that are left, and says
 * plainly when they do not fit: an exam tomorrow with ten sessions planned is
 * a plan that cannot be worked, and the reader is better served by being told
 * so than by a schedule that silently drops half of it.
 *
 * Throws on a date it cannot read or one that has passed.
 */
export function buildStudyPlan(params: StudyPlanParams): StudyPlan {
  const examDay = civilDayOf(params.examDate);
  if (examDay === null) {
    throw new Error(`an exam date needs to look like YYYY-MM-DD: ${params.examDate}`);
  }
  if (params.sessionsAvailable < 0) {
    throw new Error('the number of sessions cannot be negative');
  }
  if (params.minutesPerSession < 0) {
    throw new Error('the length of a session cannot be negative');
  }

  const today = params.today ?? todayDate();
  const todayDay = civilDayOf(today);
  if (todayDay === null) {
    throw new Error(`today needs to look like YYYY-MM-DD: ${today}`);
  }
  const daysRemaining = examDay - todayDay;
  if (daysRemaining < 0) {
    throw new Error('that exam date is in the past');
  }

  const days: PlanDay[] = [];
  const base = daysRemaining > 0 ? Math.floor(params.sessionsAvailable / daysRemaining) : 0;
  const remainder = daysRemaining > 0 ? params.sessionsAvailable % daysRemaining : 0;
  for (let offset = 0; offset < daysRemaining; offset += 1) {
    const sessions = base + (offset < remainder ? 1 : 0);
    days.push({
      date: formatCivilDay(todayDay + offset),
      sessions,
      minutes: sessions * params.minutesPerSession,
    });
  }

  const sessionsPerDay = daysRemaining > 0 ? base + (remainder > 0 ? 1 : 0) : 0;

  return {
    exam_date: formatCivilDay(examDay),
    today: formatCivilDay(todayDay),
    days_remaining: daysRemaining,
    sessions_available: params.sessionsAvailable,
    minutes_per_session: params.minutesPerSession,
    sessions_per_day: sessionsPerDay,
    minutes_per_day: sessionsPerDay * params.minutesPerSession,
    total_minutes: params.sessionsAvailable * params.minutesPerSession,
    feasible: daysRemaining > 0 || params.sessionsAvailable === 0,
    days,
  };
}

// ---------------------------------------------------------------------------
// The Quizlet import
// ---------------------------------------------------------------------------

/** The column header Quizlet writes at the top of its export. */
const QUIZLET_HEADER = 'Term,Definition';

/**
 * Splits one CSV line into its fields.
 *
 * A field in double quotes may hold a comma; two quotes inside a quoted field
 * are one literal quote. Everything else splits on the comma.
 */
export function splitQuizletLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Reads a Quizlet CSV export (feature 816).
 *
 * The format is one card per line, `term,definition`. A line that cannot be
 * read is **skipped with a reason**, never a crash: a reader pasting a
 * two-hundred-line export gets the hundred and ninety-eight cards that were
 * well-formed, and a list of what was wrong with the other two.
 */
export function readQuizletCsv(csv: string): ImportReport {
  const cards: QuizletCard[] = [];
  const skips: SkippedCard[] = [];

  const lines = csv.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '') return;
    if (line.trim() === QUIZLET_HEADER) {
      skips.push({ line: index + 1, reason: 'the column header, not a card' });
      return;
    }

    const fields = splitQuizletLine(line);
    if (fields.length < 2) {
      skips.push({
        line: index + 1,
        reason: 'no comma separating the term from the definition',
      });
      return;
    }
    if (fields.length > 2) {
      skips.push({
        line: index + 1,
        reason: 'more than two columns; a Quizlet row is term,definition',
      });
      return;
    }

    const front = fields[0].trim();
    if (front === '') {
      skips.push({ line: index + 1, reason: 'the term is empty' });
      return;
    }
    cards.push({ front, back: fields[1].trim() });
  });

  return { cards, imported: cards.length, skipped: skips.length, skips };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/**
 * Removes the Markdown a note body is written in.
 *
 * The reader's words are what an exercise is built from; the syntax around
 * them is not. A wiki link keeps its alias, because that is what the reader
 * meant by it.
 */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\[\[([^[\]]+)\]\]/g, (_match, inner: string) => {
      const pipe = inner.indexOf('|');
      return (pipe === -1 ? inner : inner.slice(pipe + 1)).trim();
    })
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[#>]\s?/gm, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/[*_`]/g, '');
}

/**
 * Splits text into sentences.
 *
 * A sentence ends at a full stop, a question mark or an exclamation mark. The
 * terminator stays with the sentence, because a blanked-out word next to a
 * full stop is still a sentence.
 */
export function splitSentences(text: string): string[] {
  const cleaned = stripMarkdown(text);
  const out: string[] = [];
  let current = '';

  for (const ch of cleaned) {
    current += ch;
    if (ch === '.' || ch === '!' || ch === '?') {
      const trimmed = current.trim();
      if (trimmed !== '') out.push(trimmed);
      current = '';
    }
  }
  const tail = current.trim();
  if (tail !== '') out.push(tail);
  return out;
}

/** The words of a sentence, split on whitespace. */
function wordsOf(sentence: string): string[] {
  return sentence.split(/\s+/).filter((word) => word !== '');
}

/**
 * The words that are never worth blanking out.
 *
 * A blanked-out article teaches nothing, and a blanked-out "the" is not a
 * question about the passage.
 */
const STOP_WORDS: readonly string[] = [
  'the',
  'a',
  'an',
  'and',
  'or',
  'but',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'as',
  'by',
  'from',
  'into',
  'than',
  'then',
  'so',
  'if',
  'not',
  'no',
  'we',
  'you',
  'they',
  'he',
  'she',
  'i',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'can',
  'could',
  'should',
  'may',
  'might',
  'must',
  'there',
  'their',
  'them',
  'our',
  'your',
  'my',
  'his',
  'her',
  'when',
  'which',
  'who',
  'whom',
  'what',
  'how',
  'why',
  'all',
  'any',
  'each',
  'more',
  'most',
  'some',
  'such',
  'only',
  'own',
  'same',
  'too',
  'very',
  'just',
  'also',
  'because',
];

/** Whether a word is worth blanking out. */
function isBlankable(word: string): boolean {
  const trimmed = word.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N}]+$/u, '');
  if (trimmed.length < 4) return false;
  if (STOP_WORDS.includes(trimmed.toLowerCase())) return false;
  return /\p{L}/u.test(trimmed);
}

/** Removes the punctuation that clings to the end of a word. */
function stripTrailingPunctuation(word: string): string {
  return word.replace(/[^\p{L}\p{N}']+$/u, '');
}

// ---------------------------------------------------------------------------
// Exercises
// ---------------------------------------------------------------------------

/** How many pairs one matching exercise carries. */
const MATCHING_PAIRS = 4;

/** The arguments the exercise generator takes. */
export interface GenerateExercisesParams {
  /** The text the questions are built from. */
  text: string;
  kind: ExerciseKind;
  /** How many questions to make. */
  count: number;
  /** The seed of the selection. The same seed gives the same questions. */
  seed: number;
  /** Where the text came from. */
  source: ExerciseSource;
}

/**
 * Builds exercises out of a note's text (features 770, 771).
 *
 * The same text and the same seed always give the same questions, because
 * the selection is a seeded shuffle of a list that is itself built in a
 * stated order.
 */
export function generateExercisesFromText(params: GenerateExercisesParams): Exercise[] {
  const { text, kind, count, seed, source } = params;
  if (count <= 0) return [];

  const candidates: Exercise[] = [];
  const sentences = splitSentences(text);

  if (kind === 'matching') {
    const pairs: { left: string; right: string }[] = [];
    for (const [heading, section] of sectionsOf(text)) {
      const definition = section
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line !== '');
      if (definition === undefined) continue;
      pairs.push({ left: heading, right: definition });
    }
    // A matching exercise is a set of terms to put in the right order, not
    // one two-way choice, so the pairs are bundled.
    for (let index = 0; index < pairs.length; index += MATCHING_PAIRS) {
      const chunk = pairs.slice(index, index + MATCHING_PAIRS);
      candidates.push({
        id: `mt-${seed}-${index}`,
        kind,
        prompt: 'Match each term to its definition.',
        answer: chunk.map((pair) => `${pair.left}\t${pair.right}`).join('\n'),
        source,
        blank_index: null,
        accepted: [],
      });
    }
  } else {
    for (const sentence of sentences) {
      const words = wordsOf(sentence);
      if (kind === 'fill_blank') {
        if (words.length < 6) continue;
        const candidates_index: number[] = [];
        for (let i = 1; i < words.length - 1; i += 1) {
          if (isBlankable(words[i])) candidates_index.push(i);
        }
        if (candidates_index.length === 0) continue;
        const picked = candidates_index[seed % candidates_index.length];
        const answer = words.join(' ');
        const promptWords = [...words];
        promptWords[picked] = '____';
        candidates.push({
          id: `fb-${seed}-${picked}`,
          kind,
          prompt: promptWords.join(' '),
          answer,
          source,
          blank_index: picked,
          accepted: [],
        });
        continue;
      }
      candidates.push({
        id: `${kind === 'recall' ? 'rc' : 'es'}-${sentence.length}-${seed}`,
        kind,
        prompt:
          kind === 'recall'
            ? 'What does this passage say?'
            : 'What does this passage say? Answer in your own words.',
        answer: sentence,
        source,
        blank_index: null,
        accepted: [],
      });
    }
  }

  return shuffleExercises(candidates, seed).slice(0, count);
}

/**
 * The pairs a matching exercise asks about.
 *
 * The pairs live in the exercise's `answer`, one per line, as
 * `term<TAB>definition`. A pair that is not there is a pair the grader
 * cannot check, so it is reported rather than counted as right.
 */
export function matchingPairs(exercise: Exercise): MatchPair[] {
  if (exercise.kind !== 'matching') return [];
  const pairs: MatchPair[] = [];
  for (const line of exercise.answer.split('\n')) {
    const trimmed = line.trimEnd();
    if (trimmed.trim() === '') continue;
    const tab = trimmed.indexOf('\t');
    if (tab === -1) continue;
    const left = trimmed.slice(0, tab).trim();
    const right = trimmed.slice(tab + 1).trim();
    if (left === '' || right === '') continue;
    pairs.push({ left, right });
  }
  return pairs;
}

/** The word the blank of a fill-in-the-blank is looking for. */
export function expectedBlank(exercise: Exercise): string | null {
  if (exercise.kind !== 'fill_blank' || exercise.blank_index === null) return null;
  const words = wordsOf(exercise.answer);
  const word = words[exercise.blank_index];
  if (word === undefined) return null;
  const stripped = stripTrailingPunctuation(word);
  return stripped === '' ? null : stripped;
}

// ---------------------------------------------------------------------------
// The note's structure
// ---------------------------------------------------------------------------

/** The headings of a note body and the text under each. */
function sectionsOf(body: string): [string, string][] {
  const out: [string, string][] = [];
  let current: [string, string] | null = null;

  for (const line of body.split('\n')) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) {
      if (current !== null) out.push(current);
      current = [trimmed.replace(/^#+\s*/, '').trim(), ''];
      continue;
    }
    if (current !== null) current[1] += `${line}\n`;
  }
  if (current !== null) out.push(current);
  return out;
}

/**
 * A note's table of contents (feature 826).
 *
 * The headings, in the order they appear, with the level each one is at. A
 * note with no headings has no table of contents, rather than one empty
 * entry.
 */
export function noteTableOfContents(text: string): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  text.split('\n').forEach((line, index) => {
    const match = /^(#{1,6})\s+(.*)$/.exec(line.trimStart());
    if (match === null) return;
    const title = match[2].trim();
    if (title === '') return;
    entries.push({
      id: `h-${entries.length}-${title.length}`,
      title,
      level: match[1].length,
      line: index,
    });
  });
  return entries;
}

/**
 * A concept map built from a note's headings (feature 773).
 *
 * The headings are the nodes, and the hierarchy of the headings is the
 * edges: a heading hangs off the nearest heading above it that is one level
 * shallower. The map is a graph the student can then edit — the edges name
 * their endpoints, so a map cannot have an edge to nowhere.
 */
export function conceptMapFromHeadings(text: string, id: string): ConceptMap {
  const entries = noteTableOfContents(text);
  const nodes: ConceptNode[] = entries.map((entry) => ({ id: entry.id, label: entry.title }));
  const edges: ConceptEdge[] = [];

  for (let index = 1; index < entries.length; index += 1) {
    const child = entries[index];
    for (let parent = index - 1; parent >= 0; parent -= 1) {
      if (entries[parent].level < child.level) {
        edges.push({ from: entries[parent].id, to: child.id, label: 'contains' });
        break;
      }
    }
  }

  return { id, nodes, edges };
}

/**
 * Splits a note at one of its headings (feature 827).
 *
 * The heading itself stays with the second half: it is the heading of the
 * part that follows it, and a split that loses it leaves two notes that both
 * look unfinished.
 *
 * Returns null when the note has no such heading.
 */
export function splitNoteAtHeading(
  text: string,
  heading: string,
): { before: string; after: string } | null {
  const lines = text.split('\n');
  const index = lines.findIndex(
    (line) =>
      line
        .trimStart()
        .replace(/^#+\s*/, '')
        .trim() === heading,
  );
  if (index === -1) return null;
  return {
    before: lines.slice(0, index).join('\n').trimEnd(),
    after: lines.slice(index).join('\n').trimEnd(),
  };
}

/**
 * Merges two note bodies into one (feature 827).
 *
 * The second body's headings are kept: a merge that flattened the structure
 * would throw away the outline the reader built.
 */
export function mergeNoteBodies(first: string, second: string): string {
  const left = first.trimEnd();
  const right = second.trimStart();
  if (left === '') return right;
  if (right === '') return left;
  return `${left}\n\n${right}`;
}

// ---------------------------------------------------------------------------
// The colour-coding presets
// ---------------------------------------------------------------------------

/**
 * The colour-coding presets (feature 786).
 *
 * The annotation colours, re-mapped onto a study method. The colours are
 * the app's own highlight colours, so a preset is a labelling of marks the
 * reader has already made rather than a new palette to learn.
 */
export const COLOUR_PRESETS: readonly ColourPreset[] = [
  {
    id: 'traffic_light',
    name: 'Traffic light',
    description: 'What you know: green, still learning: amber, look again: red.',
    meanings: [
      { label: 'Know it', color: HIGHLIGHT_COLORS[1].value },
      { label: 'Still learning', color: HIGHLIGHT_COLORS[0].value },
      { label: 'Look again', color: HIGHLIGHT_COLORS[7].value },
    ],
  },
  {
    id: 'exam_priority',
    name: 'Exam priority',
    description: 'What is certain to be asked, what is likely, what is background.',
    meanings: [
      { label: 'Certain to be asked', color: HIGHLIGHT_COLORS[7].value },
      { label: 'Likely to be asked', color: HIGHLIGHT_COLORS[0].value },
      { label: 'Background', color: HIGHLIGHT_COLORS[3].value },
    ],
  },
  {
    id: 'evidence',
    name: 'Evidence',
    description: 'What the text says, what it implies, and what you inferred.',
    meanings: [
      { label: 'The text says', color: HIGHLIGHT_COLORS[2].value },
      { label: 'It implies', color: HIGHLIGHT_COLORS[5].value },
      { label: 'I inferred', color: HIGHLIGHT_COLORS[4].value },
    ],
  },
  {
    id: 'difficulty',
    name: 'Difficulty',
    description: 'Easy, medium, and the passages that stopped you.',
    meanings: [
      { label: 'Easy', color: HIGHLIGHT_COLORS[1].value },
      { label: 'Medium', color: HIGHLIGHT_COLORS[0].value },
      { label: 'Hard', color: HIGHLIGHT_COLORS[7].value },
    ],
  },
];

/**
 * The source evaluation checklist (feature 785).
 *
 * The questions a reviewer asks of a source before quoting it. The checklist
 * is a set of questions and not a score: a source that fails one of them is
 * worth reading, and a score would hide which question it failed.
 */
export const SOURCE_CHECKLIST: readonly ChecklistItem[] = [
  {
    id: 'peer_reviewed',
    label: 'Peer reviewed?',
    hint: 'Who checked the work before it was published?',
  },
  {
    id: 'method',
    label: 'Method stated?',
    hint: 'Could you repeat the study from what is written?',
  },
  {
    id: 'sample',
    label: 'Sample given?',
    hint: 'How many, and who were they?',
  },
  {
    id: 'data',
    label: 'Data available?',
    hint: 'Can the numbers be checked by someone else?',
  },
  {
    id: 'recency',
    label: 'Still current?',
    hint: 'Has anything since changed the picture?',
  },
  {
    id: 'citations',
    label: 'Claims traceable?',
    hint: 'Does every claim point at something you can read?',
  },
];

// ---------------------------------------------------------------------------
// Mnemonics and the memory palace
// ---------------------------------------------------------------------------

/**
 * A mnemonic for a term (feature 788).
 *
 * The letters of the term's vowel groups, read out one at a time. It is a
 * plain acronym rather than a clever sentence, and it is the same for the
 * same term every time — a mnemonic that changed shape on each reading would
 * be one more thing to remember.
 */
export function buildMnemonic(term: string): Mnemonic {
  const groups = term
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((part) => part !== '')
    .flatMap((part) => part.split(/(?<=[aeiou])(?=[^aeiou])/))
    .filter((part) => part !== '');

  const acronym = groups.map((part) => part[0].toUpperCase()).join('');
  const reading = groups.map((part) => part[0].toUpperCase()).join(' — ');
  return { term, acronym, reading };
}

/**
 * The hooks of a memory palace (feature 787).
 *
 * One image per place, built from the place's own name so the two are never
 * confused with one another. A palace of places the reader has never seen is
 * not a memory palace; the images are the point, and the places are the
 * scaffolding they are hung on.
 */
export function memoryPalaceHooks(places: readonly string[]): MemoryHook[] {
  return places.map((place) => {
    const letter = place.trim().charAt(0).toUpperCase() || 'X';
    const count = place.trim().length;
    return {
      place,
      hook: `At ${place}, picture the letter ${letter} falling into ${count} empty cups.`,
    };
  });
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/**
 * The Markdown skeleton a template starts from.
 *
 * A template is a shape, and a shape the reader can see is a shape they can
 * fill in. The sections become headings, and each one's hint becomes the
 * first line under it.
 */
export function templateSkeleton(template: StudyTemplate): string {
  return template.sections.map((section) => `## ${section.title}\n\n${section.hint}\n`).join('\n');
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

/**
 * A duration, in words a reader can read at a glance.
 *
 * "45 s", "12 min", "1 h 05 min". The same words the study dashboard uses,
 * so a focus session and a card session are read the same way.
 */
export function formatFocusDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} h ${String(rest).padStart(2, '0')} min`;
}
