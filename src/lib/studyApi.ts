/**
 * Typed wrappers over the study-suite command surface.
 *
 * The same three rules hold here as in `dictionaryApi.ts`, and each one exists
 * because the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible. `{ deckId, limit }` as two positionals is one
 *    reordering away from showing the reader a different deck's backlog.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field. A cast would move a malformed payload past
 *    the only place in the app that is still checking.
 * 3. **The browser path resolves honestly.** `npm run dev` and the Playwright
 *    suite run with no Rust core behind them. There is no study data to
 *    report there, so the reads answer with an empty dashboard rather than
 *    invented numbers, and the writes refuse rather than pretending to have
 *    saved something.
 */

import { invoke } from '@tauri-apps/api/core';
import type {
  DueSummary,
  GoalPeriod,
  GoalProgress,
  HeatmapCells,
  ImportReport,
  MasteryEstimate,
  SessionParams,
  Streak,
  StudyGoal,
  StudySession,
  WeeklyReport,
  WeakArea,
} from '@/lib/study';
import { isGoalMetric, isGoalPeriod } from '@/lib/study';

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
  return new Error(`study: ${action} needs the desktop app`);
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`study: ${field} must be ${expected}`);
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

function optStr(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return str(value, field);
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function parseStreak(raw: unknown): Streak {
  if (!isRecord(raw)) fail('streak', 'an object');
  return {
    current: num(raw.current, 'streak.current'),
    longest: num(raw.longest, 'streak.longest'),
    days: arr(raw.days, 'streak.days').map((day, index) => str(day, `streak.days[${index}]`)),
  };
}

function parseDeckDue(raw: unknown): DueSummary['decks'][number] {
  if (!isRecord(raw)) fail('deck due', 'an object');
  return {
    deck_id: str(raw.deck_id, 'deckDue.deck_id'),
    deck_name: str(raw.deck_name, 'deckDue.deck_name'),
    due_now: num(raw.due_now, 'deckDue.due_now'),
    due_today: num(raw.due_today, 'deckDue.due_today'),
  };
}

function parseDueSummary(raw: unknown): DueSummary {
  if (!isRecord(raw)) fail('due summary', 'an object');
  return {
    total_due: num(raw.total_due, 'dueSummary.total_due'),
    due_today: num(raw.due_today, 'dueSummary.due_today'),
    decks: arr(raw.decks, 'dueSummary.decks').map(parseDeckDue),
  };
}

function parseWeakArea(raw: unknown): WeakArea {
  if (!isRecord(raw)) fail('weak area', 'an object');
  return {
    card_id: str(raw.card_id, 'weakArea.card_id'),
    deck_id: str(raw.deck_id, 'weakArea.deck_id'),
    deck_name: str(raw.deck_name, 'weakArea.deck_name'),
    lapses: num(raw.lapses, 'weakArea.lapses'),
    ease: num(raw.ease, 'weakArea.ease'),
    front: str(raw.front, 'weakArea.front'),
  };
}

function parseMasteryEstimate(raw: unknown): MasteryEstimate {
  if (!isRecord(raw)) fail('mastery estimate', 'an object');
  return {
    deck_id: str(raw.deck_id, 'mastery.deck_id'),
    deck_name: str(raw.deck_name, 'mastery.deck_name'),
    total_cards: num(raw.total_cards, 'mastery.total_cards'),
    mature_cards: num(raw.mature_cards, 'mastery.mature_cards'),
    mean_interval_days: num(raw.mean_interval_days, 'mastery.mean_interval_days'),
    mean_ease: num(raw.mean_ease, 'mastery.mean_ease'),
    estimated_days_to_mastery: num(
      raw.estimated_days_to_mastery,
      'mastery.estimated_days_to_mastery',
    ),
  };
}

function parseSession(raw: unknown): StudySession {
  if (!isRecord(raw)) fail('session', 'an object');
  return {
    id: str(raw.id, 'session.id'),
    deck_id: optStr(raw.deck_id, 'session.deck_id'),
    started_at: str(raw.started_at, 'session.started_at'),
    ended_at: optStr(raw.ended_at, 'session.ended_at'),
    cards_reviewed: num(raw.cards_reviewed, 'session.cards_reviewed'),
    correct: num(raw.correct, 'session.correct'),
    duration_seconds: num(raw.duration_seconds, 'session.duration_seconds'),
  };
}

function parseGoal(raw: unknown): StudyGoal {
  if (!isRecord(raw)) fail('goal', 'an object');
  if (!isGoalPeriod(raw.period)) fail('goal.period', 'a known period');
  return {
    id: str(raw.id, 'goal.id'),
    period: raw.period,
    target_cards: num(raw.target_cards, 'goal.target_cards'),
    target_minutes: num(raw.target_minutes, 'goal.target_minutes'),
    created_at: str(raw.created_at, 'goal.created_at'),
  };
}

/**
 * Parses one goal progress.
 *
 * The discriminant is checked before the fields, because a progress whose
 * state the app does not know is not a progress with a missing field — it is
 * a payload from a different version, and guessing its state would show the
 * reader a ring for a goal that does not exist.
 */
function parseGoalProgress(raw: unknown): GoalProgress {
  if (!isRecord(raw)) fail('goal progress', 'an object');
  const state = str(raw.state, 'goalProgress.state');
  switch (state) {
    case 'complete':
    case 'in_progress': {
      if (!isGoalMetric(raw.metric)) fail('goalProgress.metric', 'a known metric');
      return {
        state,
        completed: num(raw.completed, 'goalProgress.completed'),
        target: num(raw.target, 'goalProgress.target'),
        metric: raw.metric,
      };
    }
    case 'not_started': {
      if (!isGoalMetric(raw.metric)) fail('goalProgress.metric', 'a known metric');
      return {
        state,
        target: num(raw.target, 'goalProgress.target'),
        metric: raw.metric,
      };
    }
    case 'no_goal':
      return { state };
    default:
      return fail('goalProgress.state', 'one of complete, in_progress, not_started or no_goal');
  }
}

function parseDayActivity(raw: unknown): WeeklyReport['days'][number] {
  if (!isRecord(raw)) fail('day activity', 'an object');
  return {
    date: str(raw.date, 'dayActivity.date'),
    cards_reviewed: num(raw.cards_reviewed, 'dayActivity.cards_reviewed'),
    minutes_studied: num(raw.minutes_studied, 'dayActivity.minutes_studied'),
    sessions: num(raw.sessions, 'dayActivity.sessions'),
  };
}

function parseWeeklyReport(raw: unknown): WeeklyReport {
  if (!isRecord(raw)) fail('weekly report', 'an object');
  const weakest = raw.weakest_deck;
  return {
    days: arr(raw.days, 'weeklyReport.days').map(parseDayActivity),
    cards_reviewed: num(raw.cards_reviewed, 'weeklyReport.cards_reviewed'),
    minutes_studied: num(raw.minutes_studied, 'weeklyReport.minutes_studied'),
    total_seconds: num(raw.total_seconds, 'weeklyReport.total_seconds'),
    sessions: num(raw.sessions, 'weeklyReport.sessions'),
    streak: parseStreak(raw.streak),
    weakest_deck:
      weakest === null || weakest === undefined
        ? null
        : (() => {
            if (!isRecord(weakest)) fail('weeklyReport.weakest_deck', 'an object or null');
            return {
              deck_id: str(weakest.deck_id, 'weakDeck.deck_id'),
              deck_name: str(weakest.deck_name, 'weakDeck.deck_name'),
              weak_cards: num(weakest.weak_cards, 'weakDeck.weak_cards'),
              due_now: num(weakest.due_now, 'weakDeck.due_now'),
            };
          })(),
  };
}

function parseImportReport(raw: unknown): ImportReport {
  if (!isRecord(raw)) fail('import report', 'an object');
  return {
    deck_id: str(raw.deck_id, 'importReport.deck_id'),
    deck_name: str(raw.deck_name, 'importReport.deck_name'),
    imported: num(raw.imported, 'importReport.imported'),
    skipped: num(raw.skipped, 'importReport.skipped'),
    skips: arr(raw.skips, 'importReport.skips').map((skip, index) => {
      if (!isRecord(skip)) fail(`importReport.skips[${index}]`, 'an object');
      return {
        line: num(skip.line, `importReport.skips[${index}].line`),
        reason: str(skip.reason, `importReport.skips[${index}].reason`),
      };
    }),
  };
}

/** Parses the heatmap's day-to-count map. */
function parseHeatmapCells(raw: unknown): HeatmapCells {
  if (!isRecord(raw)) fail('heatmap', 'an object');
  const cells: HeatmapCells = {};
  for (const [day, count] of Object.entries(raw)) {
    cells[day] = num(count, `heatmap.${day}`);
  }
  return cells;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** What is due now and what is due today, broken down per deck. */
export async function studyDueToday(params: { deckId?: string | null }): Promise<DueSummary> {
  if (!isTauri()) return { total_due: 0, due_today: 0, decks: [] };
  const raw = await invoke('study_due_today', {
    deck_id: params.deckId ?? null,
  });
  return parseDueSummary(raw);
}

/** The reader's study streak. */
export async function studyStreak(): Promise<Streak> {
  if (!isTauri()) return { current: 0, longest: 0, days: [] };
  const raw = await invoke('study_streak', {});
  return parseStreak(raw);
}

/** The per-day review counts for the last `days` days. */
export async function studyHeatmap(params: { days: number }): Promise<HeatmapCells> {
  if (!isTauri()) return {};
  const raw = await invoke('study_heatmap', { days: params.days });
  return parseHeatmapCells(raw);
}

/** The cards the reader is struggling with, worst first. */
export async function studyWeakAreas(params: {
  deckId?: string | null;
  limit: number;
}): Promise<WeakArea[]> {
  if (!isTauri()) return [];
  const raw = await invoke('study_weak_areas', {
    deck_id: params.deckId ?? null,
    limit: params.limit,
  });
  return arr(raw, 'weak areas').map(parseWeakArea);
}

/** How long a deck still needs before every card in it is mature. */
export async function studyMasteryEstimate(params: { deckId: string }): Promise<MasteryEstimate> {
  if (!isTauri()) {
    return {
      deck_id: params.deckId,
      deck_name: '',
      total_cards: 0,
      mature_cards: 0,
      mean_interval_days: 0,
      mean_ease: 0,
      estimated_days_to_mastery: 0,
    };
  }
  const raw = await invoke('study_mastery_estimate', { deck_id: params.deckId });
  return parseMasteryEstimate(raw);
}

/** How far the reader has got towards a goal. */
export async function studyGoalProgress(params: { period: GoalPeriod }): Promise<GoalProgress> {
  if (!isTauri()) return { state: 'no_goal' };
  const raw = await invoke('study_goal_progress', { period: params.period });
  return parseGoalProgress(raw);
}

/** The reader's last seven days. */
export async function studyWeeklyReport(): Promise<WeeklyReport> {
  if (!isTauri()) {
    return {
      days: [],
      cards_reviewed: 0,
      minutes_studied: 0,
      total_seconds: 0,
      sessions: 0,
      streak: { current: 0, longest: 0, days: [] },
      weakest_deck: null,
    };
  }
  const raw = await invoke('study_weekly_report', {});
  return parseWeeklyReport(raw);
}

/** The reader's sessions, newest first. */
export async function studyListSessions(params: { limit: number }): Promise<StudySession[]> {
  if (!isTauri()) return [];
  const raw = await invoke('study_list_sessions', { limit: params.limit });
  return arr(raw, 'sessions').map(parseSession);
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Starts a study session, or updates the one already running. */
export async function studyRecordSession(params: SessionParams): Promise<StudySession> {
  if (!isTauri()) throw desktopOnly('recording a session');
  const raw = await invoke('study_record_session', { params });
  return parseSession(raw);
}

/** Sets the goal for a period, replacing the previous one. */
export async function studySetGoal(params: {
  period: GoalPeriod;
  targetCards: number;
  targetMinutes: number;
}): Promise<StudyGoal> {
  if (!isTauri()) throw desktopOnly('setting a goal');
  const raw = await invoke('study_set_goal', {
    period: params.period,
    target_cards: params.targetCards,
    target_minutes: params.targetMinutes,
  });
  return parseGoal(raw);
}

/** Imports an Anki TSV file and reports what landed. */
export async function studyImportAnki(params: { tsv: string }): Promise<ImportReport> {
  if (!isTauri()) throw desktopOnly('importing a deck');
  const raw = await invoke('study_import_anki', { tsv: params.tsv });
  return parseImportReport(raw);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/**
 * Everything the reader has studied, as one JSON document.
 *
 * The browser path answers with an empty document of the same shape rather
 * than refusing: the reader asked what study data exists, and in a browser
 * preview the honest answer is "none", in a form that can still be opened.
 */
export async function studyExportData(): Promise<string> {
  if (!isTauri()) {
    return JSON.stringify(
      {
        version: 1,
        exported_at: new Date().toISOString(),
        decks: [],
        cards: [],
        reviews: [],
        sessions: [],
      },
      null,
      2,
    );
  }
  const raw = await invoke('study_export_data', {});
  return str(raw, 'export');
}
