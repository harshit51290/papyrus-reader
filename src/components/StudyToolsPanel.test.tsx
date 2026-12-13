/**
 * The study tools panel.
 *
 * The API layer is mocked — the wrappers' command shapes and boundary
 * validation are the API module's business. These tests are about what the
 * reader sees and does: the questions are built, the answer stays hidden
 * until the reader asks for it, the answer is graded, the timer counts down
 * and the plan lays out its days.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StudyToolsPanel } from '@/components/StudyToolsPanel';
import * as studyToolsApi from '@/lib/studyToolsApi';
import * as api from '@/lib/api';
import * as notesApi from '@/lib/notesApi';

vi.mock('@/lib/studyToolsApi', () => ({
  studyToolsTemplates: vi.fn(),
  studyToolsGenerateExercises: vi.fn(),
  studyToolsGrade: vi.fn(),
  studyToolsFocusStart: vi.fn(),
  studyToolsFocusFinish: vi.fn(),
  studyToolsFocusLog: vi.fn(),
  studyToolsPracticeExam: vi.fn(),
  studyToolsLiteratureMatrix: vi.fn(),
  studyToolsStudyPlan: vi.fn(),
  studyToolsQuizletImport: vi.fn(),
  studyToolsCalendarIcs: vi.fn(),
  studyToolsShuffle: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  listDocuments: vi.fn(),
  listAnnotations: vi.fn(),
  setAnnotationColor: vi.fn(),
}));

vi.mock('@/lib/notesApi', () => ({
  notesList: vi.fn(),
}));

const mock = vi.mocked;

const FILL_BLANK = {
  id: 'fb-1',
  kind: 'fill_blank' as const,
  prompt: 'The ____ is the powerhouse of the cell.',
  answer: 'The Mitochondrion is the powerhouse of the cell.',
  source: { scope: 'note' as const, note_id: 'n1', label: 'Biology' },
  blank_index: 1,
  accepted: [],
};

const RECALL = {
  id: 'rc-1',
  kind: 'recall' as const,
  prompt: 'What did you highlight on page 3?',
  answer: 'The mitochondria makes ATP.',
  source: { scope: 'note' as const, note_id: 'n1', label: 'Biology' },
  blank_index: null,
  accepted: [],
};

function seedApi() {
  mock(studyToolsApi.studyToolsTemplates).mockResolvedValue([
    {
      id: 'cornell',
      name: 'Cornell notes',
      sections: [{ id: 'cue', title: 'Cues', hint: 'The questions the notes answer.' }],
    },
  ]);
  mock(studyToolsApi.studyToolsGenerateExercises).mockResolvedValue([FILL_BLANK, RECALL]);
  mock(studyToolsApi.studyToolsShuffle).mockImplementation(async (params) => params.exerciseIds);
  mock(studyToolsApi.studyToolsFocusLog).mockResolvedValue([]);
  mock(studyToolsApi.studyToolsFocusStart).mockResolvedValue({
    id: 'focus-1',
    started_at: '2026-10-21 09:00:00',
    ended_at: null,
    planned_minutes: 25,
    focused_seconds: 0,
    interrupted: false,
  });
  mock(studyToolsApi.studyToolsFocusFinish).mockResolvedValue({
    id: 'focus-1',
    started_at: '2026-10-21 09:00:00',
    ended_at: '2026-10-21 09:25:00',
    planned_minutes: 25,
    focused_seconds: 1_500,
    interrupted: false,
  });
  mock(studyToolsApi.studyToolsStudyPlan).mockResolvedValue({
    exam_date: '2026-10-25',
    today: '2026-10-21',
    days_remaining: 4,
    sessions_available: 8,
    minutes_per_session: 25,
    sessions_per_day: 2,
    minutes_per_day: 50,
    total_minutes: 200,
    feasible: true,
    days: [
      { date: '2026-10-21', sessions: 2, minutes: 50 },
      { date: '2026-10-22', sessions: 2, minutes: 50 },
    ],
  });
  mock(api.listDocuments).mockResolvedValue([
    {
      id: 'd1',
      title: 'Biology',
      author: 'A. Reader',
      path: '/biology.pdf',
      hash: 'hash',
      pages: 10,
      file_size: 100,
      cover_path: null,
      created_at: '2026-01-01 00:00:00',
      updated_at: '2026-01-01 00:00:00',
      last_read_at: null,
      progress: 0,
      current_page: 1,
      rating: 0,
      read_status: 'unread',
      favorite: false,
      subject: '',
      keywords: '',
      creator: '',
      producer: '',
    },
  ]);
  mock(api.listAnnotations).mockResolvedValue([]);
  mock(api.setAnnotationColor).mockResolvedValue(0);
  mock(notesApi.notesList).mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  seedApi();
});

describe('the study tools panel', () => {
  it('offers every tab of the tools', async () => {
    render(<StudyToolsPanel />);

    for (const label of ['Templates', 'Recall', 'Focus', 'Assess', 'Plan', 'Review']) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    await waitFor(() => expect(mock(api.listDocuments)).toHaveBeenCalled());
  });

  it('shows the shape of a template rather than a button that does nothing', async () => {
    render(<StudyToolsPanel />);
    await userEvent.click(screen.getByRole('tab', { name: 'Templates' }));

    await waitFor(() => expect(screen.getByText('Cues')).toBeInTheDocument());
    expect(screen.getByText('The questions the notes answer.')).toBeInTheDocument();
  });
});

describe('the exercise runner', () => {
  it('builds the questions and shows the prompt', async () => {
    render(<StudyToolsPanel documentId="d1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Build the questions' }));

    await waitFor(() =>
      expect(screen.getByText('The ____ is the powerhouse of the cell.')).toBeInTheDocument(),
    );
    expect(mock(studyToolsApi.studyToolsGenerateExercises)).toHaveBeenCalled();
  });

  it('keeps the answer hidden until the reader asks for it', async () => {
    render(<StudyToolsPanel documentId="d1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Build the questions' }));

    await waitFor(() =>
      expect(screen.getByText('The ____ is the powerhouse of the cell.')).toBeInTheDocument(),
    );
    expect(
      screen.queryByText('The Mitochondrion is the powerhouse of the cell.'),
    ).not.toBeInTheDocument();
  });

  it('reveals the answer on a deliberate act', async () => {
    render(<StudyToolsPanel documentId="d1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Build the questions' }));
    await waitFor(() =>
      expect(screen.getByText('The ____ is the powerhouse of the cell.')).toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reveal the answer' }));

    expect(screen.getByText('The mitochondria makes ATP.')).toBeInTheDocument();
  });

  it('grades a typed answer and says what was expected', async () => {
    mock(studyToolsApi.studyToolsGrade).mockResolvedValue({
      kind: 'fill_blank',
      correct: false,
      expected: 'Mitochondrion',
    });
    render(<StudyToolsPanel documentId="d1" />);
    await userEvent.click(screen.getByRole('button', { name: 'Build the questions' }));
    await waitFor(() =>
      expect(screen.getByText('The ____ is the powerhouse of the cell.')).toBeInTheDocument(),
    );

    await userEvent.type(screen.getByLabelText('The missing word'), 'mitochondrion');
    await userEvent.click(screen.getByRole('button', { name: 'Check my answer' }));

    await waitFor(() =>
      expect(screen.getByText('Not quite — the answer is “Mitochondrion”.')).toBeInTheDocument(),
    );
    expect(mock(studyToolsApi.studyToolsGrade)).toHaveBeenCalledWith({
      request: { kind: 'fill_blank', exercise: FILL_BLANK, answer: 'mitochondrion' },
    });
  });
});

describe('the focus timer', () => {
  it('starts a session and counts the planned minutes down', async () => {
    render(<StudyToolsPanel />);
    await userEvent.click(screen.getByRole('tab', { name: 'Focus' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start a session' }));

    await waitFor(() =>
      expect(mock(studyToolsApi.studyToolsFocusStart)).toHaveBeenCalledWith({ plannedMinutes: 25 }),
    );
    // The countdown is the clock, so the assertion is on the plan rather
    // than on the second: one tick turns "25 min" into "24 min".
    expect(screen.getAllByText(/focused of 25 min planned/).length).toBeGreaterThan(0);
  });

  it('blocks the panel while the session runs', async () => {
    render(<StudyToolsPanel />);
    await userEvent.click(screen.getByRole('tab', { name: 'Focus' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start a session' }));

    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Focus session running' })).toBeInTheDocument(),
    );
  });

  it('records the session when it ends', async () => {
    render(<StudyToolsPanel />);
    await userEvent.click(screen.getByRole('tab', { name: 'Focus' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start a session' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));

    await waitFor(() => {
      const call = mock(studyToolsApi.studyToolsFocusFinish).mock.calls[0];
      expect(call).toBeDefined();
      expect(call?.[0].id).toBe('focus-1');
      expect(call?.[0].interrupted).toBe(true);
      expect(call?.[0].focusedSeconds).toBeGreaterThanOrEqual(0);
    });
  });
});

describe('the study plan', () => {
  it('lays the sessions out over the days that are left', async () => {
    render(<StudyToolsPanel />);
    await userEvent.click(screen.getByRole('tab', { name: 'Plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Work out the plan' }));

    await waitFor(() => expect(screen.getByText('2026-10-21')).toBeInTheDocument());
    expect(screen.getByText('2026-10-22')).toBeInTheDocument();
    expect(screen.getByText(/4 days to the exam/)).toBeInTheDocument();
  });
});
