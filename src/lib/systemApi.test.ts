/**
 * The system IPC wrappers.
 *
 * The wrappers are the seam between the UI and the Rust core, so the tests
 * pin three things: each command is called with the name and argument shape
 * the Rust side pinned, every response is parsed rather than trusted, and
 * the browser path is honest — it reports what it genuinely does not have,
 * and refuses what it genuinely cannot do.
 *
 * The IPC layer (`@tauri-apps/api/core`) is mocked; everything else — the
 * parsers, the refusals, the browser behaviour — runs for real.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  backupNow,
  exportSettings,
  factoryReset,
  importSettings,
  listBackups,
  logs,
  performance,
  pendingOpen,
  portableMode,
  resetPreview,
  resolveUri,
  restoreBackup,
  setPortableMode,
} from '@/lib/systemApi';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** Flips the Tauri bridge detection the way a real Tauri window would. */
function setTauri(value: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (value) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  invokeMock.mockReset();
  setTauri(true);
});

afterEach(() => {
  setTauri(false);
});

describe('the settings file', () => {
  it('exports through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce('{"settings":{}}');
    const exported = await exportSettings();
    expect(invokeMock).toHaveBeenCalledWith('system_export_settings');
    expect(exported).toBe('{"settings":{}}');
  });

  it('asks for a diff before it applies anything', async () => {
    invokeMock.mockResolvedValueOnce({ changed: ['theme'], unchanged: [], rejected: [] });
    const diff = await importSettings({ json: '{}', apply: false });
    expect(invokeMock).toHaveBeenCalledWith('system_import_settings', {
      json: '{}',
      apply: false,
    });
    expect(diff.changed).toEqual(['theme']);
  });

  it('reads a refused setting as a key and a reason', async () => {
    invokeMock.mockResolvedValueOnce({
      changed: [],
      unchanged: ['theme'],
      rejected: [['broken', 'a setting must hold one value, not a list or an object']],
    });
    const diff = await importSettings({ json: '{}', apply: true });
    expect(diff.rejected).toEqual([
      ['broken', 'a setting must hold one value, not a list or an object'],
    ]);
  });

  it('refuses a payload that is not a diff at all', async () => {
    invokeMock.mockResolvedValueOnce({ changed: 'nope' });
    await expect(importSettings({ json: '{}', apply: true })).rejects.toThrow(
      /changed must be an array/,
    );
  });
});

describe('the performance report', () => {
  it('reads the report through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce({
      heap_bytes: null,
      index_bytes: 1024,
      cache_bytes: 0,
      last_render_ms: 12.5,
      database_bytes: 4096,
    });
    const snapshot = await performance();
    expect(invokeMock).toHaveBeenCalledWith('system_performance');
    expect(snapshot.index_bytes).toBe(1024);
    expect(snapshot.last_render_ms).toBe(12.5);
  });

  it('keeps a number that was not measured as null rather than zero', async () => {
    invokeMock.mockResolvedValueOnce({
      heap_bytes: null,
      index_bytes: null,
      cache_bytes: null,
      last_render_ms: null,
      database_bytes: null,
    });
    const snapshot = await performance();
    expect(snapshot.heap_bytes).toBeNull();
  });
});

describe('the log', () => {
  it('asks for the log with the level and the limit', async () => {
    invokeMock.mockResolvedValueOnce([
      { timestamp: '2026-10-21T06:00:00.000Z', level: 'error', target: 'papyrus', message: 'x' },
    ]);
    const entries = await logs({ level: 'error', limit: 50 });
    expect(invokeMock).toHaveBeenCalledWith('system_logs', { level: 'error', limit: 50 });
    expect(entries[0].level).toBe('error');
  });

  it('refuses a level the core does not know', async () => {
    invokeMock.mockResolvedValueOnce([
      { timestamp: '2026-10-21T06:00:00.000Z', level: 'shout', target: 'papyrus', message: 'x' },
    ]);
    await expect(logs({ level: 'error', limit: 10 })).rejects.toThrow(/level must be one of/);
  });
});

describe('the factory reset', () => {
  it('reads the preview through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce({
      database: true,
      settings: false,
      cache: false,
      backups: true,
    });
    const preview = await resetPreview();
    expect(invokeMock).toHaveBeenCalledWith('system_reset_preview');
    expect(preview.database).toBe(true);
    expect(preview.settings).toBe(false);
  });

  it('passes the confirmation through', async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    await factoryReset({ confirmed: true });
    expect(invokeMock).toHaveBeenCalledWith('system_factory_reset', { confirmed: true });
  });
});

describe('portable mode', () => {
  it('reads the report through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce({
      enabled: true,
      config_dir: '/app/papyrus-data',
      portable_dir: '/app/papyrus-data',
    });
    const mode = await portableMode();
    expect(invokeMock).toHaveBeenCalledWith('system_portable_mode');
    expect(mode.enabled).toBe(true);
  });

  it('passes the switch through', async () => {
    invokeMock.mockResolvedValueOnce({
      enabled: false,
      config_dir: '/data',
      portable_dir: '/app/papyrus-data',
    });
    await setPortableMode({ enabled: false });
    expect(invokeMock).toHaveBeenCalledWith('system_set_portable_mode', { enabled: false });
  });
});

describe('the backups', () => {
  it('reads a backup through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce({
      path: '/data/backups/papyrus-20261021T060906123Z.db',
      created_at: '2026-10-21T06:09:06.123Z',
      size_bytes: 2048,
      schema_version: 9,
    });
    const taken = await backupNow();
    expect(invokeMock).toHaveBeenCalledWith('system_backup_now');
    expect(taken.size_bytes).toBe(2048);
    expect(taken.schema_version).toBe(9);
  });

  it('lists the backups through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce([]);
    await listBackups();
    expect(invokeMock).toHaveBeenCalledWith('system_list_backups');
  });

  it('passes the path through on a restore', async () => {
    invokeMock.mockResolvedValueOnce(undefined);
    await restoreBackup({ path: '/data/backups/a.db' });
    expect(invokeMock).toHaveBeenCalledWith('system_restore_backup', {
      path: '/data/backups/a.db',
    });
  });
});

describe('the command line and the link scheme', () => {
  it('asks for the pending document', async () => {
    invokeMock.mockResolvedValueOnce('/books/a.pdf');
    const pending = await pendingOpen();
    expect(invokeMock).toHaveBeenCalledWith('system_pending_open');
    expect(pending).toBe('/books/a.pdf');
  });

  it('reports no pending document as null', async () => {
    invokeMock.mockResolvedValueOnce(null);
    expect(await pendingOpen()).toBeNull();
  });

  it('reads a resolved link through the pinned command', async () => {
    invokeMock.mockResolvedValueOnce({ kind: 'open_document', path: '/books/a.pdf' });
    const resolved = await resolveUri({ uri: 'papyrus://open?file=/books/a.pdf' });
    expect(invokeMock).toHaveBeenCalledWith('system_resolve_uri', {
      uri: 'papyrus://open?file=/books/a.pdf',
    });
    expect(resolved).toEqual({ kind: 'open_document', path: '/books/a.pdf' });
  });

  it('reads a refused link with its reason', async () => {
    invokeMock.mockResolvedValueOnce({ kind: 'unknown', reason: 'the link does not name a file' });
    const resolved = await resolveUri({ uri: 'papyrus://open' });
    expect(resolved.kind).toBe('unknown');
  });
});

describe('the browser path', () => {
  beforeEach(() => {
    setTauri(false);
  });

  it('reports that nothing was measured rather than measuring zero', async () => {
    const snapshot = await performance();
    expect(snapshot.heap_bytes).toBeNull();
    expect(snapshot.index_bytes).toBeNull();
  });

  it('reports an empty log rather than a failure', async () => {
    expect(await logs({ level: null, limit: 10 })).toEqual([]);
  });

  it('reports no backups rather than a failure', async () => {
    expect(await listBackups()).toEqual([]);
  });

  it('reports nothing to delete rather than a failure', async () => {
    const preview = await resetPreview();
    expect(preview.database).toBe(false);
    expect(preview.backups).toBe(false);
  });

  it('reports no pending document', async () => {
    expect(await pendingOpen()).toBeNull();
  });

  it('refuses the things it cannot do, and says which', async () => {
    await expect(exportSettings()).rejects.toThrow(/system_export_settings needs the desktop app/);
    await expect(factoryReset({ confirmed: true })).rejects.toThrow(
      /system_factory_reset needs the desktop app/,
    );
    await expect(backupNow()).rejects.toThrow(/system_backup_now needs the desktop app/);
    await expect(resolveUri({ uri: 'papyrus://open?file=/a.pdf' })).rejects.toThrow(
      /system_resolve_uri needs the desktop app/,
    );
  });
});
