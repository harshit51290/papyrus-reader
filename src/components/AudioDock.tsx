import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Volume2, X } from 'lucide-react';
import { useReader } from '@/store/reader';
import { usePrefs } from '@/store/prefs';
import { POLL_INTERVAL_MS, useNarration } from '@/store/narration';
import {
  SPEED_STEPS,
  canResumeFollow,
  isTauri,
  plainNarrationMessage,
  speedLabel,
  voiceAccentLabel,
  type NarrationState,
} from '@/lib/narration';
import { SleepTimerMenu } from '@/components/SleepTimerMenu';

const STATE_LABEL: Record<NarrationState, string> = {
  idle: 'Not reading',
  playing: 'Reading',
  paused: 'Paused',
  exhausted: 'Nothing more loaded — turn the page',
};

/**
 * Closeable bottom audio dock (feature 305).
 *
 * When hidden, renders a compact floating reopen pill so the reader can bring
 * narration back in one click without permanently sacrificing vertical space.
 */
export function AudioDock() {
  const document = useReader((state) => state.document);
  const page = useReader((state) => state.page);
  const pageCount = useReader((state) => state.pageCount);
  const outline = useReader((state) => state.outline);
  const audioDockOpen = usePrefs((state) => state.audioDockOpen);
  const setAudioDockOpen = usePrefs((state) => state.setAudioDockOpen);

  const status = useNarration((state) => state.status);
  const busy = useNarration((state) => state.busy);
  const error = useNarration((state) => state.error);
  const follow = useNarration((state) => state.follow);
  const voices = useNarration((state) => state.voices);
  const selectedVoice = useNarration((state) => state.selectedVoice);
  const paradeeInstalled = useNarration((state) => state.paradeeInstalled);
  const installingParadee = useNarration((state) => state.installingParadee);

  const play = useNarration((state) => state.play);
  const pause = useNarration((state) => state.pause);
  const stop = useNarration((state) => state.stop);
  const skip = useNarration((state) => state.skip);
  const setSpeed = useNarration((state) => state.setSpeed);
  const refresh = useNarration((state) => state.refresh);
  const loadEngineInfo = useNarration((state) => state.loadEngineInfo);
  const loadVoices = useNarration((state) => state.loadVoices);
  const selectVoice = useNarration((state) => state.selectVoice);
  const installParadee = useNarration((state) => state.installParadee);
  const availability = useNarration((state) => state.availability);
  const resumeFollow = useNarration((state) => state.resumeFollow);

  const documentId = document?.id ?? '';
  const sound = status.state === 'playing';
  const shown = availability();
  const showFollow = canResumeFollow(follow);
  const pollInFlight = useRef(false);
  const [closingHint, setClosingHint] = useState(false);

  const chapterEndPage = useMemo(() => {
    if (outline.length === 0) return null;
    const next = outline.find((entry) => entry.page_number > page);
    return next ? next.page_number - 1 : pageCount;
  }, [outline, page, pageCount]);

  const engineLoaded = useRef(false);
  useEffect(() => {
    if (engineLoaded.current || !isTauri()) return;
    engineLoaded.current = true;
    void loadEngineInfo();
  }, [loadEngineInfo]);

  useEffect(() => {
    if (!documentId || !isTauri()) return;
    void loadVoices(documentId);
  }, [documentId, loadVoices]);

  const poll = useCallback(() => {
    if (!documentId || pollInFlight.current) return;
    pollInFlight.current = true;
    void refresh(documentId).finally(() => {
      pollInFlight.current = false;
    });
  }, [documentId, refresh]);

  useEffect(() => {
    if (!documentId || !sound) return;
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [documentId, poll, sound]);

  if (!documentId) return null;

  if (!audioDockOpen) {
    return (
      <button
        type="button"
        onClick={() => setAudioDockOpen(true)}
        aria-label="Show listening bar"
        title="Show listening bar"
        className="fixed bottom-3 right-3 z-30 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground shadow-md hover:bg-muted"
      >
        <Volume2 className="h-3.5 w-3.5 text-accent" aria-hidden />
        {sound ? 'Listening…' : 'Listen'}
      </button>
    );
  }

  const transport = (delta: number) => () => {
    void skip(documentId, delta);
  };

  return (
    <div
      role="region"
      aria-label="Read aloud"
      className="relative z-30 flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-border bg-surface/95 px-3 py-2 text-sm backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={() => (sound ? void pause(documentId) : void play(documentId))}
        disabled={busy || (!sound && !shown.usable && status.state !== 'paused')}
        aria-label={sound ? 'Pause' : status.state === 'paused' ? 'Resume' : 'Read aloud'}
        className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-accent-foreground shadow-sm hover:opacity-90 disabled:opacity-40"
      >
        {sound ? 'Pause' : status.state === 'paused' ? 'Resume' : 'Play'}
      </button>

      <button
        type="button"
        onClick={transport(-1)}
        disabled={!status.queued}
        aria-label="Previous sentence"
        className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
      >
        <span aria-hidden="true">−1</span>
      </button>

      <button
        type="button"
        onClick={transport(1)}
        disabled={!status.queued}
        aria-label="Next sentence"
        className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
      >
        <span aria-hidden="true">+1</span>
      </button>

      <button
        type="button"
        onClick={() => void stop(documentId)}
        disabled={!status.queued}
        className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
      >
        Stop
      </button>

      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>Speed</span>
        <select
          value={status.speed}
          onChange={(event) => void setSpeed(documentId, Number(event.target.value))}
          className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
        >
          {SPEED_STEPS.map((speed) => (
            <option key={speed} value={speed}>
              {speedLabel(speed)}
            </option>
          ))}
        </select>
      </label>

      {voices.length > 0 && (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>Voice</span>
          <select
            aria-label="Narration voice"
            value={selectedVoice || status.engine.voice}
            onChange={(event) => void selectVoice(event.target.value, documentId)}
            className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
          >
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id} disabled={!voice.installed}>
                {voice.name} ({voiceAccentLabel(voice.accent)}){voice.installed ? '' : ' — not yet'}
              </option>
            ))}
          </select>
        </label>
      )}

      {isTauri() && !paradeeInstalled && (
        <button
          type="button"
          onClick={() => void installParadee(documentId)}
          disabled={installingParadee}
          className="rounded-md border border-accent px-2 py-1 text-xs font-medium text-accent hover:bg-accent/10 disabled:opacity-50"
        >
          {installingParadee ? 'Adding the voice…' : 'Add the voice (8.5 MB)'}
        </button>
      )}

      <span
        role={error ? 'alert' : !shown.usable ? 'status' : undefined}
        className={`min-w-[8rem] flex-1 truncate text-xs ${error ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {error
          ? plainNarrationMessage(error)
          : status.text ||
            (shown.usable
              ? STATE_LABEL[status.state]
              : !isTauri() && status.engine.reason?.includes('not been loaded')
                ? 'Listening works in the desktop app. In the browser, you can still read along.'
                : shown.detail)}
      </span>

      <SleepTimerMenu
        currentPage={page}
        chapterEndPage={chapterEndPage}
        onExpire={() => void stop(documentId)}
      />

      {showFollow && (
        <button
          type="button"
          onClick={resumeFollow}
          className="rounded-md border border-accent px-2 py-1 text-xs text-accent"
        >
          Follow the voice
        </button>
      )}

      {shown.usable && (
        <span className="text-xs text-muted-foreground">{STATE_LABEL[status.state]}</span>
      )}

      <button
        type="button"
        onClick={() => {
          setClosingHint(true);
          setAudioDockOpen(false);
        }}
        aria-label="Hide listening bar"
        title={closingHint ? 'Listening bar hidden' : 'Hide listening bar'}
        className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
