/**
 * A user-owned issue report: what the app can tell a developer without
 * telling everyone the user's home directory, email address or tokens.
 *
 * The report is generated locally and copied to the clipboard; nothing is
 * uploaded. That is deliberate: a reader who reports a bug should choose who
 * receives it. Redaction happens on every line because a log message can
 * contain a path or an address that the user did not intend to share.
 */

import type { LogEntry } from '@/lib/systemApi';

/** A stable, non-identifying id so two reports about one install can match. */
export type InstallId = string;

/** Validate an install id read from storage. */
export function parseInstallId(value: unknown): InstallId | null {
  return typeof value === 'string' && /^pr-[0-9a-f]{8}$/.test(value) ? value : null;
}

/** Make a new id from injected randomness, so the function is testable. */
export function newInstallId(random: () => number = Math.random): InstallId {
  const safe = Number.isFinite(random()) ? random() : 0;
  const hex = Math.floor(safe * 0xffffffff)
    .toString(16)
    .padStart(8, '0');
  return `pr-${hex}`;
}

/** Where the local install id lives. It is not an account or a tracking id. */
export const INSTALL_ID_KEY = 'papyrus.installId';

/** Read the local id, creating one on first use. Storage may be unavailable. */
export function getInstallId(storage?: Pick<Storage, 'getItem' | 'setItem'>): InstallId {
  try {
    const store = storage ?? window.localStorage;
    const existing = parseInstallId(store.getItem(INSTALL_ID_KEY));
    if (existing !== null) return existing;
    const created = newInstallId();
    store.setItem(INSTALL_ID_KEY, created);
    return created;
  } catch {
    // Private browsing or a blocked storage API must not stop a report.
    return newInstallId(() => 0);
  }
}

/** Remove the shapes that must never leave the machine in a bug report. */
export function redactSecrets(text: string, home = ''): string {
  let result = text;
  // Credentials first: the email rule would otherwise eat `pass@host` and
  // leave a half-redacted `user:[email]` behind.
  result = result.replace(/https?:\/\/[^/\s]+:[^@\s]+@/gi, 'https://[credentials]@');
  result = result.replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[email]');
  result = result.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,})\b/g, '[token]');
  result = result.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [token]');
  if (home.trim() !== '') {
    const escaped = home.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'gi'), '[home]');
  }
  // Windows and POSIX user homes, even when the app could not resolve ours.
  result = result.replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '[home]');
  result = result.replace(/\/home\/[^/\s]+/g, '[home]');
  result = result.replace(/\/Users\/[^/\s]+/g, '[home]');
  return result;
}

/** How many entries of each level a report contains. */
export function logCounts(logs: readonly LogEntry[]): Record<LogEntry['level'], number> {
  const counts: Record<LogEntry['level'], number> = {
    error: 0,
    warn: 0,
    info: 0,
    debug: 0,
    trace: 0,
  };
  for (const entry of logs) {
    if (entry.level in counts) counts[entry.level] += 1;
  }
  return counts;
}

/** The newest entries first, bounded so a report fits in a chat message. */
export function recentLogs(logs: readonly LogEntry[], limit = 50): LogEntry[] {
  if (!Number.isInteger(limit) || limit < 1) return [];
  return logs.slice(-limit).reverse();
}

/** What goes into a report; the clock is injected for deterministic tests. */
export interface IssueReportInput {
  readonly version: string;
  readonly platform: string;
  readonly installId: InstallId;
  readonly logs: readonly LogEntry[];
  readonly home?: string;
  readonly generatedAt?: string;
}

/** Build a Markdown report with no credentials and no guessed causes. */
export function buildIssueReport(input: IssueReportInput): string {
  const when = input.generatedAt ?? new Date().toISOString();
  const counts = logCounts(input.logs);
  const lines = [
    '# Papyrus Reader — issue report',
    '',
    `- Install: ${parseInstallId(input.installId) ?? 'unknown'}`,
    `- App version: ${input.version || 'unknown'}`,
    `- Platform: ${input.platform || 'unknown'}`,
    `- Generated: ${when}`,
    `- Log entries: ${input.logs.length} (error ${counts.error}, warn ${counts.warn}, info ${counts.info})`,
    '',
    '## What happened',
    '',
    'Describe what you expected and what happened instead here.',
    '',
    '## Recent log (newest first, redacted)',
    '',
  ];
  const rows = recentLogs(input.logs);
  if (rows.length === 0) lines.push('No log entries yet.');
  for (const entry of rows) {
    lines.push(
      `- ${redactSecrets(entry.timestamp, input.home)} [${entry.level}] ${redactSecrets(entry.target, input.home)}: ${redactSecrets(entry.message, input.home)}`,
    );
  }
  lines.push('', 'Generated on your device. Nothing was sent automatically.');
  return lines.join('\n');
}
