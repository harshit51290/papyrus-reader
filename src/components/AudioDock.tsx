import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useReader } from '@/store/reader';
import { POLL_INTERVAL_MS, useNarration } from '@/store/narration';
import { SPEED_STEPS, canResumeFollow, speedLabel, type NarrationState } from '@/lib/narration';
import { SleepTimerMenu } from '@/components/SleepTimerMenu';

/**
 * The audio dock (feature 305).
 *
 * A single self-closing element, mounted once by the shell:
 *
 * ```tsx
 * <AudioDock />
 * ```
 *
 * It needs no props and no context. It reads the open document from the reader
 * store, which is the one thing every slice already agrees on, so adding it does
 * not change any signature the orchestrator has to thread through the tree.
 *
 * ## Why the polling rather than an event
 *
 * The playhead lives in the backend, because that is where the synthesised
 * audio is: the elapsed time of the current sentence is measured against the
 * audio that is actually coming out of the device. Polling at four times a second
 * costs one small IPC call and gives a highlight that moves with the voice to
 * within a quarter second, which is below the threshold at which a reader
 * notices lag. The alternative — the backend pushing — would mean an event
 * channel and a listener lifecycle for a number that changes four times a
 * second anyway.
 *
 * Polling stops the moment nothing is playing, so a reader who is not listening
 * pays nothing for it.
 */

/** Shortest readable label for each transport state. */
const STATE_LABEL: Record<NarrationState, string> = {
  idle: 'Not reading',
  playing: 'Reading',
  paused: 'Paused',
  exhausted: 'End of supplied pages',
};

export function AudioDock() {
  const document = useReader((state) => state.document);
  const page = useReader((state) => state.page);
  const pageCount = useReader((state) => state.pageCount);
  const outline = useReader((state) => state.outline);
  const status = useNarration((state) => state.status);
  const busy = useNarration((state) => state.busy);
  const error = useNarration((state) => state.error);
  const follow = useNarration((state) => state.follow);

  const play = useNarration((state) => state.play);
  const pause = useNarration((state) => state.pause);
  const stop = useNarration((state) => state.stop);
  const skip = useNarration((state) => state.skip);
  const setSpeed = useNarration((state) => state.setSpeed);
  const refresh = useNarration((state) => state.refresh);
  const loadEngineInfo = useNarration((state) => state.loadEngineInfo);
  const availability = useNarration((state) => state.availability);
  const resumeFollow = useNarration((state) => state.resumeFollow);

  const documentId = document?.id ?? '';
  const sound = status.state === 'playing';
  const shown = availability();
  const show = canResumeFollow(follow);

  /**
   * The last page of the chapter the reader is in.
   *
   * A chapter ends where the next outline entry begins. A document with no
   * outline has no chapters, so the end-of-chapter timer is not offered.
   */
  const chapterEndPage = useMemo(() => {
    if (outline.length === 0) return null;
    const next = outline.find((entry) => entry.page_number > page);
    return next ? next.page_number - 1 : pageCount;
  }, [outline, page, pageCount]);

  // Read the engine once on mount so the dock can say *why* playback is
  // unavailable before the reader has pressed anything. Without this the bar
  // would render an empty-looking transport and the reason would only appear
  // after a failure.
  const engineLoaded = useRef(false);
  useEffect(() => {
    if (engineLoaded.current) return;
    engineLoaded.current = true;
    void loadEngineInfo();
  }, [loadEngineInfo]);

  const poll = useCallback(() => {
    if (documentId) void refresh(documentId);
  }, [documentId, refresh]);

  useEffect(() => {
    if (!documentId || !sound) return;
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [documentId, poll, sound]);

  if (!documentId) return null;

  const transport = (delta: number) => () => {
    void skip(documentId, delta);
  };

  return (
    <div
      // A `region` rather than a bare `div`: the dock is a landmark a reader can
      // jump to, and it needs an accessible name that says what it is for.
      role="region"
      aria-label="Read aloud"
      className="relative z-20 flex shrink-0 items-center gap-3 border-t border-border bg-surface px-4 py-2 text-sm"
    >
      {/* Features 251-254: play, pause, resume and stop — the dock's transport. */}
      <button
        type="button"
        onClick={() => (sound ? void pause(documentId) : void play(documentId))}
        disabled={busy || (!sound && !shown.usable && status.state !== 'paused')}
        aria-label={sound ? 'Pause' : status.state === 'paused' ? 'Resume' : 'Read aloud'}
        className="rounded-md bg-accent px-3 py-1 text-accent-foreground disabled:opacity-40"
      >
        {sound ? 'Pause' : status.state === 'paused' ? 'Resume' : 'Play'}
      </button>

      <button
        type="button"
        onClick={transport(-1)}
        disabled={!status.queued}
        aria-label="Previous sentence"
        className="rounded-md border border-border px-2 py-1 disabled:opacity-40"
      >
        <span aria-hidden="true">−1</span>
      </button>

      <button
        type="button"
        onClick={transport(1)}
        disabled={!status.queued}
        aria-label="Next sentence"
        className="rounded-md border border-border px-2 py-1 disabled:opacity-40"
      >
        <span aria-hidden="true">+1</span>
      </button>

      <button
        type="button"
        onClick={() => void stop(documentId)}
        disabled={!status.queued}
        className="rounded-md border border-border px-2 py-1 disabled:opacity-40"
      >
        Stop
      </button>

      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>Speed</span>
        <select
          value={status.speed}
          onChange={(event) => void setSpeed(documentId, Number(event.target.value))}
          className="rounded-md border border-border bg-background px-1.5 py-1 text-foreground"
        >
          {SPEED_STEPS.map((speed) => (
            <option key={speed} value={speed}>
              {speedLabel(speed)}
            </option>
          ))}
        </select>
      </label>

      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {status.text || shown.detail}
      </span>

      {/* Features 291-293: the sleep timer for read-aloud. */}
      <SleepTimerMenu
        currentPage={page}
        chapterEndPage={chapterEndPage}
        onExpire={() => void stop(documentId)}
      />

      {show && (
        <button
          type="button"
          onClick={resumeFollow}
          className="rounded-md border border-accent px-2 py-1 text-xs text-accent"
        >
          Follow the voice
        </button>
      )}

      <span className="text-xs text-muted-foreground">
        {shown.usable ? STATE_LABEL[status.state] : shown.headline}
      </span>

      {!shown.usable && (
        // Announced rather than merely drawn: a disabled play button with no
        // explanation is worse than no button, because the reader cannot tell
        // whether the app is broken or they are.
        <span role="status" className="max-w-xs truncate text-xs text-muted-foreground">
          {shown.detail}
        </span>
      )}

      {error && (
        <span role="alert" className="max-w-xs truncate text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
