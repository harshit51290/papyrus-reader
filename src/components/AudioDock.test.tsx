import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { AudioDock } from '@/components/AudioDock';
import { useReader } from '@/store/reader';
import { useNarration } from '@/store/narration';
import { narrationEngineInfo, type EngineInfo, type NarrationStatus } from '@/lib/narration';

/**
 * The dock is the only visible surface of this slice, and the two things that can
 * go wrong on it are both about *presence*: a bar floating over the library when
 * no document is open, and a play button that is live while the engine cannot
 * speak. Both are asserted here; everything else about the dock is a rendering of
 * values whose rules are pinned in `narration.test.ts`.
 */

vi.mock('@/lib/narration', async () => {
  // The real pure functions, with only the IPC calls stubbed. Mocking the whole
  // module would throw away the behaviour under test.
  const actual = await vi.importActual<typeof import('@/lib/narration')>('@/lib/narration');
  return {
    ...actual,
    narrationEngineInfo: vi.fn(),
    narrationCacheStats: vi.fn(),
    narrationStatus: vi.fn(),
    playNarration: vi.fn(),
    pauseNarration: vi.fn(),
    stopNarration: vi.fn(),
    skipNarration: vi.fn(),
    setNarrationSpeed: vi.fn(),
    openNarration: vi.fn(),
    supplyPages: vi.fn(),
  };
});

const unavailableEngine = {
  available: false,
  backend: 'kokoro-82m',
  provider: 'cpu',
  sample_rate: 24000,
  voice: '',
  reason: 'no voice packs are installed',
};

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
  engine: unavailableEngine,
};

const WORKING_ENGINE: EngineInfo = {
  available: true,
  backend: 'kokoro-82m',
  provider: 'cpu',
  sample_rate: 24000,
  voice: 'af_heart',
  reason: null,
};

function openDocument() {
  useReader.setState({
    document: { id: 'd1', title: 'Dune', pages: 412 } as never,
    page: 12,
    pageCount: 412,
  });
}

/**
 * Renders the dock and lets its mount effect settle.
 *
 * The dock reads the engine once on mount so it can say why playback is
 * unavailable before the reader presses anything; that is a promise resolving
 * into a store update, which React correctly complains about unless the test
 * waits for it. Rendering inside ct is waiting for it.
 */
async function renderDock(): Promise<ReturnType<typeof render>> {
  const result = render(<AudioDock />);
  // Let the mount effect's promise settle inside `act`, so React is not warned
  // about a store update it did not cause synchronously.
  await act(async () => {});
  return result;
}

describe('AudioDock', () => {
  beforeEach(() => {
    useReader.setState({ document: null, page: 1, pageCount: 0 });
    useNarration.setState({
      status: IDLE,
      follow: { kind: 'following' },
      error: null,
      busy: false,
    });
    vi.mocked(narrationEngineInfo).mockResolvedValue(unavailableEngine);
  });

  it('renders nothing when no document is open', async () => {
    // A bar floating over the library is worse than no bar: it advertises a
    // feature that has nothing to read.
    const { container } = await renderDock();
    expect(container).toBeEmptyDOMElement();
  });

  it('is a named landmark once a document is open', async () => {
    openDocument();
    await renderDock();
    expect(screen.getByRole('region', { name: 'Read aloud' })).toBeInTheDocument();
  });

  it('says why playback is unavailable instead of offering a dead play button', async () => {
    openDocument();
    useNarration.setState({
      status: { ...IDLE, document_id: 'd1', engine: unavailableEngine },
    });
    await renderDock();

    expect(screen.getByRole('button', { name: 'Read aloud' })).toBeDisabled();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('isn’t installed yet');
  });

  it('shows the sentence being read', async () => {
    openDocument();
    // The dock re-reads the engine on mount, so the mock has to agree with the
    // state this test sets up.
    vi.mocked(narrationEngineInfo).mockResolvedValue(WORKING_ENGINE);
    useNarration.setState({
      status: {
        ...IDLE,
        document_id: 'd1',
        state: 'playing',
        text: 'The cat sat on the mat.',
        queued: 4,
        engine: WORKING_ENGINE,
      },
    });
    await renderDock();

    expect(screen.getByText('The cat sat on the mat.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled();
    expect(screen.getByText('Reading')).toBeInTheDocument();
  });

  it('offers to pull the page back after the reader scrolls away', async () => {
    openDocument();
    vi.mocked(narrationEngineInfo).mockResolvedValue(WORKING_ENGINE);
    useNarration.setState({
      status: {
        ...IDLE,
        document_id: 'd1',
        engine: WORKING_ENGINE,
      },
      follow: { kind: 'suspended', reason: 'manual-scroll' },
    });
    await renderDock();

    expect(screen.getByRole('button', { name: 'Follow the voice' })).toBeInTheDocument();
  });

  it('does not offer to pull the page back while the reader has chosen it', async () => {
    openDocument();
    useNarration.setState({
      status: { ...IDLE, document_id: 'd1' },
      follow: { kind: 'suspended', reason: 'reader-scrub' },
    });
    await renderDock();

    expect(screen.queryByRole('button', { name: 'Follow the voice' })).toBeNull();
  });

  it('surfaces a failure as an alert', async () => {
    openDocument();
    useNarration.setState({
      status: { ...IDLE, document_id: 'd1' },
      error: 'TTS error: no device',
    });
    await renderDock();

    expect(screen.getByRole('alert')).toHaveTextContent('No sound output was found');
    expect(screen.getByRole('alert')).not.toHaveTextContent('TTS error');
  });
});
