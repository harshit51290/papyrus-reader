/**
 * Typed wrappers over the study-tools command surface.
 *
 * The same three rules hold here as in `studyApi.ts`, and each one exists
 * because the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ documentIds, count }` as two positionals is one
 *    reordering away from building a paper out of the wrong documents.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload past
 *    the only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them. The pure tools — the calendar
 *    writer, the shuffle, the study plan, the Quizlet reader — are computed
 *    in the browser because they need no database and give the same answer
 *    either way. The ones that need the reader's own material refuse, rather
 *    than inventing questions the reader never asked for.
 */

import { invoke } from '@tauri-apps/api/core';
import {
  buildCalendarIcs,
  buildStudyPlan,
  isExerciseKind,
  readQuizletCsv,
  shuffleExercises,
  type Assessment,
  type CalendarEvent,
  type Exercise,
  type ExerciseKind,
  type ExerciseSource,
  type FocusSession,
  type GradeRequest,
  type GradeResult,
  type ImportReport,
  type MatrixRow,
  type StudyPlan,
  type StudyTemplate,
} from '@/lib/studyTools';

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** The message the browser path gives for a write it cannot perform. */
function desktopOnly(action: string): Error {
  return new Error(`study tools: ${action} needs the desktop app`);
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`study tools: ${field} must be ${expected}`);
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

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function parseSection(raw: unknown, field: string): StudyTemplate['sections'][number] {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    id: str(raw.id, `${field}.id`),
    title: str(raw.title, `${field}.title`),
    hint: str(raw.hint, `${field}.hint`),
  };
}

function parseTemplate(raw: unknown): StudyTemplate {
  if (!isRecord(raw)) fail('template', 'an object');
  return {
    id: str(raw.id, 'template.id'),
    name: str(raw.name, 'template.name'),
    sections: arr(raw.sections, 'template.sections').map((section, index) =>
      parseSection(section, `template.sections[${index}]`),
    ),
  };
}

function parseSource(raw: unknown): ExerciseSource {
  if (!isRecord(raw)) fail('exercise.source', 'an object');
  const scope = str(raw.scope, 'exercise.source.scope');
  switch (scope) {
    case 'highlights':
      return {
        scope: 'highlights',
        document_id: str(raw.document_id, 'exercise.source.document_id'),
        page_number: optNum(raw.page_number, 'exercise.source.page_number'),
        label: str(raw.label, 'exercise.source.label'),
      };
    case 'note':
      return {
        scope: 'note',
        note_id: str(raw.note_id, 'exercise.source.note_id'),
        label: str(raw.label, 'exercise.source.label'),
      };
    case 'saved_words':
      return {
        scope: 'saved_words',
        document_id: optStr(raw.document_id, 'exercise.source.document_id'),
        label: str(raw.label, 'exercise.source.label'),
      };
    default:
      return fail('exercise.source.scope', 'one of highlights, note or saved_words');
  }
}

function parseExercise(raw: unknown): Exercise {
  if (!isRecord(raw)) fail('exercise', 'an object');
  const kind = str(raw.kind, 'exercise.kind');
  if (!isExerciseKind(kind)) fail('exercise.kind', 'one of fill_blank, matching, recall or essay');
  return {
    id: str(raw.id, 'exercise.id'),
    kind,
    prompt: str(raw.prompt, 'exercise.prompt'),
    answer: str(raw.answer, 'exercise.answer'),
    source: parseSource(raw.source),
    blank_index: optNum(raw.blank_index, 'exercise.blank_index'),
    accepted: arr(raw.accepted ?? [], 'exercise.accepted').map((word, index) =>
      str(word, `exercise.accepted[${index}]`),
    ),
  };
}

function parseFocusSession(raw: unknown): FocusSession {
  if (!isRecord(raw)) fail('focus session', 'an object');
  return {
    id: str(raw.id, 'focusSession.id'),
    started_at: str(raw.started_at, 'focusSession.started_at'),
    ended_at: optStr(raw.ended_at, 'focusSession.ended_at'),
    planned_minutes: num(raw.planned_minutes, 'focusSession.planned_minutes'),
    focused_seconds: num(raw.focused_seconds, 'focusSession.focused_seconds'),
    interrupted: bool(raw.interrupted, 'focusSession.interrupted'),
  };
}

function parseRubricRow(raw: unknown, field: string): Assessment['rubric'][number] {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    criterion: str(raw.criterion, `${field}.criterion`),
    points: num(raw.points, `${field}.points`),
  };
}

function parseAssessment(raw: unknown): Assessment {
  if (!isRecord(raw)) fail('assessment', 'an object');
  return {
    id: str(raw.id, 'assessment.id'),
    title: str(raw.title, 'assessment.title'),
    exercises: arr(raw.exercises, 'assessment.exercises').map(parseExercise),
    rubric: arr(raw.rubric, 'assessment.rubric').map((row, index) =>
      parseRubricRow(row, `assessment.rubric[${index}]`),
    ),
  };
}

function parseMatrixRow(raw: unknown): MatrixRow {
  if (!isRecord(raw)) fail('matrix row', 'an object');
  return {
    document_id: str(raw.document_id, 'matrixRow.document_id'),
    title: str(raw.title, 'matrixRow.title'),
    author: str(raw.author, 'matrixRow.author'),
    year: str(raw.year, 'matrixRow.year'),
    method: str(raw.method, 'matrixRow.method'),
    key_findings: str(raw.key_findings, 'matrixRow.key_findings'),
    quality: str(raw.quality, 'matrixRow.quality'),
    notes: str(raw.notes, 'matrixRow.notes'),
  };
}

function parsePlanDay(raw: unknown, field: string): StudyPlan['days'][number] {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    date: str(raw.date, `${field}.date`),
    sessions: num(raw.sessions, `${field}.sessions`),
    minutes: num(raw.minutes, `${field}.minutes`),
  };
}

function parseStudyPlan(raw: unknown): StudyPlan {
  if (!isRecord(raw)) fail('study plan', 'an object');
  return {
    exam_date: str(raw.exam_date, 'studyPlan.exam_date'),
    today: str(raw.today, 'studyPlan.today'),
    days_remaining: num(raw.days_remaining, 'studyPlan.days_remaining'),
    sessions_available: num(raw.sessions_available, 'studyPlan.sessions_available'),
    minutes_per_session: num(raw.minutes_per_session, 'studyPlan.minutes_per_session'),
    sessions_per_day: num(raw.sessions_per_day, 'studyPlan.sessions_per_day'),
    minutes_per_day: num(raw.minutes_per_day, 'studyPlan.minutes_per_day'),
    total_minutes: num(raw.total_minutes, 'studyPlan.total_minutes'),
    feasible: bool(raw.feasible, 'studyPlan.feasible'),
    days: arr(raw.days, 'studyPlan.days').map((day, index) =>
      parsePlanDay(day, `studyPlan.days[${index}]`),
    ),
  };
}

function parseSkippedCard(raw: unknown, field: string): ImportReport['skips'][number] {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    line: num(raw.line, `${field}.line`),
    reason: str(raw.reason, `${field}.reason`),
  };
}

function parseImportReport(raw: unknown): ImportReport {
  if (!isRecord(raw)) fail('import report', 'an object');
  return {
    cards: arr(raw.cards, 'importReport.cards').map((card, index) => {
      if (!isRecord(card)) fail(`importReport.cards[${index}]`, 'an object');
      return {
        front: str(card.front, `importReport.cards[${index}].front`),
        back: str(card.back, `importReport.cards[${index}].back`),
      };
    }),
    imported: num(raw.imported, 'importReport.imported'),
    skipped: num(raw.skipped, 'importReport.skipped'),
    skips: arr(raw.skips, 'importReport.skips').map((skip, index) =>
      parseSkippedCard(skip, `importReport.skips[${index}]`),
    ),
  };
}

function parseGradeResult(raw: unknown): GradeResult {
  if (!isRecord(raw)) fail('grade result', 'an object');
  const kind = str(raw.kind, 'gradeResult.kind');
  switch (kind) {
    case 'fill_blank':
      return {
        kind: 'fill_blank',
        correct: bool(raw.correct, 'gradeResult.correct'),
        expected: str(raw.expected, 'gradeResult.expected'),
      };
    case 'matching':
      return {
        kind: 'matching',
        score: num(raw.score, 'gradeResult.score'),
        correct_pairs: num(raw.correct_pairs, 'gradeResult.correct_pairs'),
        total_pairs: num(raw.total_pairs, 'gradeResult.total_pairs'),
      };
    default:
      return fail('gradeResult.kind', 'one of fill_blank or matching');
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The shipped study templates. */
export async function studyToolsTemplates(): Promise<StudyTemplate[]> {
  if (!isTauri()) return [];
  const raw = await invoke('studytools_templates', {});
  return arr(raw, 'templates').map(parseTemplate);
}

/**
 * Generates exercises from the reader's highlights, notes or saved words.
 *
 * The browser path answers with no questions: the material lives in the
 * reader's database, and inventing questions in a preview would be a lie
 * about work the reader never did.
 */
export async function studyToolsGenerateExercises(params: {
  source: ExerciseSource;
  kind: ExerciseKind;
  count: number;
}): Promise<Exercise[]> {
  if (!isTauri()) return [];
  const raw = await invoke('studytools_generate_exercises', {
    source: params.source,
    kind: params.kind,
    count: params.count,
  });
  return arr(raw, 'exercises').map(parseExercise);
}

/** The rows of the literature review matrix for some documents. */
export async function studyToolsLiteratureMatrix(params: {
  documentIds: string[];
}): Promise<MatrixRow[]> {
  if (!isTauri()) return [];
  const raw = await invoke('studytools_literature_matrix', { document_ids: params.documentIds });
  return arr(raw, 'matrix rows').map(parseMatrixRow);
}

/** The focus log, newest first. */
export async function studyToolsFocusLog(): Promise<FocusSession[]> {
  if (!isTauri()) return [];
  const raw = await invoke('studytools_focus_log', {});
  return arr(raw, 'focus sessions').map(parseFocusSession);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Grades an answer against an exercise.
 *
 * The grader lives in the Rust core and is the only one: two graders that
 * disagreed about whether a word was right would be a bug the reader could
 * not see.
 */
export async function studyToolsGrade(params: { request: GradeRequest }): Promise<GradeResult> {
  if (!isTauri()) throw desktopOnly('grading an answer');
  const raw = await invoke('studytools_grade', { request: params.request });
  return parseGradeResult(raw);
}

/** Starts a focus session. */
export async function studyToolsFocusStart(params: {
  plannedMinutes: number;
}): Promise<FocusSession> {
  if (!isTauri()) throw desktopOnly('starting a focus session');
  const raw = await invoke('studytools_focus_start', { planned_minutes: params.plannedMinutes });
  return parseFocusSession(raw);
}

/** Finishes a focus session. */
export async function studyToolsFocusFinish(params: {
  id: string;
  focusedSeconds: number;
  interrupted: boolean;
}): Promise<FocusSession> {
  if (!isTauri()) throw desktopOnly('finishing a focus session');
  const raw = await invoke('studytools_focus_finish', {
    id: params.id,
    focused_seconds: params.focusedSeconds,
    interrupted: params.interrupted,
  });
  return parseFocusSession(raw);
}

/** Builds a practice exam from several documents. */
export async function studyToolsPracticeExam(params: {
  documentIds: string[];
  count: number;
}): Promise<Assessment> {
  if (!isTauri()) throw desktopOnly('building a practice exam');
  const raw = await invoke('studytools_practice_exam', {
    document_ids: params.documentIds,
    count: params.count,
  });
  return parseAssessment(raw);
}

// ---------------------------------------------------------------------------
// The pure tools
//
// These need no database, so the browser answers them the same way the
// desktop does. The maths is the same maths, and a preview that disagreed
// with the app would be worse than no preview.
// ---------------------------------------------------------------------------

/** Works out a study plan from an exam date. */
export async function studyToolsStudyPlan(params: {
  examDate: string;
  sessionsAvailable: number;
  minutesPerSession: number;
}): Promise<StudyPlan> {
  if (!isTauri()) {
    return buildStudyPlan({
      examDate: params.examDate,
      sessionsAvailable: params.sessionsAvailable,
      minutesPerSession: params.minutesPerSession,
    });
  }
  const raw = await invoke('studytools_study_plan', {
    exam_date: params.examDate,
    sessions_available: params.sessionsAvailable,
    minutes_per_session: params.minutesPerSession,
  });
  return parseStudyPlan(raw);
}

/** Reads a Quizlet CSV export. */
export async function studyToolsQuizletImport(params: { csv: string }): Promise<ImportReport> {
  if (!isTauri()) return readQuizletCsv(params.csv);
  const raw = await invoke('studytools_quizlet_import', { csv: params.csv });
  return parseImportReport(raw);
}

/** Writes calendar events as an iCalendar file. */
export async function studyToolsCalendarIcs(params: { events: CalendarEvent[] }): Promise<string> {
  if (!isTauri()) return buildCalendarIcs(params.events);
  const raw = await invoke('studytools_calendar_ics', { events: params.events });
  return str(raw, 'calendar');
}

/** Shuffles exercise identifiers with a seed. */
export async function studyToolsShuffle(params: {
  exerciseIds: string[];
  seed: number;
}): Promise<string[]> {
  if (!isTauri()) return shuffleExercises(params.exerciseIds, params.seed);
  const raw = await invoke('studytools_shuffle', {
    exercise_ids: params.exerciseIds,
    seed: params.seed,
  });
  return arr(raw, 'shuffled ids').map((id, index) => str(id, `shuffled[${index}]`));
}
