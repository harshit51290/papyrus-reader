/**
 * The study dashboard: what is due, what the reader has been doing, and how
 * long the rest will take (features 762, 766, 767, 806–810, 812–815).
 *
 * The panel a reader opens when they want to know what to do next. It answers
 * six questions in one screen: what is due today and in which deck, what
 * streak they are keeping, how the daily goal is going, where they have
 * studied over the last few weeks, which cards are in trouble, and how long
 * each deck will take to master — plus a timer for the sitting itself.
 *
 * Every number carries its unit and its period. "12" on its own is not a
 * number a reader can act on; "12 cards due today" is.
 */

import { useEffect, useMemo, useState } from 'react';
import { Flame, Minus, Play, Plus, Target, TrendingUp } from 'lucide-react';
import { useStudyDashboard, HEATMAP_WEEKS } from '@/store/study';
import {
  formatDuration,
  goalMetricLabel,
  goalProgressFraction,
  heatmapCellLabel,
  heatmapGrid,
  heatmapLevel,
  heatmapMax,
  masteryProgress,
  sortWeakAreas,
  streakLabel,
  type GoalProgress,
} from '@/lib/study';

/** The weekday column headers, Monday first. */
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** The shading of a heatmap cell, by level. Semantic tokens only. */
const LEVEL_CLASS: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-muted',
  1: 'bg-accent/10',
  2: 'bg-accent/30',
  3: 'bg-accent/50',
  4: 'bg-accent',
};

const RING_RADIUS = 30;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function assertNever(value: never): never {
  throw new Error('Unhandled goal progress: ' + String(value));
}

/** The goal's numbers as a sentence, or the reason there are none. */
function goalSentence(progress: GoalProgress): string {
  switch (progress.state) {
    case 'no_goal':
      return 'No daily goal set';
    case 'not_started':
      return `0 of ${progress.target} ${goalMetricLabel(progress.metric)} today`;
    case 'in_progress':
      return `${progress.completed} of ${progress.target} ${goalMetricLabel(
        progress.metric,
      )} today`;
    case 'complete':
      return `${progress.completed} of ${progress.target} ${goalMetricLabel(
        progress.metric,
      )} today — goal reached`;
    default: {
      const _exhaustive: never = progress;
      return assertNever(_exhaustive);
    }
  }
}

export function StudyDashboard() {
  const due = useStudyDashboard((state) => state.due);
  const streak = useStudyDashboard((state) => state.streak);
  const heatmap = useStudyDashboard((state) => state.heatmap);
  const weakAreas = useStudyDashboard((state) => state.weakAreas);
  const mastery = useStudyDashboard((state) => state.mastery);
  const goals = useStudyDashboard((state) => state.goals);
  const weekly = useStudyDashboard((state) => state.weekly);
  const sessions = useStudyDashboard((state) => state.sessions);
  const isLoading = useStudyDashboard((state) => state.isLoading);
  const error = useStudyDashboard((state) => state.error);
  const isBrowserOnly = useStudyDashboard((state) => state.isBrowserOnly);
  const loadAll = useStudyDashboard((state) => state.loadAll);
  const recordSession = useStudyDashboard((state) => state.recordSession);
  const setGoal = useStudyDashboard((state) => state.setGoal);

  const [sessionOpen, setSessionOpen] = useState(false);
  const [goalCards, setGoalCards] = useState('20');

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const dailyGoal = goals.daily;
  const ringFraction = goalProgressFraction(dailyGoal);
  const grid = useMemo(() => heatmapGrid(heatmap, HEATMAP_WEEKS), [heatmap]);
  const maxCount = useMemo(() => heatmapMax(heatmap), [heatmap]);
  const orderedWeakAreas = useMemo(() => sortWeakAreas(weakAreas), [weakAreas]);

  const handleSetGoal = () => {
    const target = Number.parseInt(goalCards, 10);
    if (!Number.isFinite(target) || target < 0) return;
    void setGoal({ period: 'daily', targetCards: target, targetMinutes: 0 });
  };

  return (
    <section
      aria-label="Study dashboard"
      className="flex flex-col gap-4 overflow-y-auto p-4 text-foreground"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Study dashboard</h2>
        <button
          type="button"
          onClick={() => void loadAll()}
          aria-label="Refresh the study dashboard"
          className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          Refresh
        </button>
      </header>

      {isBrowserOnly && (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Study history is only kept in the desktop app. These numbers are empty until you open the
          document there.
        </p>
      )}

      {error !== null && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      {isLoading && <p className="text-xs text-muted-foreground">Loading your study history...</p>}

      {/* ── The headline numbers ─────────────────────────────────────── */}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border bg-surface p-3">
          <p className="text-xs text-muted-foreground">Due today</p>
          <p className="mt-1 text-3xl font-medium">{due?.due_today ?? 0}</p>
          <p className="text-xs text-muted-foreground">cards due today</p>
          {due !== null && due.decks.length > 0 && (
            <ul className="mt-2 space-y-1">
              {due.decks.map((deck) => (
                <li key={deck.deck_id} className="flex justify-between text-xs">
                  <span className="truncate text-muted-foreground">{deck.deck_name}</span>
                  <span className="ml-2 shrink-0">
                    {deck.due_today} {deck.due_today === 1 ? 'card' : 'cards'} due today
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-border bg-surface p-3">
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Flame className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Streak
          </p>
          <p className="mt-1 text-lg font-medium">
            {streakLabel(streak ?? { current: 0, longest: 0, days: [] })}
          </p>
          <p className="text-xs text-muted-foreground">
            Longest run: {streak?.longest ?? 0} {streak?.longest === 1 ? 'day' : 'days'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {streak?.days.length ?? 0} {(streak?.days.length ?? 0) === 1 ? 'day' : 'days'} studied
            in total
          </p>
        </div>

        <div className="rounded-lg border border-border bg-surface p-3">
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Target className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Daily goal
          </p>
          <div className="mt-1 flex items-center gap-3">
            <svg
              viewBox="0 0 72 72"
              className="h-16 w-16 shrink-0"
              role="img"
              aria-label={goalSentence(dailyGoal)}
            >
              <circle
                cx="36"
                cy="36"
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="8"
                className="text-muted"
              />
              {ringFraction !== null && (
                <circle
                  cx="36"
                  cy="36"
                  r={RING_RADIUS}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="8"
                  strokeLinecap="round"
                  className="text-accent motion-safe:transition-[opacity,transform] motion-safe:duration-500"
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={RING_CIRCUMFERENCE * (1 - ringFraction)}
                  transform="rotate(-90 36 36)"
                />
              )}
            </svg>
            <p className="text-xs text-muted-foreground">{goalSentence(dailyGoal)}</p>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <label htmlFor="study-goal-cards" className="text-xs text-muted-foreground">
              Cards per day
            </label>
            <input
              id="study-goal-cards"
              type="number"
              min={0}
              value={goalCards}
              onChange={(event) => setGoalCards(event.target.value)}
              className="w-20 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            />
            <button
              type="button"
              onClick={handleSetGoal}
              className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
            >
              Set daily goal
            </button>
          </div>
        </div>
      </div>

      {/* ── The session timer ────────────────────────────────────────── */}

      <div className="rounded-lg border border-border bg-elevated p-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium">Study session</p>
          {!sessionOpen && (
            <button
              type="button"
              onClick={() => setSessionOpen(true)}
              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Start a session
            </button>
          )}
        </div>
        {sessionOpen && (
          <SessionPanel
            deckOptions={(due?.decks ?? []).map((deck) => ({
              id: deck.deck_id,
              name: deck.deck_name,
            }))}
            onCancel={() => setSessionOpen(false)}
            onFinish={async (params) => {
              await recordSession(params);
              setSessionOpen(false);
            }}
          />
        )}
      </div>

      {/* ── The heatmap ──────────────────────────────────────────────── */}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Review heatmap</p>
        <p className="text-xs text-muted-foreground">
          Reviews per day over the last {HEATMAP_WEEKS} weeks
        </p>
        <div role="group" aria-label="Review heatmap" className="mt-2 flex gap-2 overflow-x-auto">
          <div className="flex flex-col gap-1 text-[10px] text-muted-foreground">
            {WEEKDAYS.map((day) => (
              <span key={day} className="h-3 leading-3">
                {day}
              </span>
            ))}
          </div>
          <div className="flex gap-1">
            {Array.from({ length: HEATMAP_WEEKS }, (_, week) => (
              <div key={week} className="flex flex-col gap-1">
                {grid
                  .filter((cell) => cell.week === week)
                  .map((cell) => {
                    const level = heatmapLevel(cell.count, maxCount);
                    const label = heatmapCellLabel(cell);
                    return (
                      <div
                        key={cell.date}
                        role="img"
                        aria-label={label}
                        title={label}
                        data-date={cell.date}
                        data-count={cell.count}
                        className={`h-3 w-3 rounded-sm ${LEVEL_CLASS[level]}`}
                      />
                    );
                  })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── The weak areas ───────────────────────────────────────────── */}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Weak areas</p>
        {orderedWeakAreas.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            No struggling cards yet — nothing has been forgotten.
          </p>
        ) : (
          <ul className="mt-2 space-y-1">
            {orderedWeakAreas.map((area) => (
              <li key={area.card_id} className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate text-foreground">{area.front}</span>
                <span className="shrink-0 text-muted-foreground">
                  {area.lapses} {area.lapses === 1 ? 'lapse' : 'lapses'} · ease{' '}
                  {area.ease.toFixed(2)} · {area.deck_name}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── The mastery estimate, per deck ───────────────────────────── */}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <TrendingUp className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Time to mastery
        </p>
        {Object.keys(mastery).length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            No decks yet. Create a deck and its estimate appears here.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {Object.values(mastery).map((estimate) => (
              <li key={estimate.deck_id} className="text-xs">
                <div className="flex justify-between gap-2">
                  <span className="truncate text-foreground">{estimate.deck_name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    about {estimate.estimated_days_to_mastery}{' '}
                    {estimate.estimated_days_to_mastery === 1 ? 'day' : 'days'} to mastery
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-accent"
                    style={{ width: `${Math.round(masteryProgress(estimate) * 100)}%` }}
                  />
                </div>
                <p className="mt-1 text-muted-foreground">
                  {estimate.mature_cards} of {estimate.total_cards} cards mature · mean interval{' '}
                  {estimate.mean_interval_days.toFixed(1)} days
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── The week and the recent sessions ─────────────────────────── */}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Last 7 days</p>
        {weekly === null ? (
          <p className="mt-1 text-xs text-muted-foreground">No sessions recorded this week.</p>
        ) : (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              {weekly.cards_reviewed} cards reviewed · {weekly.minutes_studied} min studied ·{' '}
              {weekly.sessions} {weekly.sessions === 1 ? 'session' : 'sessions'}
            </p>
            {weekly.weakest_deck !== null && (
              <p className="mt-1 text-xs text-muted-foreground">
                Weakest deck: {weekly.weakest_deck.deck_name} — {weekly.weakest_deck.weak_cards}{' '}
                struggling {weekly.weakest_deck.weak_cards === 1 ? 'card' : 'cards'},{' '}
                {weekly.weakest_deck.due_now} due now
              </p>
            )}
          </>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Recent sessions</p>
        {sessions.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No sessions yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {sessions.slice(0, 5).map((session) => (
              <li key={session.id} className="flex justify-between gap-2 text-xs">
                <span className="truncate text-muted-foreground">{session.started_at}</span>
                <span className="shrink-0">
                  {session.cards_reviewed} cards · {formatDuration(session.duration_seconds)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface SessionPanelProps {
  deckOptions: { id: string; name: string }[];
  onCancel: () => void;
  onFinish: (params: {
    deck_id: string | null;
    cards_reviewed: number;
    correct: number;
    duration_seconds: number;
    ended_at: string;
  }) => Promise<void>;
}

/**
 * The timed session counter.
 *
 * The reader starts the timer, reviews cards in the study panel, and stops
 * the timer. The counters are the reader's own — the dashboard is not the
 * review surface, so it counts what the reader says happened rather than
 * guessing — and the session is recorded with them.
 */
function SessionPanel({ deckOptions, onCancel, onFinish }: SessionPanelProps) {
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(true);
  const [cardsReviewed, setCardsReviewed] = useState(0);
  const [correct, setCorrect] = useState(0);
  const [deckId, setDeckId] = useState('');

  useEffect(() => {
    if (!running) return;
    const handle = window.setInterval(() => {
      setElapsed((seconds) => seconds + 1);
    }, 1000);
    return () => window.clearInterval(handle);
  }, [running]);

  const finish = () => {
    setRunning(false);
    void onFinish({
      deck_id: deckId === '' ? null : deckId,
      cards_reviewed: cardsReviewed,
      correct: Math.min(correct, cardsReviewed),
      duration_seconds: elapsed,
      ended_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
    });
  };

  return (
    <div className="mt-2 flex flex-col gap-2 text-xs">
      <div className="flex items-center justify-between">
        <p className="text-muted-foreground">Elapsed</p>
        <p className="font-mono text-sm">{formatDuration(elapsed)}</p>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-muted-foreground">Cards reviewed</p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCardsReviewed((count) => Math.max(0, count - 1))}
            aria-label="One fewer card reviewed"
            className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
          <span className="w-10 text-center">{cardsReviewed}</span>
          <button
            type="button"
            onClick={() => setCardsReviewed((count) => count + 1)}
            aria-label="One more card reviewed"
            className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-muted-foreground">Correct answers</p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCorrect((count) => Math.max(0, count - 1))}
            aria-label="One fewer correct answer"
            className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
          <span className="w-10 text-center">{correct}</span>
          <button
            type="button"
            onClick={() => setCorrect((count) => count + 1)}
            aria-label="One more correct answer"
            className="rounded-md border border-border p-1 text-foreground hover:bg-muted"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label htmlFor="study-session-deck" className="text-muted-foreground">
          Deck
        </label>
        <select
          id="study-session-deck"
          value={deckId}
          onChange={(event) => setDeckId(event.target.value)}
          className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
        >
          <option value="">All decks</option>
          {deckOptions.map((deck) => (
            <option key={deck.id} value={deck.id}>
              {deck.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={finish}
          className="rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted"
        >
          Finish session
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
        >
          Discard session
        </button>
      </div>
    </div>
  );
}
