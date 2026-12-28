import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import { NarrationOverlay } from '@/components/NarrationOverlay';
import { useNarration } from '@/store/narration';
import type { NarrationStatus } from '@/lib/narration';
import type { NarrationSegment } from '@/lib/narrationTools';

/**
 * The overlay is the reader's window onto the narration.
 *
 * What can go wrong on it is presence and agreement: a panel that shows a
 * sentence the voice is not reading, a queue that is empty when the narrator
 * has sentences to say, and a speed control that does nothing. All three are
 * asserted here; the rules behind the numbers they show live in
 * `narrationTools.test.ts`.
 */

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const IDLE: NarrationStatus = {
  document_id: '',
  state: 'idle',
  speed: 1,
  page: 0,
  utterance_index: 0,
  text: '',
  span: { start: 0, end: 0 },
  elapsed_ms: 0,
  buffered_ms: 0,
  queued: 0,
  window_pages: [],
  word_precision: 'unavailable',
  engine: {
    available: true,
    backend: 'kokoro-82m',
    provider: 'cpu',
    sample_rate: 24000,
    voice: 'af_heart',
    reason: null,
  },
};

const SEGMENTS: NarrationSegment[] = [
  { page: 3, index: 0, text: 'The first sentence.', start: 0, end: 19 },
  { page: 3, index: 1, text: 'The second sentence.', start: 20, end: 39 },
  { page: 3, index: 2, text: 'The third sentence.', start: 40, end: 59 },
];

const SELF_TEST = {
  available: true,
  backend: 'kokoro-82m',
  provider: 'cpu',
  model_installed: true,
  frontend_installed: true,
  sample_ms: 1234,
  reason: null,
  cache_chunks: 7,
};

const seek = vi.fn();
const play = vi.fn();
const pause = vi.fn();
const skip = vi.fn();
const setSpeed = vi.fn();
const supply = vi.fn();

/** The text of the page being read. */
const PAGE_TEXT = 'The first sentence. The second sentence. The third sentence.';

/** Answers each command with what the backend would say. */
function respond(overrides: Record<string, unknown> = {}): void {
  const answers: Record<string, unknown> = {
    tts_self_test: SELF_TEST,
    tts_segment: SEGMENTS,
    ...overrides,
  };
  vi.mocked(invoke).mockImplementation((command: string) =>
    Promise.resolve(answers[command] ?? null),
  );
}

function openOverlay(props: Partial<React.ComponentProps<typeof NarrationOverlay>> = {}) {
  return render(
    <NarrationOverlay open documentId="d1" pageText={PAGE_TEXT} onClose={() => {}} {...props} />,
  );
}

describe('NarrationOverlay', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    respond();
    seek.mockReset();
    play.mockReset();
    pause.mockReset();
    skip.mockReset();
    setSpeed.mockReset();
    supply.mockReset();

    useNarration.setState({
      status: {
        ...IDLE,
        document_id: 'd1',
        page: 3,
        utterance_index: 0,
        text: 'The first sentence.',
        queued: 3,
      },
      error: null,
      busy: false,
      seek,
      play,
      pause,
      skip,
      setSpeed,
      supply,
    });
  });

  it('renders nothing when it is closed', () => {
    const { container } = render(
      <NarrationOverlay open={false} documentId="d1" pageText={PAGE_TEXT} onClose={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('is a named dialog once it is open', async () => {
    await act(async () => {
      openOverlay();
    });
    expect(screen.getByRole('dialog', { name: 'Listen' })).toBeInTheDocument();
  });

  it('shows the sentence being read', async () => {
    await act(async () => {
      openOverlay();
    });
    // The sentence is rendered word-by-word so each word can be highlighted
    // as it is spoken: getByText cannot see across those spans, but the
    // region's text content is still exactly the sentence.
    const spoken = screen.getByRole('region', { name: 'The sentence being read' });
    expect(spoken.textContent).toBe('The first sentence.');
  });

  it('asks the backend for the sentences of the page', async () => {
    await act(async () => {
      openOverlay();
    });
    expect(invoke).toHaveBeenCalledWith('tts_segment', {
      documentId: 'd1',
      page: 3,
      text: PAGE_TEXT,
    });
  });

  it('shows the sentences still to come', async () => {
    await act(async () => {
      openOverlay();
    });
    expect(screen.getByText('The second sentence.')).toBeInTheDocument();
    expect(screen.getByText('The third sentence.')).toBeInTheDocument();
    expect(screen.getByText(/Coming up next/)).toHaveTextContent('3 sentences');
  });

  it('does not list a sentence that has already been read', async () => {
    useNarration.setState({
      status: {
        ...IDLE,
        document_id: 'd1',
        page: 3,
        utterance_index: 2,
        text: 'The third sentence.',
      },
    });
    await act(async () => {
      openOverlay();
    });
    expect(screen.getByText(/Coming up next/)).toHaveTextContent('1 sentence');
    expect(screen.queryByText('The first sentence.')).toBeNull();
  });

  it('draws a waveform of the sentence being read', async () => {
    await act(async () => {
      openOverlay();
    });
    expect(screen.getByRole('img', { name: 'The sentence being read' })).toBeInTheDocument();
    expect(screen.getAllByTestId('waveform-bar').length).toBeGreaterThan(0);
  });

  it('jumps to a sentence in the queue when it is clicked', async () => {
    const user = userEvent.setup();
    await act(async () => {
      openOverlay();
    });

    await user.click(screen.getByRole('button', { name: /The third sentence\./ }));

    expect(seek).toHaveBeenCalledWith('d1', 3, 2);
  });

  it('repeats the sentence being read when the current sentence is clicked', async () => {
    const user = userEvent.setup();
    await act(async () => {
      openOverlay();
    });

    await user.click(screen.getByRole('button', { name: /The first sentence\./ }));

    expect(seek).toHaveBeenCalledWith('d1', 3, 0);
    expect(play).toHaveBeenCalledWith('d1');
  });

  it('reads more slowly on demand', async () => {
    const user = userEvent.setup();
    await act(async () => {
      openOverlay();
    });

    await user.click(screen.getByRole('button', { name: 'Read more slowly' }));

    expect(setSpeed).toHaveBeenCalledWith('d1', 0.95);
  });

  it('reads faster on demand', async () => {
    const user = userEvent.setup();
    await act(async () => {
      openOverlay();
    });

    await user.click(screen.getByRole('button', { name: 'Read faster' }));

    expect(setSpeed).toHaveBeenCalledWith('d1', 1.05);
  });

  it('will not go below the slowest speed', async () => {
    const user = userEvent.setup();
    useNarration.setState({
      status: { ...IDLE, document_id: 'd1', page: 3, text: 'A sentence.', speed: 0.5 },
    });
    await act(async () => {
      openOverlay();
    });

    await user.click(screen.getByRole('button', { name: 'Read more slowly' }));

    expect(setSpeed).toHaveBeenCalledWith('d1', 0.5);
  });

  it('reports the voice in plain words, with no engine numbers', async () => {
    await act(async () => {
      openOverlay();
    });

    expect(invoke).toHaveBeenCalledWith('tts_self_test');
    expect(screen.getByText(/voice is installed and ready/)).toBeInTheDocument();
    expect(screen.queryByText(/1234 ms/)).toBeNull();
    expect(screen.queryByText('Backend')).toBeNull();
    expect(screen.queryByText('Provider')).toBeNull();
  });

  it('says why the engine cannot speak when it cannot', async () => {
    respond({
      tts_self_test: {
        ...SELF_TEST,
        available: false,
        model_installed: false,
        sample_ms: null,
        reason: 'the voice pack is not installed',
      },
    });
    await act(async () => {
      openOverlay();
    });

    expect(screen.getByText(/voice is not installed yet/)).toBeInTheDocument();
    expect(screen.queryByText('missing')).toBeNull();
    expect(screen.queryByText('the voice pack is not installed')).toBeNull();
  });

  it('reads only the highlighted passages when asked', async () => {
    const user = userEvent.setup();
    await act(async () => {
      openOverlay({
        highlightedText: ['The second sentence.', 'The third sentence.'],
      });
    });

    await user.click(screen.getByRole('button', { name: /Read only the 2 highlighted passages/ }));

    expect(supply).toHaveBeenCalledWith('d1', [
      { page: 3, text: 'The second sentence. The third sentence.' },
    ]);
    expect(seek).toHaveBeenCalledWith('d1', 3, 0);
  });

  it('does not offer the highlighted passages when there are none', async () => {
    await act(async () => {
      openOverlay({ highlightedText: [] });
    });

    expect(
      screen.getByRole('button', { name: /Read only the 0 highlighted passages/ }),
    ).toBeDisabled();
  });

  it('surfaces a failure as an alert', async () => {
    useNarration.setState({ error: 'the speech engine is not ready' });
    await act(async () => {
      openOverlay();
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong while reading aloud');
  });
});
