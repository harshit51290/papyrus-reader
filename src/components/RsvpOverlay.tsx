import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import { wordsPerMinute, type WordsPerMinute } from '@/lib/reading';
import {
  CHUNK_SIZE_MAX,
  CHUNK_SIZE_MIN,
  RSVP_WPM_MAX,
  RSVP_WPM_MIN,
  RSVP_WPM_STEP,
  chunkWords,
  optimalRecognitionPoint,
  rsvpProgress,
  rsvpTiming,
  type RsvpChunk,
} from '@/lib/rsvp';

/**
 * The speed reader (features 138–141).
 *
 * A full-surface overlay that shows a few words at a time, parks the eye on
 * the optimal recognition point inside the first word, and advances on a
 * timer. It is the reading mode that makes a long document feel short, and
 * it is entirely offline: no network, no model, no voice — a clock and a
 * piece of text.
 *
 * ## The parent owns the settings
 *
 * The overlay owns the *transport* — which chunk is on screen and whether it
 * is playing — because that is transient and dies with the overlay. The
 * *settings* — the reading speed and the chunk size — belong to the parent,
 * because they are the reader's preferences and outlive the overlay. So the
 * overlay reports changes upward and never persists anything itself.
 *
 * ## Keyboard
 *
 * Space and the right arrow advance, the left arrow goes back, and Escape
 * closes. Keys are ignored while a form control has focus: the speed slider
 * uses Left and Right for its own value, and a reader adjusting the speed
 * should not be also flipping through the document.
 */
export interface RsvpOverlayProps {
  /**
   * The words to read, in order.
   *
   * Keep this array stable across renders (memoise it in the parent). The
   * overlay recomputes its chunks whenever the array identity changes.
   */
  readonly words: readonly string[];
  /** How many words are shown at once: 1, 2 or 3 (feature 140). */
  readonly chunkSize: number;
  /** The reading speed (feature 139). */
  readonly wpm: WordsPerMinute;
  /** Called when the reader changes the reading speed. */
  readonly onWpmChange: (wpm: WordsPerMinute) => void;
  /** Called when the reader changes the chunk size. */
  readonly onChunkSizeChange: (chunkSize: number) => void;
  /** Called when the reader closes the overlay. */
  readonly onClose: () => void;
}

export function RsvpOverlay({
  words,
  chunkSize,
  wpm,
  onWpmChange,
  onChunkSizeChange,
  onClose,
}: RsvpOverlayProps) {
  const chunks = useMemo(() => chunkWords(words, chunkSize), [words, chunkSize]);

  /**
   * A content signature for the deck.
   *
   * The deck is rebuilt whenever the `words` array identity changes, so
   * resetting the position on the array itself would restart the reader
   * mid-sentence every time the parent re-rendered. Resetting on the
   * *content* means a new document starts at the beginning and nothing else
   * does.
   */
  const deckKey = useMemo(() => chunks.map((chunk) => chunk.text).join('|'), [chunks]);

  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    setIndex(0);
    setPlaying(false);
  }, [deckKey]);

  const lastIndex = chunks.length - 1;

  const advance = useCallback(() => {
    // An empty deck has no last chunk, so the index must not be pushed to -1.
    setIndex((current) => (lastIndex < 0 ? 0 : Math.min(current + 1, lastIndex)));
  }, [lastIndex]);

  const retreat = useCallback(() => {
    setIndex((current) => Math.max(current - 1, 0));
  }, []);

  /**
   * The transport timer.
   *
   * The delay is the chunk's own reading time, so the deck runs at the speed
   * the reader asked for rather than at the speed the component happens to
   * tick at. The timer is torn down and rebuilt on every change, so a speed
   * change takes effect on the next chunk instead of after the current one.
   */
  useEffect(() => {
    if (!playing) return;
    if (lastIndex < 0 || index >= lastIndex) {
      setPlaying(false);
      return;
    }
    const chunk = chunks[index];
    const timer = setTimeout(() => setIndex((current) => current + 1), rsvpTiming(wpm, chunk));
    return () => clearTimeout(timer);
  }, [playing, index, wpm, chunks, lastIndex]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        advance();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        retreat();
      } else if (
        (event.key === ' ' || event.key === 'Spacebar') &&
        target?.tagName !== 'BUTTON'
      ) {
        event.preventDefault();
        event.stopPropagation();
        advance();
      }
    }

    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [advance, retreat, onClose]);

  const chunk = chunks[index];
  const progress = rsvpProgress(chunks, index);
  const empty = chunks.length === 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Speed reader"
      className="fixed inset-0 z-50 flex flex-col bg-surface text-foreground"
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium">Speed reader</h2>
        <span className="text-xs tabular-nums text-muted-foreground" data-rsvp-position>
          {empty ? 'nothing to read' : `chunk ${index + 1} of ${chunks.length}`}
        </span>

        <div className="flex-1" />

        <button
          type="button"
          onClick={onClose}
          aria-label="Close speed reader"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center px-6">
        {empty ? (
          <p className="text-sm text-muted-foreground">There is no text to read on this page.</p>
        ) : (
          <div
            className="w-full max-w-3xl rounded-lg border border-border bg-elevated px-6 py-12"
            data-rsvp-chunk
          >
            {/*
              Feature 852: the chunk is the caption. Large type, wide tracking
              and a fixed reading band, because a word flashed at 300 wpm is
              read by shape as much as by letter.
            */}
            <p className="text-center text-4xl leading-relaxed tracking-wide">
              {renderChunk(chunk)}
            </p>
          </div>
        )}
      </div>

      <footer className="border-t border-border px-4 py-3">
        <div
          role="progressbar"
          aria-label="Reading progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="h-1 w-full overflow-hidden rounded bg-muted"
        >
          <div className="h-full rounded bg-accent" style={{ width: `${progress * 100}%` }} />
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={retreat}
              disabled={empty || index <= 0}
              aria-label="Previous chunk"
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>

            <button
              type="button"
              onClick={() => setPlaying(!playing)}
              disabled={empty}
              aria-label={playing ? 'Pause' : 'Play'}
              className="rounded-md bg-accent p-1.5 text-accent-foreground disabled:opacity-40"
            >
              {playing ? (
                <Pause className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              ) : (
                <Play className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              )}
            </button>

            <button
              type="button"
              onClick={advance}
              disabled={empty || index >= lastIndex}
              aria-label="Next chunk"
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>Speed</span>
            <input
              type="range"
              min={RSVP_WPM_MIN}
              max={RSVP_WPM_MAX}
              step={RSVP_WPM_STEP}
              value={wpm}
              onChange={(event) => onWpmChange(wordsPerMinute(Number(event.target.value)))}
              aria-label="Reading speed in words per minute"
              className="w-36 accent-accent"
            />
            <span className="w-20 tabular-nums text-foreground">{wpm} wpm</span>
          </label>

          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span id="rsvp-chunk-size-label">Chunk</span>
            <div
              role="radiogroup"
              aria-labelledby="rsvp-chunk-size-label"
              className="inline-flex rounded-md border border-border p-0.5"
            >
              {chunkSizes().map((size) => (
                <button
                  key={size}
                  type="button"
                  role="radio"
                  aria-checked={chunkSize === size}
                  onClick={() => onChunkSizeChange(size)}
                  className={[
                    'rounded px-2 py-0.5 tabular-nums transition-colors',
                    chunkSize === size
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  ].join(' ')}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          <span className="ml-auto text-xs text-muted-foreground">
            Space or → to advance · ← to go back · Esc to close
          </span>
        </div>
      </footer>
    </div>
  );
}

/** The chunk sizes on offer: one, two or three words. */
function chunkSizes(): number[] {
  const sizes: number[] = [];
  for (let size = CHUNK_SIZE_MIN; size <= CHUNK_SIZE_MAX; size += 1) sizes.push(size);
  return sizes;
}

/**
 * Renders one chunk, with the focal character marked.
 *
 * The focal point is the optimal recognition point of the *first* word in
 * the chunk: in RSVP the eye is parked on one letter and the rest of the
 * chunk trails to the right of it, so the later words are peripheral rather
 * than something to look at.
 */
function renderChunk(chunk: RsvpChunk | undefined): ReactNode {
  if (!chunk || chunk.words.length === 0) return null;

  const [focal, ...trailing] = chunk.words;
  const orp = optimalRecognitionPoint(focal);
  const chars = Array.from(focal);
  const before = chars.slice(0, orp.characterIndex).join('');
  const at = chars[orp.characterIndex] ?? '';
  const after = chars.slice(orp.characterIndex + 1).join('');

  return (
    <>
      <span className="relative inline-block" data-rsvp-focal>
        <span>
          {before}
          <span
            data-rsvp-orp="true"
            className="rounded-sm bg-accent/30 px-0.5 text-foreground"
            title="Focal point"
          >
            {at}
          </span>
          {after}
        </span>
        {/*
          The guide line the reader's eye rests against. Positioned at the
          focal character's offset as a fraction of the word, so it lands on
          the same letter in a one-letter word and in a twelve-letter one.
        */}
        <span
          aria-hidden="true"
          data-rsvp-guide="true"
          className="pointer-events-none absolute inset-y-0 w-px bg-accent"
          style={{ left: `${orp.fraction * 100}%` }}
        />
      </span>

      {trailing.map((word, i) => (
        <span key={`${word}-${i}`}> {word}</span>
      ))}
    </>
  );
}
