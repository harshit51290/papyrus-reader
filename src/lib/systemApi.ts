/**
 * Typed wrappers over the system command surface.
 *
 * Three rules hold across every function here, and each one exists because
 * the alternative produces a bug nobody can see:
 *
 * 1. **Object arguments only.** These cross the IPC boundary, where argument
 *    order is invisible.
 * 2. **Every response is `unknown` until parsed.** A field-by-field parser
 *    with a named error per field keeps a malformed payload from reaching
 *    the reader as if it were real.
 * 3. **The browser path is honest, not clever.** `npm run dev` runs with no
 *    Rust core behind it. Where the browser genuinely has nothing — no
 *    log, no backups, no measurements — the wrapper says so with an empty
 *    result or a null. Where the browser would have to *do* something it
 *    cannot do — write a settings file, delete a library, take a backup —
 *    the wrapper refuses, and says which command refused and why.
 *
 * The wire format is the Rust core's: snake_case field names, matching
 * every other command in the app.
 */

import { invoke } from '@tauri-apps/api/core';
import type { PapyrusUri } from '@/lib/uri';

/** How loud a log entry is. */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';

/** One line of the app's log. */
export interface LogEntry {
  /** When it happened. */
  timestamp: string;
  /** How loud it was. */
  level: LogLevel;
  /** Which part of the app said it. */
  target: string;
  /** What it said. */
  message: string;
}

/** What the app knows about its own size and speed. */
export interface PerformanceSnapshot {
  /** Bytes the process is using on the heap. Null means *not measured*. */
  heap_bytes: number | null;
  /** Bytes the full-text search index occupies. */
  index_bytes: number | null;
  /** Bytes of cached narration audio. */
  cache_bytes: number | null;
  /** How long the last page render took, in milliseconds. */
  last_render_ms: number | null;
  /** Bytes the database and its write-ahead log occupy on disk. */
  database_bytes: number | null;
}

/** One dated backup, and what it carries. */
export interface Backup {
  /** Where the file is. */
  path: string;
  /** When it was taken. */
  created_at: string;
  /** How big it is, in bytes. */
  size_bytes: number;
  /** The database schema it carries. */
  schema_version: number;
}

/** What an import would change. */
export interface SettingsDiff {
  /** Keys the import would set to a different value. */
  changed: string[];
  /** Keys the import would set to the value they already hold. */
  unchanged: string[];
  /** Keys the import refused, each with the reason. */
  rejected: [string, string][];
}

/** What a factory reset would delete. */
export interface ResetPreview {
  /** The library: documents, annotations, bookmarks, notes, study history. */
  database: boolean;
  /** The reader's stored preferences. */
  settings: boolean;
  /** Cached narration audio and rendered page images. */
  cache: boolean;
  /** The dated database backups. */
  backups: boolean;
}

/** Whether the app is running from a folder it travels with. */
export interface PortableMode {
  /** Whether the configuration lives beside the executable. */
  enabled: boolean;
  /** Where the configuration lives right now. */
  config_dir: string;
  /** Where it would live in portable mode. */
  portable_dir: string | null;
}

/**
 * What the maintenance run did (feature 1006).
 *
 * Every number is measured rather than estimated: the size before and the
 * size after are both read from the filesystem.
 */
export interface MaintenanceReport {
  /** Bytes the database and its write-ahead log occupied before. */
  bytes_before: number;
  /** Bytes they occupy after. */
  bytes_after: number;
  /** How long the run took, in milliseconds. */
  elapsed_ms: number;
  /** Whether the database's own optimiser ran. */
  optimizer_ran: boolean;
  /** How many integrity problems the check found. Zero means it is sound. */
  integrity_rows: number;
}

/** The URI the Rust core resolved, as it comes back over IPC. */
export type ResolvedUri = PapyrusUri;

/**
 * Whether the Tauri bridge is present.
 *
 * Duplicated from `api.ts` on purpose. `api.ts` re-exports this module, so
 * importing `isTauri` back from it would close an import cycle to save a
 * two-line predicate. Both copies carry this note; if one changes, change
 * both.
 */
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** The refusal a browser build gives, naming the command that was asked for. */
function browserRefusal(command: string): Promise<never> {
  return Promise.reject(
    new Error(`${command} needs the desktop app: there is no Rust core behind a browser`),
  );
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`system: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function optNum(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  return num(value, field);
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function strList(value: unknown, field: string): string[] {
  return arr(value, field).map((item, index) => str(item, `${field}[${index}]`));
}

const LOG_LEVELS: readonly LogLevel[] = ['error', 'warn', 'info', 'debug', 'trace'];

function logLevel(value: unknown, field: string): LogLevel {
  const text = str(value, field);
  const found = LOG_LEVELS.find((level) => level === text);
  if (!found) fail(field, `one of ${LOG_LEVELS.join(', ')}`);
  return found;
}

function parseLogEntry(raw: unknown, field: string): LogEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    timestamp: str(raw.timestamp, `${field}.timestamp`),
    level: logLevel(raw.level, `${field}.level`),
    target: str(raw.target, `${field}.target`),
    message: str(raw.message, `${field}.message`),
  };
}

function parseBackup(raw: unknown, field: string): Backup {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    path: str(raw.path, `${field}.path`),
    created_at: str(raw.created_at, `${field}.created_at`),
    size_bytes: num(raw.size_bytes, `${field}.size_bytes`),
    schema_version: num(raw.schema_version, `${field}.schema_version`),
  };
}

function parsePerformance(raw: unknown, field: string): PerformanceSnapshot {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    heap_bytes: optNum(raw.heap_bytes, `${field}.heap_bytes`),
    index_bytes: optNum(raw.index_bytes, `${field}.index_bytes`),
    cache_bytes: optNum(raw.cache_bytes, `${field}.cache_bytes`),
    last_render_ms: optNum(raw.last_render_ms, `${field}.last_render_ms`),
    database_bytes: optNum(raw.database_bytes, `${field}.database_bytes`),
  };
}

function parseSettingsDiff(raw: unknown, field: string): SettingsDiff {
  if (!isRecord(raw)) fail(field, 'an object');
  const changed = strList(raw.changed, `${field}.changed`);
  const unchanged = strList(raw.unchanged, `${field}.unchanged`);
  const rejected = arr(raw.rejected, `${field}.rejected`).map((entry, index) => {
    if (!Array.isArray(entry) || entry.length !== 2) {
      fail(`${field}.rejected[${index}]`, 'a [key, reason] pair');
    }
    const pair: [string, string] = [
      str(entry[0], `${field}.rejected[${index}][0]`),
      str(entry[1], `${field}.rejected[${index}][1]`),
    ];
    return pair;
  });
  return { changed, unchanged, rejected };
}

function parseResetPreview(raw: unknown, field: string): ResetPreview {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    database: bool(raw.database, `${field}.database`),
    settings: bool(raw.settings, `${field}.settings`),
    cache: bool(raw.cache, `${field}.cache`),
    backups: bool(raw.backups, `${field}.backups`),
  };
}

function parsePortableMode(raw: unknown, field: string): PortableMode {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    enabled: bool(raw.enabled, `${field}.enabled`),
    config_dir: str(raw.config_dir, `${field}.config_dir`),
    portable_dir:
      raw.portable_dir === null || raw.portable_dir === undefined
        ? null
        : str(raw.portable_dir, `${field}.portable_dir`),
  };
}

function parseMaintenanceReport(raw: unknown, field: string): MaintenanceReport {
  if (!isRecord(raw)) fail(field, 'an object');
  return {
    bytes_before: num(raw.bytes_before, `${field}.bytes_before`),
    bytes_after: num(raw.bytes_after, `${field}.bytes_after`),
    elapsed_ms: num(raw.elapsed_ms, `${field}.elapsed_ms`),
    optimizer_ran: bool(raw.optimizer_ran, `${field}.optimizer_ran`),
    integrity_rows: num(raw.integrity_rows, `${field}.integrity_rows`),
  };
}

function parseResolvedUri(raw: unknown, field: string): ResolvedUri {
  if (!isRecord(raw)) fail(field, 'an object');
  const kind = str(raw.kind, `${field}.kind`);
  switch (kind) {
    case 'open_document':
      return { kind: 'open_document', path: str(raw.path, `${field}.path`) };
    case 'unknown':
      return { kind: 'unknown', reason: str(raw.reason, `${field}.reason`) };
    default:
      return fail(`${field}.kind`, "either 'open_document' or 'unknown'");
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Every setting, as a JSON file the reader can keep. */
export async function exportSettings(): Promise<string> {
  if (!isTauri()) return browserRefusal('system_export_settings');
  const raw = await invoke('system_export_settings');
  return str(raw, 'exported settings');
}

/**
 * Reads a settings file and reports what it would change.
 *
 * With `apply` false nothing is written: the reader sees the diff and
 * decides. With `apply` true the changed settings are written and the
 * refused ones are not.
 */
export async function importSettings(params: {
  json: string;
  apply: boolean;
}): Promise<SettingsDiff> {
  if (!isTauri()) return browserRefusal('system_import_settings');
  const raw = await invoke('system_import_settings', {
    json: params.json,
    apply: params.apply,
  });
  return parseSettingsDiff(raw, 'settings diff');
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * What the app knows about its own size and speed.
 *
 * In a browser nothing is measured, and the wrapper says so with nulls
 * rather than zeroes: a heap size of zero is a claim the app is not making.
 */
export async function performance(): Promise<PerformanceSnapshot> {
  if (!isTauri()) {
    return {
      heap_bytes: null,
      index_bytes: null,
      cache_bytes: null,
      last_render_ms: null,
      database_bytes: null,
    };
  }
  const raw = await invoke('system_performance');
  return parsePerformance(raw, 'performance');
}

/** The app's log, filtered by level. */
export async function logs(params: {
  level?: LogLevel | null;
  limit?: number;
}): Promise<LogEntry[]> {
  if (!isTauri()) return [];
  const raw = await invoke('system_logs', {
    level: params.level ?? null,
    limit: params.limit ?? null,
  });
  return arr(raw, 'log entries').map((entry, index) => parseLogEntry(entry, `log[${index}]`));
}

// ---------------------------------------------------------------------------
// The maintenance tool
// ---------------------------------------------------------------------------

/**
 * Runs the database's own maintenance and reports what it reclaimed.
 *
 * Feature 1006. The browser has no database to maintain, so it reports
 * nothing reclaimed rather than pretending a run happened.
 */
export async function maintenance(): Promise<MaintenanceReport> {
  if (!isTauri()) {
    return {
      bytes_before: 0,
      bytes_after: 0,
      elapsed_ms: 0,
      optimizer_ran: false,
      integrity_rows: 0,
    };
  }
  const raw = await invoke('system_maintenance');
  return parseMaintenanceReport(raw, 'maintenance report');
}

// ---------------------------------------------------------------------------
// The crash report
// ---------------------------------------------------------------------------

/**
 * Builds the crash report the reader is about to look at.
 *
 * Feature 1011. The app never sends anything: this returns text for the
 * reader to read, edit and copy.
 */
export async function crashReport(params?: { logLines?: number }): Promise<string> {
  if (!isTauri()) return browserRefusal('system_crash_report');
  const raw = await invoke('system_crash_report', {
    logLines: params?.logLines ?? null,
  });
  return str(raw, 'crash report');
}

// ---------------------------------------------------------------------------
// The experiment opt-out
// ---------------------------------------------------------------------------

/**
 * Whether the reader has opted out of the app's experiments.
 *
 * Feature 1027. A browser build has no experiments, so it reports the
 * opt-out as *on* — there is nothing to take part in.
 */
export async function abOptOut(): Promise<boolean> {
  if (!isTauri()) return true;
  const raw = await invoke('system_ab_opt_out');
  return bool(raw, 'experiment opt-out');
}

/** Sets the experiment opt-out and returns the value now in force. */
export async function setAbOptOut(params: { optedOut: boolean }): Promise<boolean> {
  if (!isTauri()) return true;
  const raw = await invoke('system_set_ab_opt_out', { optedOut: params.optedOut });
  return bool(raw, 'experiment opt-out');
}

// ---------------------------------------------------------------------------
// The factory reset
// ---------------------------------------------------------------------------

/** What a factory reset would delete. */
export async function resetPreview(): Promise<ResetPreview> {
  if (!isTauri()) {
    return { database: false, settings: false, cache: false, backups: false };
  }
  const raw = await invoke('system_reset_preview');
  return parseResetPreview(raw, 'reset preview');
}

/**
 * Deletes everything the preview named.
 *
 * The confirmation is the caller's to obtain: the panel shows the preview
 * and the reader confirms it before this is called with `confirmed: true`.
 */
export async function factoryReset(params: { confirmed: boolean }): Promise<void> {
  if (!isTauri()) return browserRefusal('system_factory_reset');
  await invoke('system_factory_reset', { confirmed: params.confirmed });
}

// ---------------------------------------------------------------------------
// Portable mode
// ---------------------------------------------------------------------------

/** Whether the app is running from a folder it travels with. */
export async function portableMode(): Promise<PortableMode> {
  if (!isTauri()) {
    return { enabled: false, config_dir: '', portable_dir: null };
  }
  const raw = await invoke('system_portable_mode');
  return parsePortableMode(raw, 'portable mode');
}

/** Turns portable mode on or off. */
export async function setPortableMode(params: { enabled: boolean }): Promise<PortableMode> {
  if (!isTauri()) return browserRefusal('system_set_portable_mode');
  const raw = await invoke('system_set_portable_mode', { enabled: params.enabled });
  return parsePortableMode(raw, 'portable mode');
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

/** Takes a backup now, and prunes the old ones. */
export async function backupNow(): Promise<Backup> {
  if (!isTauri()) return browserRefusal('system_backup_now');
  const raw = await invoke('system_backup_now');
  return parseBackup(raw, 'backup');
}

/** Every backup on disk, newest first. */
export async function listBackups(): Promise<Backup[]> {
  if (!isTauri()) return [];
  const raw = await invoke('system_list_backups');
  return arr(raw, 'backups').map((entry, index) => parseBackup(entry, `backups[${index}]`));
}

/** Restores a backup over the live database. */
export async function restoreBackup(params: { path: string }): Promise<void> {
  if (!isTauri()) return browserRefusal('system_restore_backup');
  await invoke('system_restore_backup', { path: params.path });
}

// ---------------------------------------------------------------------------
// Writing the numbers the panel shows
// ---------------------------------------------------------------------------

/**
 * A number of bytes, in the largest unit that keeps it readable.
 *
 * `null` is *not measured*, which is not the same as zero and is not the
 * same as an empty string. A diagnostics panel that showed "0 bytes" for a
 * figure it never took would be making a claim it cannot support.
 */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Not measured';
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** A number of milliseconds. */
export function formatMilliseconds(milliseconds: number | null): string {
  if (milliseconds === null) return 'Not measured';
  if (Number.isInteger(milliseconds)) return `${milliseconds} ms`;
  return `${milliseconds.toFixed(1)} ms`;
}

/** A timestamp, in the reader's own words. */
export function formatTimestamp(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return timestamp;
  return parsed.toLocaleString();
}

// ---------------------------------------------------------------------------
// The command line and the URI scheme
// ---------------------------------------------------------------------------

/**
 * The document the command line asked for, and forgets it.
 *
 * `null` when there is none, which is the normal case.
 */
export async function pendingOpen(): Promise<string | null> {
  if (!isTauri()) return null;
  const raw = await invoke('system_pending_open');
  if (raw === null || raw === undefined) return null;
  return str(raw, 'pending open');
}

/**
 * Validates a `papyrus://` link against the reader's library.
 *
 * A link that names something outside the library comes back as *unknown*
 * with the reason, and the caller opens nothing.
 */
export async function resolveUri(params: { uri: string }): Promise<ResolvedUri> {
  if (!isTauri()) return browserRefusal('system_resolve_uri');
  const raw = await invoke('system_resolve_uri', { uri: params.uri });
  return parseResolvedUri(raw, 'resolved uri');
}
