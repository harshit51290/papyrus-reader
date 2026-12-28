import { useEffect, useRef, useState } from 'react';
import { BatteryCharging, BatteryFull, BatteryLow, BatteryMedium } from 'lucide-react';
import {
  statusRows,
  type BatteryState,
  type StatusRow,
  type WindowChromeMode,
} from '@/lib/navigation';

/**
 * The status bar (features 150, 151, 152, 153).
 *
 * Four facts about where the reader is: the page and how many there are, the
 * zoom, the time and the battery. The first two are always there — they are
 * what the bar is *for*. The clock and the battery are the reader's choice,
 * and a battery the browser cannot report is not a row at all.
 *
 * Stateless with respect to persistence: it takes props and calls back, so the
 * persisted state stays owned by the preferences store.
 */
export interface StatusBarProps {
  /** The page on screen, 1-based. */
  page: number;
  /** Pages in the document. */
  pageCount: number;
  /** The scale in force. A fit mode may be overriding the reader's own zoom. */
  zoom: number;
  /** The battery, or `null` when the browser does not say. */
  battery?: BatteryState;
  /** Whether the clock is shown (feature 152). */
  showClock?: boolean;
  /** Whether the battery is shown (feature 153). */
  showBattery?: boolean;
  /** A fixed moment for the clock. The bar ticks by itself when this is absent. */
  now?: Date;
  /** How often the clock ticks, in milliseconds. */
  tickMs?: number;
}

/**
 * The bar itself.
 *
 * The `reader-chrome` class is on the root so the stylesheet can take the
 * whole chrome away in zen mode (feature 158) without this component knowing
 * anything about window modes.
 */
export function StatusBar({
  page,
  pageCount,
  zoom,
  battery,
  showClock = false,
  showBattery = false,
  now: fixedNow,
  tickMs = 30_000,
}: StatusBarProps) {
  const now = useClock(fixedNow, showClock, tickMs);
  // The browser's own battery unless the caller knows better. `undefined` means
  // "not told"; an explicit `null` means "told, and the answer is that the
  // browser does not say".
  const measured = useBattery(showBattery);
  const level = battery === undefined ? measured : battery;

  const rows = statusRows({
    page,
    pageCount,
    zoom,
    now,
    battery: level,
    showClock,
    showBattery,
  });

  return (
    <footer
      className="reader-status-bar reader-chrome flex shrink-0 items-center gap-4 border-t border-border bg-surface px-3 py-1 text-xs text-muted-foreground"
      aria-label="Status bar"
    >
      {rows.map((row) => (
        <StatusCell key={row.label} row={row} battery={level} />
      ))}
    </footer>
  );
}

/** One row: a label, and a value that carries its own unit. */
function StatusCell({ row, battery }: { row: StatusRow; battery: BatteryState }) {
  return (
    <span
      className="flex items-center gap-1 whitespace-nowrap"
      data-testid={`status-${row.label.toLowerCase()}`}
    >
      {row.label === 'Battery' && battery ? (
        <BatteryIcon level={battery.level} charging={battery.charging} />
      ) : null}
      <span>{row.label}</span>
      <span className="tabular-nums text-foreground">{row.value}</span>
    </span>
  );
}

/** The battery's own glyph, so the row is a picture as well as a number. */
function BatteryIcon({ level, charging }: { level: number; charging: boolean }) {
  const Icon = charging
    ? BatteryCharging
    : level >= 0.75
      ? BatteryFull
      : level >= 0.4
        ? BatteryMedium
        : BatteryLow;
  return <Icon className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />;
}

/**
 * The moment the clock reads.
 *
 * A fixed moment wins over the ticking one: a test that wants a particular
 * time asks for it rather than waiting for the minute to turn.
 */
function useClock(fixed: Date | undefined, enabled: boolean, tickMs: number): Date {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (fixed || !enabled) return;
    const timer = window.setInterval(() => setNow(new Date()), Math.max(1000, tickMs));
    return () => window.clearInterval(timer);
  }, [fixed, enabled, tickMs]);

  return fixed ?? now;
}

/**
 * The browser's battery, or `null` when it does not say.
 *
 * The API is not in every browser and is absent from the desktop webview on
 * some platforms, so the absence is a normal answer rather than an error:
 * the row is simply not there.
 */
function useBattery(enabled: boolean): BatteryState {
  const [battery, setBattery] = useState<BatteryState>(null);
  const managerRef = useRef<BatteryManager | null>(null);

  useEffect(() => {
    if (!enabled || !isNavigatorWithBattery(navigator)) return;

    let cancelled = false;

    const read = () => {
      const manager = managerRef.current;
      if (cancelled || !manager) return;
      setBattery({ level: manager.level, charging: manager.charging });
    };

    void navigator
      .getBattery()
      .then((manager) => {
        if (cancelled) return;
        managerRef.current = manager;
        read();
        manager.addEventListener('levelchange', read);
        manager.addEventListener('chargingchange', read);
      })
      .catch(() => {
        // A browser that cannot report a battery says nothing about it, and
        // that is the honest answer: the row is absent, not empty.
      });

    return () => {
      cancelled = true;
      const manager = managerRef.current;
      manager?.removeEventListener('levelchange', read);
      manager?.removeEventListener('chargingchange', read);
      managerRef.current = null;
    };
  }, [enabled]);

  return battery;
}

/** The slice of the Battery Status API this bar reads. */
interface BatteryManager extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

/** A navigator that can report its battery. */
interface NavigatorWithBattery extends Navigator {
  getBattery(): Promise<BatteryManager>;
}

/**
 * Whether this browser can report its battery.
 *
 * A guard rather than a cast: the API is missing from some browsers, and
 * asking for it when it is not there throws.
 */
function isNavigatorWithBattery(value: Navigator): value is NavigatorWithBattery {
  return 'getBattery' in value && typeof value.getBattery === 'function';
}

/**
 * Keeps the window's chrome in step with the reader's window mode (features
 * 157, 158).
 *
 * Renders nothing. What it does is write two attributes on the document
 * element: the mode, and whether the chrome is currently revealed. The
 * stylesheet reads them, so the hiding and the fading are CSS and the
 * decision is one place.
 *
 * Zen mode reveals itself on a mouse move: the reader who moves the mouse is
 * looking for something, and a reader who cannot find the toolbar cannot get
 * out of zen mode either.
 */
export interface ChromeRevealProps {
  /** The window's chrome mode. */
  mode: WindowChromeMode;
  /** How long the chrome stays out after the mouse stops moving. */
  idleMs?: number;
}

export function ChromeReveal({ mode, idleMs = 2000 }: ChromeRevealProps) {
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.chromeMode = mode;

    if (mode !== 'zen') {
      delete root.dataset.chromeRevealed;
      return;
    }

    let timer: number | undefined;

    const reveal = () => {
      root.dataset.chromeRevealed = 'true';
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        delete root.dataset.chromeRevealed;
      }, idleMs);
    };

    reveal();
    window.addEventListener('mousemove', reveal);
    window.addEventListener('keydown', reveal);
    window.addEventListener('focusin', reveal);
    window.addEventListener('touchstart', reveal, { passive: true });

    return () => {
      window.removeEventListener('mousemove', reveal);
      window.removeEventListener('keydown', reveal);
      window.removeEventListener('focusin', reveal);
      window.removeEventListener('touchstart', reveal);
      if (timer !== undefined) window.clearTimeout(timer);
      delete root.dataset.chromeRevealed;
    };
  }, [mode, idleMs]);

  return null;
}
