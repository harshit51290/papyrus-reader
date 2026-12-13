/** Tests for local, redacted issue reports. */

import { describe, expect, it } from 'vitest';
import {
  buildIssueReport,
  logCounts,
  newInstallId,
  parseInstallId,
  recentLogs,
  redactSecrets,
} from '@/lib/issueReport';
import type { LogEntry } from '@/lib/systemApi';

const log = (level: LogEntry['level'], message: string): LogEntry => ({
  timestamp: '2026-12-13T10:00:00Z',
  level,
  target: 'test',
  message,
});

describe('install ids', () => {
  it('accepts only its own shape', () => {
    expect(parseInstallId('pr-00ff00aa')).toBe('pr-00ff00aa');
    expect(parseInstallId('PR-00ff00aa')).toBeNull();
    expect(parseInstallId('nope')).toBeNull();
  });

  it('generates a stable id from injected randomness', () => {
    expect(newInstallId(() => 0)).toBe('pr-00000000');
    expect(newInstallId(() => 1)).toBe('pr-ffffffff');
    expect(newInstallId(() => Number.NaN)).toBe('pr-00000000');
  });
});

describe('redaction', () => {
  it('removes emails, tokens and credentials', () => {
    expect(redactSecrets('Mail ada@example.com')).toBe('Mail [email]');
    expect(redactSecrets('key ghp_abcdefghijklmnopqrstuvwxyz')).toBe('key [token]');
    expect(redactSecrets('Authorization: Bearer abc123.xyz')).toBe('Authorization: Bearer [token]');
    expect(redactSecrets('https://user:pass@example.com/x')).toBe(
      'https://[credentials]@example.com/x',
    );
  });

  it('removes home directories', () => {
    expect(redactSecrets('C:\\Users\\Ada\\Documents\\book.pdf')).toBe(
      '[home]\\Documents\\book.pdf',
    );
    expect(redactSecrets('/home/ada/notes.md')).toBe('[home]/notes.md');
    expect(redactSecrets('/Users/ada/notes.md')).toBe('[home]/notes.md');
    expect(redactSecrets('saved at D:\\stuff', 'D:\\stuff')).toBe('saved at [home]');
  });

  it('leaves ordinary messages alone', () => {
    expect(redactSecrets('The page failed to render.')).toBe('The page failed to render.');
  });
});

describe('log summaries', () => {
  it('counts each level', () => {
    expect(logCounts([log('error', 'a'), log('error', 'b'), log('info', 'c')])).toEqual({
      error: 2,
      warn: 0,
      info: 1,
      debug: 0,
      trace: 0,
    });
  });

  it('keeps the newest entries first and bounds the list', () => {
    const logs = [log('info', 'old'), log('warn', 'middle'), log('error', 'new')];
    expect(recentLogs(logs, 2).map((entry) => entry.message)).toEqual(['new', 'middle']);
    expect(recentLogs(logs, 0)).toEqual([]);
  });
});

describe('report generation', () => {
  const input = {
    version: '0.1.0',
    platform: 'web',
    installId: 'pr-abc12345',
    generatedAt: '2026-12-13T10:00:00Z',
    logs: [log('info', 'opened /Users/ada/books/guide.pdf'), log('error', 'Mail ada@example.com')],
  };

  it('names the install, version and counts without inventing a cause', () => {
    const report = buildIssueReport(input);
    expect(report).toContain('pr-abc12345');
    expect(report).toContain('0.1.0');
    expect(report).toContain('error 1, warn 0, info 1');
    expect(report).toContain('What happened');
    expect(report).toContain('Nothing was sent automatically');
  });

  it('redacts every log line', () => {
    const report = buildIssueReport(input);
    expect(report).toContain('[home]/books/guide.pdf');
    expect(report).toContain('[email]');
    expect(report).not.toContain('ada@example.com');
    expect(report).not.toContain('/Users/ada');
  });

  it('handles an empty log', () => {
    expect(buildIssueReport({ ...input, logs: [] })).toContain('No log entries yet.');
  });
});
