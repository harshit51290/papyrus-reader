/**
 * The study-dashboard store.
 *
 * One store for the whole panel: what is due, the streak, the heatmap, the
 * weak areas, the mastery estimates, the goals, the weekly report and the
 * sessions. They are one reader-facing surface and eight separate round trips
 * would make it load eight times over.
 *
 * The shape follows `useDictionary`: a store holding loaded data, `isLoading`,
 * `error`, an `isBrowserOnly` flag, and explicit actions that call the API
 * layer. The API wrappers in `@/lib/studyApi` carry the boundary validation;
 * this store carries only session state and never touches `invoke`.
 */

import { create } from 'zustand';
import {
  studyDueToday,
  studyExportData,
  studyGoalProgress,
  studyHeatmap,
  studyListSessions,
  studyMasteryEstimate,
  studyRecordSession,
  studySetGoal,
  studyStreak,
  studyWeakAreas,
  studyWeeklyReport,
} from '@/lib/studyApi';
import { isTauri } from '@/lib/api';
import type {
  DueSummary,
  GoalPeriod,
  GoalProgress,
  HeatmapCells,
  MasteryEstimate,
  SessionParams,
  Streak,
  StudySession,
  WeeklyReport,
  WeakArea,
} from '@/lib/study';

/** The heatmap window: twelve weeks of days. */
export const HEATMAP_DAYS = 84;

/** How many weeks the heatmap grid draws. */
export const HEATMAP_WEEKS = 12;

/** How many weak areas the dashboard lists. */
export const WEAK_AREA_LIMIT = 8;

/** How many sessions the dashboard lists. */
export const SESSION_LIMIT = 20;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function noGoal(): GoalProgress {
  return { state: 'no_goal' };
}

export interface StudyDashboardState {
  /** What is due now and what is due today, broken down per deck. */
  due: DueSummary | null;
  /** The reader's study streak. */
  streak: Streak | null;
  /** The per-day review counts, keyed by `YYYY-MM-DD`. */
  heatmap: HeatmapCells;
  /** The cards the reader is struggling with. */
  weakAreas: WeakArea[];
  /** The mastery estimate for each deck, keyed by deck id. */
  mastery: Record<string, MasteryEstimate>;
  /** How far the reader has got towards each period's goal. */
  goals: Record<GoalPeriod, GoalProgress>;
  /** The reader's last seven days. */
  weekly: WeeklyReport | null;
  /** The reader's sessions, newest first. */
  sessions: StudySession[];
  isLoading: boolean;
  error: string | null;
  isBrowserOnly: boolean;

  /**
   * Loads everything the dashboard shows.
   *
   * Guards against a stale response overwriting a newer one. A reader
   * clicking two decks quickly fires two loads; whichever resolved last
   * would win without this, and the panel would show the first deck's
   * backlog under the second deck's name. A monotonically increasing request
   * token is bumped on every call, and only a response whose token is still
   * the latest is applied.
   */
  loadAll: () => Promise<void>;
  /** Sets the goal for a period and refreshes that period's progress. */
  setGoal: (params: {
    period: GoalPeriod;
    targetCards: number;
    targetMinutes: number;
  }) => Promise<void>;
  /** Records a study session and refreshes the dashboard. */
  recordSession: (params: SessionParams) => Promise<void>;
  /** The reader's study data as one JSON document. */
  exportData: () => Promise<string>;
}

/**
 * The latest load's request token.
 *
 * Module-level rather than in the store: it is a guard against races, not
 * state the UI renders, and keeping it out of the store avoids a re-render
 * per load.
 */
let loadToken = 0;

export const useStudyDashboard = create<StudyDashboardState>()((set, get) => ({
  due: null,
  streak: null,
  heatmap: {},
  weakAreas: [],
  mastery: {},
  goals: {
    daily: noGoal(),
    weekly: noGoal(),
    monthly: noGoal(),
  },
  weekly: null,
  sessions: [],
  isLoading: false,
  error: null,
  isBrowserOnly: !isTauri(),

  loadAll: async () => {
    const token = ++loadToken;
    set({ isLoading: true, error: null });
    try {
      const [due, streak, heatmap, weakAreas, weekly, sessions, daily, weekGoal, monthly] =
        await Promise.all([
          studyDueToday({}),
          studyStreak(),
          studyHeatmap({ days: HEATMAP_DAYS }),
          studyWeakAreas({ limit: WEAK_AREA_LIMIT }),
          studyWeeklyReport(),
          studyListSessions({ limit: SESSION_LIMIT }),
          studyGoalProgress({ period: 'daily' }),
          studyGoalProgress({ period: 'weekly' }),
          studyGoalProgress({ period: 'monthly' }),
        ]);

      // A newer load has started; this response is stale and is dropped
      // rather than queued.
      if (token !== loadToken) return;

      // The mastery estimate is per deck, and the deck list only arrives with
      // the due summary, so it is a second round. The token is checked again
      // because a newer load may have started while it was in flight.
      const estimates = await Promise.all(
        due.decks.map((deck) => studyMasteryEstimate({ deckId: deck.deck_id })),
      );
      if (token !== loadToken) return;

      const mastery: Record<string, MasteryEstimate> = {};
      for (const estimate of estimates) {
        mastery[estimate.deck_id] = estimate;
      }

      set({
        due,
        streak,
        heatmap,
        weakAreas,
        mastery,
        goals: { daily, weekly: weekGoal, monthly },
        weekly,
        sessions,
        isLoading: false,
      });
    } catch (e) {
      if (token === loadToken) {
        set({ error: message(e), isLoading: false });
      }
    }
  },

  setGoal: async (params) => {
    try {
      await studySetGoal(params);
      const progress = await studyGoalProgress({ period: params.period });
      set((state) => ({
        goals: { ...state.goals, [params.period]: progress },
        error: null,
      }));
    } catch (e) {
      set({ error: message(e) });
    }
  },

  recordSession: async (params) => {
    try {
      await studyRecordSession(params);
      // The dashboard is the reader's record of what they did; a session that
      // is not reflected here is a session that did not happen.
      await get().loadAll();
    } catch (e) {
      set({ error: message(e) });
    }
  },

  exportData: async () => {
    try {
      return await studyExportData();
    } catch (e) {
      set({ error: message(e) });
      return '';
    }
  },
}));
