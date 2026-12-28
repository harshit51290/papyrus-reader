/**
 * The system panel's store.
 *
 * One store for the whole surface: the performance report, the log, the
 * backups, the settings diff, the factory-reset preview and portable mode.
 * They are one reader-facing surface and eight separate round trips would
 * make it load eight times over.
 *
 * The shape follows `useStudyDashboard`: loaded data, `isLoading`, `error`,
 * an `isBrowserOnly` flag, and explicit actions that call the API layer. The
 * API wrappers in `@/lib/systemApi` carry the boundary validation; this store
 * carries only session state and never touches `invoke`.
 */

import { isTauri } from '@/lib/tauriEnv';
import { create } from 'zustand';
import {
  abOptOut,
  backupNow,
  crashReport,
  exportSettings,
  factoryReset,
  importSettings,
  listBackups,
  logs,
  maintenance,
  performance,
  portableMode,
  resetPreview,
  restoreBackup,
  setAbOptOut,
  setPortableMode,
  type Backup,
  type LogEntry,
  type LogLevel,
  type MaintenanceReport,
  type PerformanceSnapshot,
  type PortableMode,
  type ResetPreview,
  type SettingsDiff,
} from '@/lib/systemApi';

/** How many log entries the panel asks for. */
export const LOG_LIMIT = 200;

/** The levels the log filter offers, loudest first. */
export const LOG_LEVELS: readonly (LogLevel | null)[] = [
  null,
  'error',
  'warn',
  'info',
  'debug',
  'trace',
];

/** The label for each log filter, including the one that shows everything. */
export const LOG_LEVEL_LABELS: Readonly<Record<string, string>> = {
  all: 'Everything',
  error: 'Errors',
  warn: 'Warnings and errors',
  info: 'Information and worse',
  debug: 'Debug and worse',
  trace: 'Everything, including trace',
};

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Whether the Tauri bridge is present. */

export interface SystemState {
  /** The performance report, or null when it has not been read yet. */
  performance: PerformanceSnapshot | null;
  /** The log entries the filter currently shows. */
  logs: LogEntry[];
  /** The level the log is filtered at. Null means everything. */
  logLevel: LogLevel | null;
  /** The backups on disk, newest first. */
  backups: Backup[];
  /** What a factory reset would delete. */
  resetPreview: ResetPreview | null;
  /** Whether the app is portable, and where its configuration lives. */
  portable: PortableMode | null;
  /** The settings file the reader exported, ready to save. */
  exportedSettings: string | null;
  /** The diff an import would make, shown before the import is applied. */
  pendingDiff: SettingsDiff | null;
  /** What the last maintenance run did, or null when none has run. */
  maintenance: MaintenanceReport | null;
  /** The crash report the reader is looking at, or null. */
  crashReport: string | null;
  /**
   * Whether the reader has opted out of the app's experiments.
   *
   * Null means it has not been read yet, which is different from `false`: a
   * reader who has not answered the question is not the same as one who has
   * said they want to take part.
   */
  experimentsOptedOut: boolean | null;
  /**
   * How long the last page render took, in milliseconds.
   *
   * The renderer measures this and publishes it here; the Rust core has no
   * way to know how long a canvas took.
   */
  lastRenderMs: number | null;
  /** Whether a load is in flight. */
  isLoading: boolean;
  /** Whether a mutation is in flight. */
  isBusy: boolean;
  /** The last error, in words the reader can be shown. */
  error: string | null;
  /** The last thing that happened, in words the reader can be shown. */
  notice: string | null;
  /** Whether the app is running without the Rust core. */
  isBrowserOnly: boolean;

  /**
   * Loads everything the panel shows.
   *
   * Guards against a stale response overwriting a newer one: a reader
   * opening the panel twice fires two loads, and whichever resolved last
   * would win without this. A monotonically increasing request token is
   * bumped on every call, and only a response whose token is still the
   * latest is applied.
   */
  loadAll: () => Promise<void>;
  /** Re-reads the performance report. */
  refreshPerformance: () => Promise<void>;
  /** Sets the log filter and re-reads the log. */
  setLogLevel: (level: LogLevel | null) => Promise<void>;
  /** Re-reads the backups. */
  refreshBackups: () => Promise<void>;
  /** Re-reads the factory-reset preview. */
  loadResetPreview: () => Promise<void>;
  /** Re-reads the portable-mode report. */
  loadPortable: () => Promise<void>;
  /** Exports the settings and puts the file in `exportedSettings`. */
  exportSettings: () => Promise<void>;
  /** Works out what an import would change, without applying it. */
  previewImport: (json: string) => Promise<void>;
  /** Applies an import, after its diff has been shown. */
  applyImport: (json: string) => Promise<void>;
  /** Runs the factory reset, after its preview has been shown. */
  runFactoryReset: () => Promise<void>;
  /** Takes a backup now. */
  backupNow: () => Promise<void>;
  /** Restores a backup. */
  restoreBackup: (path: string) => Promise<void>;
  /** Turns portable mode on or off. */
  setPortableMode: (enabled: boolean) => Promise<void>;
  /**
   * Runs the database's own maintenance and records what it reclaimed.
   *
   * Feature 1006. The run is not destructive, but it does hold the database
   * for a moment, so it is a deliberate action rather than something that
   * happens on a timer.
   */
  runMaintenance: () => Promise<void>;
  /**
   * Builds the crash report and puts the text in `crashReport`.
   *
   * Feature 1011. Nothing is sent anywhere: the reader reads it, edits it and
   * copies it.
   */
  buildCrashReport: () => Promise<void>;
  /** Re-reads whether the reader has opted out of the experiments. */
  loadExperiments: () => Promise<void>;
  /** Sets the experiment opt-out and records the value now in force. */
  setExperimentsOptOut: (optedOut: boolean) => Promise<void>;
  /** Records how long the last page render took, in milliseconds. */
  reportRender: (milliseconds: number) => void;
  /** Clears the error and the notice. */
  clearMessages: () => void;
}

/**
 * The latest load's request token.
 *
 * Module-level rather than in the store: it is a guard against races, not
 * state the UI renders, and keeping it out of the store avoids a re-render
 * per load.
 */
let loadToken = 0;

export const useSystem = create<SystemState>()((set, get) => ({
  performance: null,
  logs: [],
  logLevel: null,
  backups: [],
  resetPreview: null,
  portable: null,
  exportedSettings: null,
  pendingDiff: null,
  maintenance: null,
  crashReport: null,
  experimentsOptedOut: null,
  lastRenderMs: null,
  isLoading: false,
  isBusy: false,
  error: null,
  notice: null,
  isBrowserOnly: !isTauri(),

  loadAll: async () => {
    const token = ++loadToken;
    set({ isLoading: true, error: null });
    const [snapshot, entries, backups, preview, portable, optedOut] = await Promise.allSettled([
      performance(),
      logs({ level: get().logLevel, limit: LOG_LIMIT }),
      listBackups(),
      resetPreview(),
      portableMode(),
      abOptOut(),
    ]);
    if (token !== loadToken) return;
    const errors: string[] = [];
    const pick = <T,>(res: PromiseSettledResult<T>, fallback: T): T => {
      if (res.status === 'fulfilled') return res.value;
      errors.push(message(res.reason));
      return fallback;
    };
    set({
      performance: pick(snapshot, get().performance),
      logs: pick(entries, get().logs),
      backups: pick(backups, get().backups),
      resetPreview: pick(preview, get().resetPreview),
      portable: pick(portable, get().portable),
      experimentsOptedOut: pick(optedOut, get().experimentsOptedOut),
      error: errors.length > 0 ? errors[0] : null,
      isLoading: false,
    });
  },

  refreshPerformance: async () => {
    try {
      const snapshot = await performance();
      set({ performance: snapshot, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setLogLevel: async (level) => {
    const token = ++loadToken;
    set({ logLevel: level });
    try {
      const entries = await logs({ level, limit: LOG_LIMIT });
      if (token !== loadToken) return;
      set({ logs: entries, error: null });
    } catch (e) {
      if (token !== loadToken) return;
      set({ error: message(e) });
    }
  },

  refreshBackups: async () => {
    try {
      const backups = await listBackups();
      set({ backups, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadResetPreview: async () => {
    try {
      const preview = await resetPreview();
      set({ resetPreview: preview, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  loadPortable: async () => {
    try {
      const portable = await portableMode();
      set({ portable, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  exportSettings: async () => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const exported = await exportSettings();
      set({ exportedSettings: exported, isBusy: false, notice: 'Settings exported.' });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  previewImport: async (json) => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const diff = await importSettings({ json, apply: false });
      set({ pendingDiff: diff, isBusy: false });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  applyImport: async (json) => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const diff = await importSettings({ json, apply: true });
      set({
        pendingDiff: diff,
        isBusy: false,
        notice: `Imported ${diff.changed.length} setting${diff.changed.length === 1 ? '' : 's'}.`,
      });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  runFactoryReset: async () => {
    set({ isBusy: true, error: null, notice: null });
    try {
      await factoryReset({ confirmed: true });
      set({ isBusy: false, notice: 'Everything listed was deleted.' });
      await get().loadAll();
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  backupNow: async () => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const taken = await backupNow();
      set({ isBusy: false, notice: `Backup taken at ${taken.created_at}.` });
      await get().refreshBackups();
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  restoreBackup: async (path) => {
    set({ isBusy: true, error: null, notice: null });
    try {
      await restoreBackup({ path });
      set({ isBusy: false, notice: 'The backup was restored.' });
      await get().loadAll();
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  setPortableMode: async (enabled) => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const portable = await setPortableMode({ enabled });
      set({
        portable,
        isBusy: false,
        notice: enabled
          ? 'Portable mode is on. It takes effect the next time the app starts.'
          : 'Portable mode is off. It takes effect the next time the app starts.',
      });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  reportRender: (milliseconds) => {
    set({ lastRenderMs: milliseconds });
  },

  runMaintenance: async () => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const report = await maintenance();
      const reclaimed = report.bytes_before - report.bytes_after;
      const sound =
        report.integrity_rows === 0
          ? 'The database is sound.'
          : `The integrity check found ${report.integrity_rows} problems.`;
      // The reclaimed figure is reported when it is positive and when it is
      // not: a run that grew the database is worth saying out loud.
      const space =
        reclaimed > 0
          ? `Reclaimed ${reclaimed} bytes.`
          : reclaimed < 0
            ? `The database grew by ${Math.abs(reclaimed)} bytes.`
            : 'The database did not change size.';
      set({
        maintenance: report,
        isBusy: false,
        notice: `Maintenance finished in ${report.elapsed_ms} ms. ${sound} ${space}`,
      });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  buildCrashReport: async () => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const text = await crashReport({ logLines: 200 });
      set({ crashReport: text, isBusy: false, notice: 'Crash report built. Nothing was sent.' });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  loadExperiments: async () => {
    try {
      const optedOut = await abOptOut();
      set({ experimentsOptedOut: optedOut, error: null });
    } catch (e) {
      set({ error: message(e) });
    }
  },

  setExperimentsOptOut: async (optedOut) => {
    set({ isBusy: true, error: null, notice: null });
    try {
      const stored = await setAbOptOut({ optedOut });
      set({
        experimentsOptedOut: stored,
        isBusy: false,
        notice: stored
          ? 'You have opted out of the experiments.'
          : 'You are taking part in the experiments again.',
      });
    } catch (e) {
      set({ error: message(e), isBusy: false });
    }
  },

  clearMessages: () => set({ error: null, notice: null }),
}));
