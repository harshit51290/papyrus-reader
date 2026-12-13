/**
 * The study suite's domain logic (features 762, 766, 767, 806–810, 812–815).
 *
 * The TypeScript mirror of the Rust structs in `services/study.rs`. The wire
 * shapes cross the IPC boundary in snake_case, so these types keep snake_case
 * field names rather than being renamed on arrival — a half-renamed type is
 * one refactor away from a panel that renders empty strings everywhere.
 *
 * Pure domain logic: no React and no Tauri imports. Every function here can
 * be exercised without a browser and without a database, which is why the
 * heatmap grid, the streak label and the goal ring are all decided here
 * rather than inside the component that draws them.
 *
 * Three shapes are worth stating, because each one exists to stop a specific
 * lie:
 *
 * - **A goal progress is a union, not a percentage.** `no_goal` is a state of
 *   its own: a reader with no goal has not failed a goal, and the ring must
 *   be able to say so.
 * - **A streak is a set of days.** The number alone cannot distinguish seven
 *   days in a row from seven days this month, so the days travel with it.
 * - **A heatmap cell is a count, and zero is a real value.** A day with no
 *   reviews is `0`, not missing, because the gap is the point of the grid.
 */

// ---------------------------------------------------------------------------
// Types — the wire contract, mirrored field for field
// ---------------------------------------------------------------------------

/** The period a study goal is measured over. */
export type GoalPeriod = 'daily' | 'weekly' | 'monthly';

export const GOAL_PERIODS: readonly GoalPeriod[] = ['daily', 'weekly', 'monthly'] as const;

/**
 * Whether a value from outside TypeScript is a legal goal period.
 *
 * The period crosses the IPC boundary, so an unknown string is rejected here
 * rather than defaulted: a goal stored under a period no query knows how to
 * measure would sit in the database forever, showing up in no progress read.
 */
export function isGoalPeriod(value: unknown): value is GoalPeriod {
  return typeof value === 'string' && (GOAL_PERIODS as readonly string[]).includes(value);
}

/** Which of a goal's two targets a progress number is measured against. */
export type GoalMetric = 'cards' | 'minutes';

export const GOAL_METRICS: readonly GoalMetric[] = ['cards', 'minutes'] as const;

/** Whether a value from outside TypeScript is a legal goal metric. */
export function isGoalMetric(value: unknown): value is GoalMetric {
  return typeof value === 'string' && (GOAL_METRICS as readonly string[]).includes(value);
}

/**
 * How far the reader has got towards a goal.
 *
 * A union rather than a percentage: a percentage can exceed 100 without
 * saying so, and "no goal" is not "0% of a goal". The `metric` names which of
 * the goal's two targets the numbers count, because a ring that renders
 * "12 of 20" without saying whether those are cards or minutes is not a
 * number a reader can act on.
 */
export type GoalProgress =
  | { state: 'complete'; completed: number; target: number; metric: GoalMetric }
  | { state: 'in_progress'; completed: number; target: number; metric: GoalMetric }
  | { state: 'not_started'; target: number; metric: GoalMetric }
  | { state: 'no_goal' };

/** The days the reader studied, and the streaks they make. */
export interface Streak {
  /** The run of consecutive days ending today or yesterday. */
  current: number;
  /** The longest run of consecutive days anywhere in `days`. */
  longest: number;
  /** Every day studied, ascending, as `YYYY-MM-DD`. */
  days: string[];
}

/** One deck's share of the due list. */
export interface DeckDue {
  deck_id: string;
  deck_name: string;
  /** Cards due at this instant. */
  due_now: number;
  /** Cards due by the end of today. */
  due_today: number;
}

/** What is due right now, and what is due today. */
export interface DueSummary {
  /** Cards due at this instant, across the scope. */
  total_due: number;
  /** Cards due by the end of today, across the scope. */
  due_today: number;
  /** One entry per deck in the scope, including the decks with nothing due. */
  decks: DeckDue[];
}

/** A card the reader is struggling with. */
export interface WeakArea {
  card_id: string;
  deck_id: string;
  deck_name: string;
  /** How many times the reader forgot this card after learning it. */
  lapses: number;
  /** The card's SM-2 ease factor: how easily it comes back. */
  ease: number;
  /** The card's prompt, so the reader recognises it. */
  front: string;
}

/** How long a deck still needs before every card in it is mature. */
export interface MasteryEstimate {
  deck_id: string;
  deck_name: string;
  total_cards: number;
  /** Cards already scheduled at or beyond the mature interval. */
  mature_cards: number;
  /** The mean interval, in days, over the cards the reader has reviewed. */
  mean_interval_days: number;
  /** The mean ease (growth factor) over the cards the reader has reviewed. */
  mean_ease: number;
  /** Days until the last card in the deck is expected to mature. */
  estimated_days_to_mastery: number;
}

/** One period of study. */
export interface StudySession {
  id: string;
  /** The deck the session was for, or null for a mixed session. */
  deck_id: string | null;
  started_at: string;
  /** Null while the session is still open. */
  ended_at: string | null;
  cards_reviewed: number;
  correct: number;
  duration_seconds: number;
}

/** What to write into a session row. */
export interface SessionParams {
  /** Omit to start a new session; supply one to update the session running. */
  id?: string | null;
  deck_id?: string | null;
  cards_reviewed: number;
  correct: number;
  duration_seconds: number;
  /** The instant the session ended; omit while it is still running. */
  ended_at?: string | null;
}

/** A target the reader is working towards. */
export interface StudyGoal {
  id: string;
  period: GoalPeriod;
  /** Cards to review in the period. */
  target_cards: number;
  /** Minutes to study in the period. */
  target_minutes: number;
  created_at: string;
}

/** One day of the weekly report. */
export interface DayActivity {
  /** `YYYY-MM-DD`. */
  date: string;
  cards_reviewed: number;
  minutes_studied: number;
  sessions: number;
}

/** The deck that needs the most attention. */
export interface WeakDeck {
  deck_id: string;
  deck_name: string;
  /** Cards in the deck the reader has struggled with. */
  weak_cards: number;
  /** Cards in the deck that are due now. */
  due_now: number;
}

/** The reader's last seven days. */
export interface WeeklyReport {
  /** Seven entries, oldest first. */
  days: DayActivity[];
  cards_reviewed: number;
  minutes_studied: number;
  total_seconds: number;
  sessions: number;
  streak: Streak;
  /** The deck needing the most attention, or null when nothing is weak. */
  weakest_deck: WeakDeck | null;
}

/** One Anki line that did not become a card. */
export interface SkippedCard {
  /** The one-based line number in the file the reader pasted. */
  line: number;
  /** Why the line was skipped, in words the reader can act on. */
  reason: string;
}

/** What one Anki import produced. */
export interface ImportReport {
  deck_id: string;
  deck_name: string;
  /** Cards that landed. */
  imported: number;
  /** Lines that did not. */
  skipped: number;
  /** One entry per skipped line. */
  skips: SkippedCard[];
}

/**
 * The per-day review counts, keyed by `YYYY-MM-DD`.
 *
 * The mirror of the Rust `BTreeMap<String, u32>`, which serialises as a JSON
 * object. Every day in the window is present, including the days with no
 * reviews: a missing key and a zero are the same fact.
 */
export type HeatmapCells = Record<string, number>;

/** One cell of the heatmap grid. */
export interface HeatmapCell {
  /** `YYYY-MM-DD`. */
  date: string;
  /** Reviews made on that day. */
  count: number;
  /** The weekday column: 0 is Monday, 6 is Sunday. */
  weekday: number;
  /** The week row, counting from the top of the grid. */
  week: number;
}

// ---------------------------------------------------------------------------
// Goal progress
// ---------------------------------------------------------------------------

function assertNever(value: never): never {
  throw new Error('Unhandled goal progress: ' + String(value));
}

/**
 * How far along a goal is, as a fraction of its target.
 *
 * `null` for `no_goal`: the caller cannot render "0%" for a reader who set no
 * goal, because a reader with no goal has not failed one. The fraction is
 * clamped to `[0, 1]` — the raw counts stay available on the progress itself
 * for a panel that wants to say "25 of 20".
 */
export function goalProgressFraction(progress: GoalProgress): number | null {
  switch (progress.state) {
    case 'no_goal':
      return null;
    case 'not_started':
      return 0;
    case 'complete':
      return 1;
    case 'in_progress': {
      if (progress.target <= 0) return 0;
      const fraction = progress.completed / progress.target;
      return Math.min(1, Math.max(0, fraction));
    }
    default: {
      const _exhaustive: never = progress;
      return assertNever(_exhaustive);
    }
  }
}

/**
 * The unit a goal's numbers are counted in.
 *
 * The panel needs this to label the ring: "12 of 20 cards" and "12 of 20
 * minutes" are different statements, and neither is readable without the
 * unit.
 */
export function goalMetricLabel(metric: GoalMetric): string {
  switch (metric) {
    case 'cards':
      return 'cards';
    case 'minutes':
      return 'min';
    default: {
      const _exhaustive: never = metric;
      return assertNever(_exhaustive);
    }
  }
}

// ---------------------------------------------------------------------------
// Streak
// ---------------------------------------------------------------------------

/**
 * A human sentence for the reader's streak.
 *
 * "3-day streak" when they are on one, "No streak yet" when they are not.
 */
export function streakLabel(streak: Streak): string {
  if (streak.current <= 0) return 'No streak yet';
  return `${streak.current}-day streak`;
}

// ---------------------------------------------------------------------------
// Weak areas
// ---------------------------------------------------------------------------

/**
 * The ordering key for a weak area: lapses descending, then ease ascending,
 * then the card id.
 *
 * The lapses term is negated so the key sorts ascending into "most lapses
 * first" under the ordinary array sort. The id is the last term so the order
 * is total: the same data always produces the same list.
 */
export function weakAreaSortKey(area: WeakArea): [number, number, string] {
  return [-area.lapses, area.ease, area.card_id];
}

/** The weak areas in the order the dashboard shows them. */
export function sortWeakAreas(areas: WeakArea[]): WeakArea[] {
  return [...areas].sort((a, b) => {
    const [aLapses, aEase, aId] = weakAreaSortKey(a);
    const [bLapses, bEase, bId] = weakAreaSortKey(b);
    if (aLapses !== bLapses) return aLapses - bLapses;
    if (aEase !== bEase) return aEase - bEase;
    if (aId !== bId) return aId < bId ? -1 : 1;
    return 0;
  });
}

// ---------------------------------------------------------------------------
// Mastery
// ---------------------------------------------------------------------------

/**
 * The fraction of a deck that is already mature.
 *
 * A deck with no cards is 0 rather than `NaN`: an empty deck has nothing
 * mastered and nothing to master.
 */
export function masteryProgress(estimate: MasteryEstimate): number {
  if (estimate.total_cards <= 0) return 0;
  const fraction = estimate.mature_cards / estimate.total_cards;
  return Math.min(1, Math.max(0, fraction));
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

/**
 * A duration, in words a reader can read at a glance.
 *
 * "45 s", "12 min", "1 h 05 min". The minutes are padded so a column of
 * durations lines up.
 */
export function formatDuration(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours} h ${String(rest).padStart(2, '0')} min`;
}

// ---------------------------------------------------------------------------
// Heatmap
// ---------------------------------------------------------------------------

/**
 * The days since the epoch for a `YYYY-MM-DD` date.
 *
 * The civil-days algorithm rather than `Date`: the dates are plain calendar
 * days with no timezone, and a local-time `Date` would move a cell across the
 * grid boundary for readers east or west of UTC.
 */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The calendar date for a day count since the epoch. */
function civilFromDays(days: number): { year: number; month: number; day: number } {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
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

/** The weekday of a date: 0 is Monday, 6 is Sunday. */
function mondayIndex(days: number): number {
  // 1970-01-01 was a Thursday, which is index 3 in a Monday-first week.
  return (((days + 3) % 7) + 7) % 7;
}

/** Today's date as `YYYY-MM-DD`, in the reader's own timezone. */
export function todayDate(): string {
  const now = new Date();
  return formatCivilDay(daysFromCivil(now.getFullYear(), now.getMonth() + 1, now.getDate()));
}

/**
 * The heatmap grid: one cell per day, in week rows and weekday columns.
 *
 * The grid covers exactly `weeks` weeks, ending with the week that contains
 * `today`, and it includes the days with no activity — a reader can only see
 * the gaps if the gaps are drawn.
 *
 * `today` is an optional third argument so the grid can be laid out for a
 * fixed date in a test; it defaults to the reader's current date.
 */
export function heatmapGrid(cells: HeatmapCells, weeks: number, today?: string): HeatmapCell[] {
  const weekCount = Math.max(0, Math.floor(weeks));
  if (weekCount === 0) return [];

  const anchor = today ?? todayDate();
  const [year, month, day] = anchor.split('-').map(Number);
  const anchorDays = daysFromCivil(year, month, day);
  // The Monday of the week the anchor falls in.
  const weekStart = anchorDays - mondayIndex(anchorDays);
  // The grid starts `weeks - 1` weeks before that.
  const gridStart = weekStart - (weekCount - 1) * 7;

  const grid: HeatmapCell[] = [];
  for (let week = 0; week < weekCount; week += 1) {
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const offset = week * 7 + weekday;
      const date = formatCivilDay(gridStart + offset);
      const count = cells[date];
      grid.push({
        date,
        count: typeof count === 'number' && Number.isFinite(count) ? count : 0,
        weekday,
        week,
      });
    }
  }
  return grid;
}

/**
 * The shading level of a heatmap cell, from 0 (empty) to 4 (busiest).
 *
 * Zero is always level 0, including when the busiest cell is also zero: an
 * all-zero grid that came out all-dark would say the reader studied every
 * day of the window, which is the opposite of the truth.
 */
export function heatmapLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (!Number.isFinite(max) || max <= 0) return 0;
  const ratio = count / max;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/** The busiest day in a set of heatmap cells. */
export function heatmapMax(cells: HeatmapCells): number {
  let max = 0;
  for (const value of Object.values(cells)) {
    if (typeof value === 'number' && Number.isFinite(value) && value > max) max = value;
  }
  return max;
}

/** A readable label for one heatmap cell. */
export function heatmapCellLabel(cell: HeatmapCell): string {
  if (cell.count === 0) return `${cell.date}: no reviews`;
  return `${cell.date}: ${cell.count} review${cell.count === 1 ? '' : 's'}`;
}
