import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Gauge,
  ListOrdered,
  Pause,
  Play,
  Repeat,
  X,
} from 'lucide-react';
import { useNarration } from '@/store/narration';
import { engineDisplayName, isTauri, voiceAccentLabel } from '@/lib/narration';
import { KnownWordsText } from '@/components/KnownWordsText';
import {
  neighbourSpeed,
  parseNarrationSegment,
  parseSelfTest,
  wordLevels,
  waveformBars,
  type NarrationSegment,
  type SelfTest,
} from '@/lib/narrationTools';

/**
 * The full-screen narration view (features 303, 304, 306, 307, 349, 350, 355,
 * 356, 357).
 *
 * The reader opens it when they want to *see* the narration rather than read
 * along with it: the sentence being read, the sentences still to come, the
 * speed, and the engine's own numbers.
 *
 * ## The waveform is the sentence being read, and the queue is part of it
 *
 * The strip across the middle is the sentence currently being spoken, drawn
 * as a bar per word, followed by the sentences still to come. Clicking a bar
 * moves the reader there: clicking the sentence being read repeats it, and
 * clicking a later one jumps to it.
 *
 * The bars are a **word-length profile**, not a measured amplitude profile.
 * The synthesiser emits a waveform and not an alignment, and nothing offline
 * measures where inside a sentence a word falls — so the shape says how long
 * each word is, which is roughly how long the voice will take to say it.
 *
 * ## The queue comes from the backend's own segmentation
 *
 * The sentences are the ones the backend segmented, not a second segmentation
 * in the browser. The narrator and the panel have to agree about which
 * sentence is number three, or the queue shows one sentence and the voice
 * reads another.
 */

export interface NarrationOverlayProps {
  /** Whether the overlay is on screen. */
  readonly open: boolean;
  /** The document being read. */
  readonly documentId: string;
  /**
   * The text of the page being read, as PDF.js reconstructed it.
   *
   * The overlay asks the backend to segment it, so the sentences it shows are
   * the ones the voice will actually read — a second segmentation in the
   * browser would disagree with the narrator about which sentence is number
   * three.
   */
  readonly pageText: string;
  /**
   * The reader's highlighted passages, when they have asked for only those to
   * be read (feature 355).
   */
  readonly highlightedText?: readonly string[];
  /** Closes the overlay. */
  readonly onClose: () => void;
}

/** How many sentences the queue shows. */
const QUEUE_SENTENCES = 8;

/** How many bars each sentence is drawn with. */
const BARS_PER_SENTENCE = 20;

export function NarrationOverlay({
  open,
  documentId,
  pageText,
  highlightedText,
  onClose,
}: NarrationOverlayProps) {
  const status = useNarration((state) => state.status);
  const error = useNarration((state) => state.error);
  const busy = useNarration((state) => state.busy);
  const voices = useNarration((state) => state.voices);
  const selectedVoice = useNarration((state) => state.selectedVoice);
  const paradeeInstalled = useNarration((state) => state.paradeeInstalled);
  const installingParadee = useNarration((state) => state.installingParadee);
  const play = useNarration((state) => state.play);
  const pause = useNarration((state) => state.pause);
  const skip = useNarration((state) => state.skip);
  const seek = useNarration((state) => state.seek);
  const setSpeed = useNarration((state) => state.setSpeed);
  const supply = useNarration((state) => state.supply);
  const loadVoices = useNarration((state) => state.loadVoices);
  const selectVoice = useNarration((state) => state.selectVoice);
  const installParadee = useNarration((state) => state.installParadee);

  const [selfTest, setSelfTest] = useState<SelfTest | null>(null);
  const [selfTestError, setSelfTestError] = useState<string | null>(null);
  const [segments, setSegments] = useState<readonly NarrationSegment[]>([]);

  useEffect(() => {
    if (!open || !isTauri()) return;
    void loadVoices(documentId);
  }, [open, documentId, loadVoices]);

  /**
   * The sentences of the page, as the narrator reads them.
   *
   * Asked of the backend rather than segmented here: the queue has to agree
   * with the voice about which sentence is number three, and a second
   * segmentation in the browser would not.
   */
  useEffect(() => {
    if (!open || status.page < 1) return;
    let cancelled = false;
    void (async () => {
      try {
        const raw = await invoke<unknown>('tts_segment', {
          documentId,
          page: status.page,
          text: pageText,
        });
        if (cancelled) return;
        setSegments(
          Array.isArray(raw)
            ? raw
                .map(parseNarrationSegment)
                .filter((segment): segment is NarrationSegment => segment !== null)
            : [],
        );
      } catch {
        if (!cancelled) setSegments([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, documentId, status.page, pageText]);

  /**
   * The engine's own numbers.
   *
   * Fetched when the overlay opens rather than when the app starts: the
   * self-test synthesises a sentence, and a reader who never opens the
   * overlay should not pay for it.
   */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const raw = await invoke('tts_self_test');
        const parsed = parseSelfTest(raw);
        if (cancelled) return;
        setSelfTest(parsed);
        setSelfTestError(
          parsed === null ? 'the engine sent a description this app cannot read' : null,
        );
      } catch (failure) {
        if (cancelled) return;
        setSelfTest(null);
        setSelfTestError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  /** The sentences of the page being read, in reading order. */
  const pageSegments = useMemo(
    () => segments.filter((segment) => segment.page === status.page),
    [segments, status.page],
  );

  /** The sentence being read, and the ones after it. */
  const queue = useMemo(() => {
    const from = Math.max(0, status.utterance_index);
    return pageSegments.slice(from, from + QUEUE_SENTENCES);
  }, [pageSegments, status.utterance_index]);

  /** The current sentence, whether or not it is in the window. */
  const current = pageSegments[status.utterance_index] ?? null;

  /** The bars of the sentence being read. */
  const currentBars = useMemo(
    () => waveformBars(wordLevels(current?.text ?? status.text), BARS_PER_SENTENCE),
    [current, status.text],
  );

  const playing = status.state === 'playing';

  const toggle = useCallback(() => {
    if (playing) void pause(documentId);
    else void play(documentId);
  }, [playing, pause, play, documentId]);

  /** Repeats the sentence being read (feature 356). */
  const repeat = useCallback(() => {
    if (status.page < 1) return;
    void seek(documentId, status.page, status.utterance_index);
    void play(documentId);
  }, [seek, play, documentId, status.page, status.utterance_index]);

  /** Goes one step slower, or faster (feature 357). */
  const changeSpeed = useCallback(
    (direction: -1 | 1) => {
      void setSpeed(documentId, neighbourSpeed(status.speed, direction));
    },
    [setSpeed, documentId, status.speed],
  );

  /** Jumps to a sentence in the queue, or repeats the current one. */
  const jump = useCallback(
    (segment: NarrationSegment, isCurrent: boolean) => {
      if (isCurrent) {
        repeat();
        return;
      }
      void seek(documentId, segment.page, segment.index);
    },
    [seek, documentId, repeat],
  );

  /**
   * Reads only the passages the reader highlighted (feature 355).
   *
   * The page is re-supplied with just those passages, so the narrator reads
   * the highlights and nothing else. The page's own sentence numbering
   * changes with it, so the reader is moved to the start of the new text.
   */
  const readHighlightsOnly = useCallback(() => {
    const chosen = highlightedText ?? [];
    if (chosen.length === 0) return;
    const page = status.page;
    const text = chosen.join(' ');
    void supply(documentId, [{ page, text }]);
    void seek(documentId, page, 0);
    void play(documentId);
  }, [highlightedText, supply, seek, play, documentId, status.page]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Narration"
      className="fixed inset-0 z-50 flex flex-col bg-surface text-foreground"
    >
      <header className="flex items-center gap-3 border-b border-border px-6 py-3">
        <h2 className="text-sm font-medium">Narration</h2>
        <span className="text-xs text-muted-foreground">
          {status.document_id === '' ? 'Nothing is loaded' : `page ${status.page}`}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the narration view"
          className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-6">
        {/* The sentence being read. */}
        <section aria-label="The sentence being read" className="text-center">
          <p className="text-2xl leading-relaxed">
            {status.text === '' ? 'Nothing is being read.' : <KnownWordsText text={status.text} />}
          </p>
        </section>

        {/* The waveform of the sentence being read. */}
        <section aria-label="Waveform">
          <Waveform bars={currentBars} label="The sentence being read" />
        </section>

        {/* The transport. */}
        <section aria-label="Playback" className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => void skip(documentId, -1)}
            disabled={!status.queued}
            aria-label="Previous sentence"
            className="rounded-md border border-border p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>

          <button
            type="button"
            onClick={toggle}
            disabled={busy}
            aria-label={playing ? 'Pause' : 'Play'}
            className="rounded-md bg-accent px-4 py-2 text-accent-foreground transition-opacity disabled:opacity-40"
          >
            {playing ? (
              <Pause className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            ) : (
              <Play className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            )}
          </button>

          <button
            type="button"
            onClick={() => void skip(documentId, 1)}
            disabled={!status.queued}
            aria-label="Next sentence"
            className="rounded-md border border-border p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>

          <button
            type="button"
            onClick={repeat}
            disabled={status.page < 1}
            aria-label="Repeat the sentence"
            title="Read this sentence again"
            className="rounded-md border border-border p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <Repeat className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>

          <div className="flex items-center gap-1 rounded-md border border-border px-2 py-1">
            <Gauge className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.5} aria-hidden />
            <button
              type="button"
              onClick={() => changeSpeed(-1)}
              aria-label="Read more slowly"
              className="rounded px-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              −
            </button>
            <span className="min-w-[3.5rem] text-center text-xs tabular-nums">
              {status.speed.toFixed(2)}×
            </span>
            <button
              type="button"
              onClick={() => changeSpeed(1)}
              aria-label="Read faster"
              className="rounded px-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              +
            </button>
          </div>

          {voices.length > 0 && (
            <label className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground">
              <span>Voice</span>
              <select
                aria-label="Narration voice"
                value={selectedVoice || status.engine.voice}
                onChange={(event) => void selectVoice(event.target.value, documentId)}
                className="bg-transparent text-xs text-foreground outline-none"
              >
                {voices.map((voice) => (
                  <option key={voice.id} value={voice.id} disabled={!voice.installed}>
                    {voice.name} ({voiceAccentLabel(voice.accent)} ·{' '}
                    {engineDisplayName(voice.engine)})
                    {voice.installed ? '' : ' — not installed'}
                  </option>
                ))}
              </select>
            </label>
          )}

          {status.engine.available && (
            <span className="rounded bg-accent/10 px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-accent">
              {engineDisplayName(status.engine.backend)}
            </span>
          )}

          {isTauri() && !paradeeInstalled && (
            <button
              type="button"
              onClick={() => void installParadee(documentId)}
              disabled={installingParadee}
              className="rounded-md border border-accent px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50"
            >
              {installingParadee ? 'Installing Paradee 1.2…' : 'Install Paradee 1.2 (8.5 MB)'}
            </button>
          )}
        </section>

        {/* The queue. */}
        <section aria-label="Still to come" className="rounded-lg border border-border">
          <h3 className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
            <ListOrdered className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Still to come — {queue.length} {queue.length === 1 ? 'sentence' : 'sentences'}
          </h3>
          {queue.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted-foreground">
              Nothing is queued. Supply the page to the narrator first.
            </p>
          ) : (
            <ol className="divide-y divide-border">
              {queue.map((segment, offset) => {
                const isCurrent = offset === 0;
                return (
                  <li key={`${segment.page}:${segment.index}`}>
                    <button
                      type="button"
                      onClick={() => jump(segment, isCurrent)}
                      className="flex w-full items-start gap-3 px-3 py-2 text-left transition-colors hover:bg-muted"
                    >
                      <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">
                        {isCurrent ? 'reading' : `+${offset}`}
                      </span>
                      <span className="min-w-0 flex-1 text-sm">{segment.text}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {/* The highlights. */}
        {highlightedText !== undefined && (
          <section aria-label="Highlighted passages">
            <button
              type="button"
              onClick={readHighlightsOnly}
              disabled={highlightedText.length === 0}
              className="rounded-md border border-accent px-3 py-1.5 text-sm text-accent transition-colors hover:bg-accent/10 disabled:opacity-40"
            >
              Read only the {highlightedText.length} highlighted passages
            </button>
          </section>
        )}

        {/* The engine. */}
        <section aria-label="The speech engine" className="rounded-lg border border-border p-3">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Activity className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            The speech engine
          </h3>
          {selfTestError !== null && (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {selfTestError}
            </p>
          )}
          {selfTest !== null && (
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
              <Fact label="Backend" value={selfTest.backend} />
              <Fact label="Provider" value={selfTest.provider} />
              <Fact label="Model" value={selfTest.model_installed ? 'installed' : 'missing'} />
              <Fact
                label="Text frontend"
                value={selfTest.frontend_installed ? 'installed' : 'missing'}
              />
              <Fact
                label="One sentence"
                value={selfTest.sample_ms === null ? 'not measured' : `${selfTest.sample_ms} ms`}
              />
              <Fact label="Cached sentences" value={`${selfTest.cache_chunks}`} />
            </dl>
          )}
          {selfTest !== null && selfTest.reason !== null && (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {selfTest.reason}
            </p>
          )}
        </section>

        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The waveform: one bar per word, taller for a longer word.
 *
 * Drawn with plain elements rather than a canvas, because there is nothing
 * here that needs a canvas and a canvas in jsdom has no layout — a test could
 * not tell whether the bars were in the right places.
 */
function Waveform({ bars, label }: { bars: readonly number[]; label: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      className="flex h-16 items-end justify-center gap-px rounded-md border border-border bg-elevated px-2 py-1"
    >
      {bars.map((level, index) => (
        <span
          key={index}
          data-testid="waveform-bar"
          className="w-1 rounded-t bg-accent/70"
          style={{ height: `${Math.max(2, Math.round(level * 100))}%` }}
        />
      ))}
    </div>
  );
}

/** One labelled fact, with its value. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
