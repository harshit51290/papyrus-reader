import { Bold, Focus, Gauge, Timer } from 'lucide-react';
import { formatReadingTime, formatWordCount, type ReadingEstimate } from '@/lib/reading';

/**
 * The reading-modes strip (features 133–137, 142–144).
 *
 * A compact row under the reader's toolbar that turns the reading modes on
 * and off and says what the document costs the reader in time.
 *
 * ## Stateless with respect to persistence
 *
 * Everything here is a prop and a callback. The bar does not read the
 * preferences store and does not write to it: a reading mode is a *view*
 * preference, and the store that owns persisted state is shared by every
 * slice. Wiring the bar straight into the store would make it the second
 * owner of the same keys, and the two would disagree the moment one of them
 * changed a default.
 *
 * ## The number carries its assumption
 *
 * "12 min" on its own is not information. The estimate depends on a reading
 * speed, so the speed is printed next to it — and the reader can change that
 * speed by calibrating, which is what makes the number theirs rather than
 * an average stranger's.
 */
export interface ReadingModesBarProps {
  /** Whether bionic reading is on (feature 142). */
  readonly bionic: boolean;
  /** Called when the reader turns bionic reading on or off. */
  readonly onBionicChange: (enabled: boolean) => void;
  /** How strongly the word beginnings are bolded, in `[0, 1]` (feature 143). */
  readonly bionicIntensity: number;
  /** Called when the reader changes the bionic intensity. */
  readonly onBionicIntensityChange: (intensity: number) => void;
  /** Whether focus mode is on (feature 144). */
  readonly focusMode: boolean;
  /** Called when the reader turns focus mode on or off. */
  readonly onFocusModeChange: (enabled: boolean) => void;
  /** The document's reading-time estimate, with the speed it assumes. */
  readonly estimate: ReadingEstimate;
  /** Called when the reader opens the speed reader (feature 138). */
  readonly onStartRsvp?: () => void;
  /** Called when the reader opens the speed calibration (feature 137). */
  readonly onCalibrate?: () => void;
}

export function ReadingModesBar({
  bionic,
  onBionicChange,
  bionicIntensity,
  onBionicIntensityChange,
  focusMode,
  onFocusModeChange,
  estimate,
  onStartRsvp,
  onCalibrate,
}: ReadingModesBarProps) {
  const intensityPercent = Math.round(Math.min(1, Math.max(0, bionicIntensity)) * 100);

  return (
    <div
      role="group"
      aria-label="Reading modes"
      className="reader-chrome flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border bg-surface/50 px-3 py-1.5 text-xs"
    >
      {/*
        A toggle rather than a checkbox: the mode is on or off, and the
        pressed state is what a screen reader announces for it.
      */}
      <button
        type="button"
        onClick={() => onBionicChange(!bionic)}
        aria-pressed={bionic}
        aria-label="Bionic reading"
        title="Bold the beginning of every word"
        className={[
          'flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors',
          bionic
            ? 'bg-accent/10 text-accent'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        ].join(' ')}
      >
        <Bold className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        Bionic
      </button>

      {bionic && (
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <span className="sr-only">Bionic intensity</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={intensityPercent}
            onChange={(event) => onBionicIntensityChange(Number(event.target.value) / 100)}
            aria-label="Bionic intensity"
            className="w-24 accent-accent"
          />
          <span className="w-9 tabular-nums">{intensityPercent}%</span>
        </label>
      )}

      <button
        type="button"
        onClick={() => onFocusModeChange(!focusMode)}
        aria-pressed={focusMode}
        aria-label="Focus mode"
        title="Dim everything except the paragraph you are reading"
        className={[
          'flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors',
          focusMode
            ? 'bg-accent/10 text-accent'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        ].join(' ')}
      >
        <Focus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
        Focus
      </button>

      {onStartRsvp && (
        <button
          type="button"
          onClick={onStartRsvp}
          aria-label="Speed read"
          title="Read one word at a time"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Gauge className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Speed read
        </button>
      )}

      {onCalibrate && (
        <button
          type="button"
          onClick={onCalibrate}
          aria-label="Calibrate reading speed"
          title="Time yourself reading a short passage"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Timer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Calibrate
        </button>
      )}

      <div className="ml-auto flex items-center gap-3 text-muted-foreground">
        <span data-reading-words>{formatWordCount(estimate.words)}</span>
        {/*
          The speed is printed next to the estimate on purpose: the minutes
          are only meaningful against the reading speed they were computed
          with, and a bare number hides that.
        */}
        <span data-reading-time>
          {formatReadingTime(estimate.minutes)} at {estimate.wpm} wpm
        </span>
      </div>
    </div>
  );
}
