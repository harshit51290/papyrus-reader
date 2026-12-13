/**
 * The study-dashboard store.
 *
 * The API layer is mocked — the wrappers' command shapes and boundary
 * validation are pinned in the API module's own business. These tests are
 * about the session state: what a load leaves behind, how a stale response
 * loses to a newer one, and what the write actions do to the state.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStudyDashboard } from '@/store/study';
import * as studyApi from '@/lib/studyApi';
import type { DueSummary } from '@/lib/study';

vi.mock('@/lib/studyApi', () => ({
  studyDueToday: vi.fn(),
  studyStreak: vi.fn(),
  studyHeatmap: vi.fn(),
  studyWeakAreas: vi.fn(),
  studyMasteryEstimate: vi.fn(),
  studyGoalProgress: vi.fn(),
  studyWeeklyReport: vi.fn(),
  studyListSessions: vi.fn(),
  studyRecordSession: vi.fn(),
  studySetGoal: vi.fn(),
  studyImportAnki: vi.fn(),
  studyExportData: vi.fn(),
}));

const mock = vi.mocked;

/** A deferred promise, for tests that control when a load resolves. */
function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function due(total: number): DueSummary {
  return {
    total_due: total,
    due_today: total,
    decks: [{ deck_id: 'deck-1', deck_name: 'German', due_now: total, due_today: total }],
  };
}

const STREAK = { current: 3, longest: 5, days: ['2026-10-21'] };
const MASTERY = {
  deck_id: 'deck-1',
  deck_name: 'German',
  total_cards: 10,
  mature_cards: 4,
  mean_interval_days: 3.5,
  mean_ease: 2.4,
  estimated_days_to_mastery: 18,
};

function seedApi() {
  mock(studyApi.studyDueToday).mockResolvedValue(due(4));
  mock(studyApi.studyStreak).mockResolvedValue(STREAK);
  mock(studyApi.studyHeatmap).mockResolvedValue({ '2026-10-21': 2 });
  mock(studyApi.studyWeakAreas).mockResolvedValue([]);
  mock(studyApi.studyMasteryEstimate).mockResolvedValue(MASTERY);
  mock(studyApi.studyGoalProgress).mockResolvedValue({ state: 'no_goal' });
  mock(studyApi.studyWeeklyReport).mockResolvedValue({
    days: [],
    cards_reviewed: 0,
    minutes_studied: 0,
    total_seconds: 0,
    sessions: 0,
    streak: STREAK,
    weakest_deck: null,
  });
  mock(studyApi.studyListSessions).mockResolvedValue([]);
  mock(studyApi.studyRecordSession).mockResolvedValue({
    id: 'session-1',
    deck_id: null,
    started_at: '2026-10-21 09:00:00',
    ended_at: '2026-10-21 09:10:00',
    cards_reviewed: 3,
    correct: 2,
    duration_seconds: 600,
  });
  mock(studyApi.studySetGoal).mockResolvedValue({
    id: 'goal-1',
    period: 'daily',
    target_cards: 20,
    target_minutes: 0,
    created_at: '2026-10-21 09:00:00',
  });
  mock(studyApi.studyExportData).mockResolvedValue('{"decks":[]}');
}

beforeEach(() => {
  vi.clearAllMocks();
  seedApi();
  useStudyDashboard.setState({
    due: null,
    streak: null,
    heatmap: {},
    weakAreas: [],
    mastery: {},
    goals: {
      daily: { state: 'no_goal' },
      weekly: { state: 'no_goal' },
      monthly: { state: 'no_goal' },
    },
    weekly: null,
    sessions: [],
    isLoading: false,
    error: null,
  });
});

describe('useStudyDashboard.loadAll', () => {
  it('fills the dashboard from the backend', async () => {
    await useStudyDashboard.getState().loadAll();

    const state = useStudyDashboard.getState();
    expect(state.due?.total_due).toBe(4);
    expect(state.streak?.current).toBe(3);
    expect(state.heatmap['2026-10-21']).toBe(2);
    expect(state.mastery['deck-1']?.estimated_days_to_mastery).toBe(18);
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('a newer load wins when the first resolves last', async () => {
    // A reader clicking two decks quickly fires two loads; the slower first
    // one must not overwrite the second's numbers when it lands.
    const first = defer<DueSummary>();
    const second = defer<DueSummary>();
    let calls = 0;
    mock(studyApi.studyDueToday).mockImplementation(() => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    });

    const pendingFirst = useStudyDashboard.getState().loadAll();
    const pendingSecond = useStudyDashboard.getState().loadAll();

    second.resolve(due(2));
    await pendingSecond;
    expect(useStudyDashboard.getState().due?.total_due).toBe(2);

    // The stale first load resolves and must lose.
    first.resolve(due(99));
    await pendingFirst;
    expect(useStudyDashboard.getState().due?.total_due).toBe(2);
  });

  it('a failing load sets the error and stops the spinner', async () => {
    mock(studyApi.studyStreak).mockRejectedValue(new Error('study database is locked'));
    await useStudyDashboard.getState().loadAll();

    const state = useStudyDashboard.getState();
    expect(state.error).toBe('study database is locked');
    expect(state.isLoading).toBe(false);
  });
});

describe('useStudyDashboard actions', () => {
  it('setGoal writes the goal and refreshes that period', async () => {
    mock(studyApi.studyGoalProgress).mockResolvedValue({
      state: 'not_started',
      target: 20,
      metric: 'cards',
    });
    await useStudyDashboard.getState().setGoal({
      period: 'daily',
      targetCards: 20,
      targetMinutes: 0,
    });

    expect(studyApi.studySetGoal).toHaveBeenCalledWith({
      period: 'daily',
      targetCards: 20,
      targetMinutes: 0,
    });
    expect(useStudyDashboard.getState().goals.daily).toEqual({
      state: 'not_started',
      target: 20,
      metric: 'cards',
    });
  });

  it('a failed goal write surfaces in the error rather than throwing', async () => {
    mock(studyApi.studySetGoal).mockRejectedValue(new Error('Database is locked'));
    await expect(
      useStudyDashboard.getState().setGoal({
        period: 'daily',
        targetCards: 20,
        targetMinutes: 0,
      }),
    ).resolves.toBeUndefined();
    expect(useStudyDashboard.getState().error).toMatch(/locked/);
  });

  it('recordSession writes the session and refreshes the dashboard', async () => {
    await useStudyDashboard.getState().recordSession({
      deck_id: null,
      cards_reviewed: 3,
      correct: 2,
      duration_seconds: 600,
      ended_at: '2026-10-21 09:10:00',
    });

    expect(studyApi.studyRecordSession).toHaveBeenCalledTimes(1);
    // The dashboard is the reader's record of what they did; a session that
    // is not reflected here is a session that did not happen.
    expect(studyApi.studyDueToday).toHaveBeenCalled();
    expect(useStudyDashboard.getState().due?.total_due).toBe(4);
  });

  it('exportData hands back the JSON the backend produced', async () => {
    const json = await useStudyDashboard.getState().exportData();
    expect(json).toBe('{"decks":[]}');
  });
});
