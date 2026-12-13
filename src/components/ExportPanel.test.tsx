import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import { ExportPanel } from '@/components/ExportPanel';

/**
 * The export panel is where the reader turns a document into an audiobook.
 *
 * The two things that can go wrong are the plan and the result: a plan that
 * does not carry what the reader chose, and a result that is reported as a
 * failure when it is really an outcome. Both are asserted here.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);

const CHAPTERS = [
  { title: 'Opening', start_page: 1, end_page: 10 },
  { title: 'Closing', start_page: 11, end_page: 20 },
];

const HISTORY = [
  {
    id: 'h1',
    document_id: 'd1',
    page: 12,
    started_at_ms: 1_700_000_000_000,
    started_at: '2026-01-01 00:00:00',
    duration_ms: 65_000,
    sentences: 2,
    text: 'The cat sat on the mat.',
  },
];

const RULES = [
  {
    id: 'exact:papyrus',
    pattern: 'papyrus',
    replacement: 'pay-puh-rus',
    kind: 'exact',
    enabled: true,
  },
];

const JOBS = [
  {
    id: 'd1:mp3',
    document_id: 'd1',
    document_title: 'The Book',
    format: 'mp3',
    output_path: '/tmp/book.mp3',
    state: 'queued',
    error: null,
    created_at: '2026-01-01 00:00:00',
  },
];

/** Answers each command with what the backend would say. */
function respond(overrides: Record<string, unknown> = {}): void {
  const answers: Record<string, unknown> = {
    tts_chapters: CHAPTERS,
    tts_export_queue: JOBS,
    tts_history: HISTORY,
    tts_pronunciation_rules: RULES,
    tts_export: {
      kind: 'written',
      path: '/tmp/book.mp3',
      bytes: 4096,
      chapters: 2,
    },
    ...overrides,
  };
  invokeMock.mockImplementation((command: string) => Promise.resolve(answers[command] ?? null));
}

async function openPanel(): Promise<void> {
  await act(async () => {
    render(<ExportPanel open documentId="d1" documentTitle="The Book" onClose={() => {}} />);
  });
}

describe('ExportPanel', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    respond();
  });

  it('renders nothing when it is closed', () => {
    const { container } = render(
      <ExportPanel open={false} documentId="d1" documentTitle="The Book" onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('is a named region once it is open', async () => {
    await openPanel();
    expect(screen.getByRole('complementary', { name: 'Narration export' })).toBeInTheDocument();
  });

  it('offers the three formats and the three qualities', async () => {
    await openPanel();

    const format = screen.getByLabelText('Format');
    expect(within(format).getAllByRole('option')).toHaveLength(3);

    const quality = screen.getByLabelText('Quality');
    expect(within(quality).getAllByRole('option')).toHaveLength(3);
  });

  it('names the file after the document', async () => {
    await openPanel();
    expect(screen.getByLabelText('Save as')).toHaveValue('The Book.wav');
  });

  it('shows the document chapters with their page ranges', async () => {
    await openPanel();
    const chapters = within(screen.getByRole('region', { name: 'Chapters' }));
    expect(chapters.getByText('Opening')).toBeInTheDocument();
    expect(chapters.getByText('pages 1–10')).toBeInTheDocument();
    expect(chapters.getByText('pages 11–20')).toBeInTheDocument();
  });

  it('sends the plan the reader chose', async () => {
    const user = userEvent.setup();
    await openPanel();

    await user.selectOptions(screen.getByLabelText('Format'), 'mp3');
    await user.selectOptions(screen.getByLabelText('Quality'), 'high');
    await user.click(within(screen.getByRole('region', { name: 'Chapters' })).getByText('Opening'));
    await user.click(screen.getByRole('button', { name: 'Export' }));

    const call = invokeMock.mock.calls.find((entry) => entry[0] === 'tts_export');
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({
      documentId: 'd1',
      plan: {
        format: 'mp3',
        quality: 'high',
        cover_path: null,
        chapters: [{ title: 'Opening', start_page: 1, end_page: 10 }],
      },
    });
  });

  it('shows where the file was written and how big it is', async () => {
    const user = userEvent.setup();
    await openPanel();

    await user.click(screen.getByRole('button', { name: 'Export' }));

    const result = within(screen.getByRole('status', { name: 'The result' }));
    expect(result.getByText('Written')).toBeInTheDocument();
    expect(result.getByText('/tmp/book.mp3')).toBeInTheDocument();
    expect(result.getByText(/4096 bytes/)).toBeInTheDocument();
    expect(result.getByText(/2 chapters/)).toBeInTheDocument();
  });

  it('reports a missing encoder as an outcome rather than a failure', async () => {
    // The machine has no ffmpeg. That is a state the reader can act on, and
    // the panel must not turn it into an error.
    respond({
      tts_export: {
        kind: 'unavailable',
        reason:
          'ffmpeg was not found on this machine, so the compressed formats are not available.',
      },
    });
    const user = userEvent.setup();
    await openPanel();

    await user.click(screen.getByRole('button', { name: 'Export' }));

    const result = within(screen.getByRole('status', { name: 'The result' }));
    expect(result.getByText('Not available on this machine')).toBeInTheDocument();
    expect(result.getByText(/ffmpeg was not found/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the export queue', async () => {
    await openPanel();
    const queue = within(screen.getByRole('region', { name: 'Export queue' }));
    expect(queue.getByText('The Book')).toBeInTheDocument();
    expect(queue.getByText('MP3 · queued')).toBeInTheDocument();
  });

  it('shows what has been read, with every number labelled', async () => {
    await openPanel();
    const history = within(screen.getByRole('region', { name: 'Reading history' }));
    expect(history.getByText('page 12 · 2 sentences · 1 min 5 s')).toBeInTheDocument();
    expect(history.getByText('The cat sat on the mat.')).toBeInTheDocument();
  });

  it('lists the pronunciation rules', async () => {
    await openPanel();
    const dictionary = within(screen.getByRole('region', { name: 'Pronunciation dictionary' }));
    expect(dictionary.getByText(/papyrus/)).toBeInTheDocument();
    expect(dictionary.getByText(/Pronunciation — 1 rule/)).toBeInTheDocument();
  });

  it('adds a pronunciation rule', async () => {
    const user = userEvent.setup();
    await openPanel();
    const dictionary = within(screen.getByRole('region', { name: 'Pronunciation dictionary' }));

    await user.type(dictionary.getByLabelText('What to look for'), 'papyrus');
    await user.type(dictionary.getByLabelText('What to say instead'), 'pay-puh-rus');
    await user.click(dictionary.getByRole('button', { name: 'Add' }));

    const call = invokeMock.mock.calls.find((entry) => entry[0] === 'tts_add_pronunciation_rule');
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({
      rule: { pattern: 'papyrus', replacement: 'pay-puh-rus', kind: 'exact', enabled: true },
    });
  });

  it('removes a pronunciation rule', async () => {
    const user = userEvent.setup();
    await openPanel();

    await user.click(screen.getByRole('button', { name: 'Remove the rule for papyrus' }));

    const call = invokeMock.mock.calls.find(
      (entry) => entry[0] === 'tts_remove_pronunciation_rule',
    );
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({ id: 'exact:papyrus' });
  });
});
