/**
 * The study dashboard panel.
 *
 * The API layer is mocked — the wrappers' command shapes and boundary
 * validation are the API module's business. These tests are about what the
 * reader sees: the due count with its unit, the streak, the goal ring, the
 * heatmap cells, the weak areas, the mastery estimate, and the session timer.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StudyDashboard } from '@/components/StudyDashboard';
import { useStudyDashboard } from '@/store/study';
import * as studyApi from '@/lib/studyApi';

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

const DUE = {
  total_due: 12,
  due_today: 12,
  decks: [{ deck_id: 'deck-1', deck_name: 'German', due_now: 12, due_today: 12 }],
};

const STREAK = { current: 3, longest: 5, days: ['2026-10-19', '2026-10-20', '2026-10-21'] };

const WEAK_AREAS = [
  {
    card_id: 'card-1',
    deck_id: 'deck-1',
    deck_name: 'German',
    lapses: 2,
    ease: 1.7,
    front: 'Haus',
  },
];

const MASTERY = {
  deck_id: 'deck-1',
  deck_name: 'German',
  total_cards: 10,
  mature_cards: 4,
  mean_interval_days: 3.5,
  mean_ease: 2.4,
  estimated_days_to_mastery: 18,
};

const WEEKLY = {
  days: [],
  cards_reviewed: 42,
  minutes_studied: 87,
  total_seconds: 5220,
  sessions: 3,
  streak: STREAK,
  weakest_deck: { deck_id: 'deck-1', deck_name: 'German', weak_cards: 2, due_now: 12 },
};

function seedApi() {
  mock(studyApi.studyDueToday).mockResolvedValue(DUE);
  mock(studyApi.studyStreak).mockResolvedValue(STREAK);
  mock(studyApi.studyHeatmap).mockResolvedValue({ '2026-10-20': 4 });
  mock(studyApi.studyWeakAreas).mockResolvedValue(WEAK_AREAS);
  mock(studyApi.studyMasteryEstimate).mockResolvedValue(MASTERY);
  mock(studyApi.studyGoalProgress).mockResolvedValue({
    state: 'in_progress',
    completed: 6,
    target: 20,
    metric: 'cards',
  });
  mock(studyApi.studyWeeklyReport).mockResolvedValue(WEEKLY);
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
}

beforeEach(() => {
  vi.clearAllMocks();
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
  seedApi();
});

describe('StudyDashboard', () => {
  it('shows how many cards are due today, and in which deck', async () => {
    render(<StudyDashboard />);

    expect(await screen.findByText('cards due today')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('12 cards due today')).toBeInTheDocument();
    // The deck name shows in the breakdown, in the weak areas and in the
    // mastery list, so it is counted rather than asserted to be unique.
    expect(screen.getAllByText('German').length).toBeGreaterThan(0);
  });

  it('shows the streak with its unit and its period', async () => {
    render(<StudyDashboard />);

    expect(await screen.findByText('3-day streak')).toBeInTheDocument();
    expect(screen.getByText('Longest run: 5 days')).toBeInTheDocument();
  });

  it('shows the daily goal as a sentence with its unit', async () => {
    render(<StudyDashboard />);

    expect(await screen.findByText('6 of 20 cards today')).toBeInTheDocument();
  });

  it('says so when the reader has set no goal, rather than showing zero percent', async () => {
    mock(studyApi.studyGoalProgress).mockResolvedValue({ state: 'no_goal' });
    render(<StudyDashboard />);

    expect(await screen.findByText('No daily goal set')).toBeInTheDocument();
  });

  it('draws a heatmap cell for every day of the window, including the quiet ones', async () => {
    render(<StudyDashboard />);

    const heatmap = await screen.findByRole('group', { name: 'Review heatmap' });
    const cells = within(heatmap).getAllByRole('img');
    // Twelve weeks of seven days each.
    expect(cells).toHaveLength(84);

    const busy = within(heatmap).getByLabelText('2026-10-20: 4 reviews');
    expect(busy).toHaveAttribute('data-count', '4');
    const quiet = within(heatmap).getByLabelText('2026-10-19: no reviews');
    expect(quiet).toHaveAttribute('data-count', '0');
  });

  it('lists the weak cards with their lapses and their ease', async () => {
    render(<StudyDashboard />);

    expect(await screen.findByText('Haus')).toBeInTheDocument();
    expect(screen.getByText(/2 lapses · ease 1\.70 · German/)).toBeInTheDocument();
  });

  it('shows the mastery estimate for each deck, with its assumptions', async () => {
    render(<StudyDashboard />);

    expect(await screen.findByText('about 18 days to mastery')).toBeInTheDocument();
    expect(screen.getByText(/4 of 10 cards mature · mean interval 3\.5 days/)).toBeInTheDocument();
  });

  it('shows the week with its units', async () => {
    render(<StudyDashboard />);

    expect(
      await screen.findByText(/42 cards reviewed · 87 min studied · 3 sessions/),
    ).toBeInTheDocument();
  });

  it('records the session the reader timed, with the counters they entered', async () => {
    const user = userEvent.setup();
    render(<StudyDashboard />);

    await screen.findByText('cards due today');
    await user.click(screen.getByRole('button', { name: 'Start a session' }));

    await user.click(screen.getByRole('button', { name: 'One more card reviewed' }));
    await user.click(screen.getByRole('button', { name: 'One more card reviewed' }));
    await user.click(screen.getByRole('button', { name: 'One more correct answer' }));
    await user.click(screen.getByRole('button', { name: 'Finish session' }));

    await waitFor(() => {
      expect(studyApi.studyRecordSession).toHaveBeenCalledTimes(1);
    });
    const params = mock(studyApi.studyRecordSession).mock.calls[0][0];
    expect(params.cards_reviewed).toBe(2);
    expect(params.correct).toBe(1);
    expect(params.deck_id).toBeNull();
    expect(typeof params.duration_seconds).toBe('number');
    expect(params.ended_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('never records more correct answers than cards reviewed', async () => {
    const user = userEvent.setup();
    render(<StudyDashboard />);

    await screen.findByText('cards due today');
    await user.click(screen.getByRole('button', { name: 'Start a session' }));
    await user.click(screen.getByRole('button', { name: 'One more correct answer' }));
    await user.click(screen.getByRole('button', { name: 'One more correct answer' }));
    await user.click(screen.getByRole('button', { name: 'Finish session' }));

    await waitFor(() => {
      expect(studyApi.studyRecordSession).toHaveBeenCalledTimes(1);
    });
    const params = mock(studyApi.studyRecordSession).mock.calls[0][0];
    expect(params.correct).toBeLessThanOrEqual(params.cards_reviewed);
  });

  it('shows an error when the backend refuses', async () => {
    mock(studyApi.studyStreak).mockRejectedValue(new Error('study database is locked'));
    render(<StudyDashboard />);

    expect(await screen.findByRole('alert')).toHaveTextContent('study database is locked');
  });
});
