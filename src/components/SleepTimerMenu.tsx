import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import {
  SLEEP_TIMER_MINUTES,
  sleepTimerChoiceLabel,
  sleepTimerDeadline,
  sleepTimerExpired,
  sleepTimerFadeGain,
  sleepTimerRemaining,
  sleepTimerRemainingLabel,
  type SleepTimerChoice,
} from '@/lib/readerTools';

/**
 * The sleep timer for read-aloud (features 291–293).
 *
 * The reader sets "15 minutes" and the timer expires at a *time*. The
 * deadline is stored, not a countdown: a deadline survives a reload and a
 * backgrounded window, and a counter that was counting down while the window
 * was in the background would have run out hours before the reader came back.
 *
 * The deadline is therefore kept in local storage under its own key. The
 * shared preferences store belongs to the orchestrator, and a slice that adds
 * a persisted key there collides with every other slice that does the same.
 *
 * ## The fade-out needs a gain the narration stack does not have
 *
 * The ramp from full volume to silence is computed here and handed to
 * `onFade`, and it is the shape of the ramp that is tested. There is no
 * volume control in the narration pipeline yet — `setSpeed` is the only
 * gain-like knob it has, and it is not one — so the audible fade is wired by
 * the orchestrator, not by this component.
 */

export interface SleepTimerMenuProps {
  /** The page on screen, for the end-of-chapter timer. */
  currentPage?: number;
  /** The last page of the current chapter, or null when there is no chapter. */
  chapterEndPage?: number | null;
  /** Called once when the timer expires. */
  onExpire?: () => void;
  /** Called with the output level during the fade-out: 1 is full, 0 is silent. */
  onFade?: (gain: number) => void;
}

/** Where the running timer is kept between sessions. */
const STORAGE_KEY = 'papyrus.sleepTimer';

/** The timer as it is stored: a choice and, for a timed timer, a deadline. */
interface StoredTimer {
  choice: SleepTimerChoice;
  deadline: number | null;
}

/**
 * Reads a stored timer.
 *
 * Local storage is untrusted input: it survives between versions of the app
 * and can be edited by hand, so a shape it no longer recognises is discarded
 * rather than half-believed.
 */
function readStoredTimer(): StoredTimer | null {
  if (typeof window === 'undefined') return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    // A browser that refuses local storage still gets a working timer; it
    // just does not survive a reload.
    return null;
  }
  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const record = parsed as Record<string, unknown>;
  const choice = record.choice;
  if (typeof choice !== 'object' || choice === null) return null;

  const kind = (choice as Record<string, unknown>).kind;
  if (kind === 'off') return { choice: { kind: 'off' }, deadline: null };
  if (kind === 'chapter') return { choice: { kind: 'chapter' }, deadline: null };
  if (kind === 'minutes') {
    const minutes = (choice as Record<string, unknown>).minutes;
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return null;
    const deadline = record.deadline;
    if (typeof deadline !== 'number' || !Number.isFinite(deadline)) return null;
    return { choice: { kind: 'minutes', minutes }, deadline };
  }
  return null;
}

/** Keeps the running timer in local storage. */
function writeStoredTimer(stored: StoredTimer | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (stored === null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Losing the timer across a reload is a smaller failure than a timer
    // that throws while the reader is trying to set one.
  }
}

export function SleepTimerMenu({
  currentPage = 0,
  chapterEndPage = null,
  onExpire,
  onFade,
}: SleepTimerMenuProps) {
  const [choice, setChoice] = useState<SleepTimerChoice>({ kind: 'off' });
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);

  /**
   * Whether the expiry has already been reported.
   *
   * A ref rather than state, because the report must happen exactly once: a
   * React effect that runs twice would stop the narration twice and start it
   * again in between.
   */
  const firedRef = useRef(false);

  // Restore a timer that was running when the window was last closed.
  useEffect(() => {
    const stored = readStoredTimer();
    if (stored === null) return;
    setChoice(stored.choice);
    setDeadline(stored.deadline);
  }, []);

  // Keep the stored timer in step with the running one.
  useEffect(() => {
    if (choice.kind === 'off') {
      writeStoredTimer(null);
      return;
    }
    writeStoredTimer({ choice, deadline });
  }, [choice, deadline]);

  // The clock only runs while a timed timer is running.
  useEffect(() => {
    if (choice.kind !== 'minutes') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [choice]);

  // A new timer has not expired yet.
  useEffect(() => {
    firedRef.current = false;
  }, [choice, deadline]);

  /**
   * The expiry, and the fade-out that leads to it.
   *
   * The timed timer expires at its deadline; the end-of-chapter timer
   * expires when the reader reaches the chapter's last page, which is a
   * position in the document rather than a moment in time.
   */
  useEffect(() => {
    if (firedRef.current) return;

    if (choice.kind === 'minutes' && deadline !== null) {
      if (sleepTimerExpired(deadline, now)) {
        firedRef.current = true;
        onFade?.(0);
        setChoice({ kind: 'off' });
        setDeadline(null);
        onExpire?.();
        return;
      }
      onFade?.(sleepTimerFadeGain({ deadline, now }));
      return;
    }

    if (choice.kind === 'chapter' && chapterEndPage !== null && currentPage >= chapterEndPage) {
      firedRef.current = true;
      onFade?.(0);
      setChoice({ kind: 'off' });
      setDeadline(null);
      onExpire?.();
    }
  }, [now, choice, deadline, currentPage, chapterEndPage, onExpire, onFade]);

  /** Starts a timer of the given length. */
  const start = useCallback((minutes: number) => {
    const started = Date.now();
    setNow(started);
    setDeadline(sleepTimerDeadline(started, minutes));
    setChoice({ kind: 'minutes', minutes });
    setOpen(false);
  }, []);

  /** Stops the timer. */
  const stop = useCallback(() => {
    setChoice({ kind: 'off' });
    setDeadline(null);
    setOpen(false);
  }, []);

  const remaining = deadline === null ? 0 : sleepTimerRemaining(deadline, now);

  /** What the trigger shows. */
  const state = useMemo(() => {
    if (choice.kind === 'off') return 'Sleep timer';
    if (choice.kind === 'chapter') return 'End of chapter';
    return sleepTimerRemainingLabel(remaining);
  }, [choice, remaining]);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((isOpen) => !isOpen)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Sleep timer"
        title={`Sleep timer: ${sleepTimerChoiceLabel(choice)}`}
        className={[
          'flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors',
          choice.kind === 'off'
            ? 'text-muted-foreground hover:text-foreground'
            : 'border-accent text-accent',
        ].join(' ')}
      >
        <Timer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        <span className="tabular-nums">{state}</span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Sleep timer choices"
          className="absolute bottom-full right-0 z-50 mb-1 w-48 rounded-lg border border-border bg-elevated p-1 shadow-lg"
        >
          <p className="px-2 py-1 text-xs text-muted-foreground">
            {choice.kind === 'off'
              ? 'No sleep timer'
              : `Sleep timer: ${sleepTimerChoiceLabel(choice)}`}
          </p>

          {SLEEP_TIMER_MINUTES.map((minutes) => (
            <button
              key={minutes}
              type="button"
              role="menuitemradio"
              aria-checked={choice.kind === 'minutes' && choice.minutes === minutes}
              onClick={() => start(minutes)}
              className="block w-full rounded px-2 py-1 text-left text-sm text-foreground transition-colors hover:bg-muted"
            >
              {sleepTimerChoiceLabel({ kind: 'minutes', minutes })}
            </button>
          ))}

          <button
            type="button"
            role="menuitemradio"
            aria-checked={choice.kind === 'chapter'}
            onClick={() => {
              setChoice({ kind: 'chapter' });
              setDeadline(null);
              setOpen(false);
            }}
            className="block w-full rounded px-2 py-1 text-left text-sm text-foreground transition-colors hover:bg-muted"
          >
            {sleepTimerChoiceLabel({ kind: 'chapter' })}
          </button>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={choice.kind === 'off'}
            onClick={stop}
            className="block w-full rounded px-2 py-1 text-left text-sm text-foreground transition-colors hover:bg-muted"
          >
            Off
          </button>

          {choice.kind !== 'off' && (
            <>
              <hr className="my-1 border-border" />
              <button
                type="button"
                onClick={stop}
                aria-label="Cancel the sleep timer"
                className="block w-full rounded px-2 py-1 text-left text-sm text-foreground transition-colors hover:bg-muted"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
