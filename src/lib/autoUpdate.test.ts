/** Tests for in-app update notification and installation. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import {
  assetFileName,
  downloadAndInstall,
  markNotified,
  NOTIFIED_KEY,
  shouldNotify,
  useAutoUpdate,
} from '@/lib/autoUpdate';
import { checkForUpdate, type UpdateManifest } from '@/lib/appUpdates';

const invoke = vi.fn();
const toast = vi.fn();
let tauri = false;

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('react-hot-toast', () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock('@/lib/narration', () => ({ isTauri: () => tauri }));
vi.mock('@/lib/appUpdates', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/appUpdates')>();
  return { ...original, checkForUpdate: vi.fn() };
});

const mockedCheck = vi.mocked(checkForUpdate);
const manifest: UpdateManifest = {
  version: '2.0.0',
  publishedAt: '',
  notes: '',
  apkUrl: null,
  windowsUrl: 'https://github.com/harshit51290/papyrus-reader-releases/releases/tag/v2.0.0/app.msi',
  releaseUrl: 'https://github.com/harshit51290/papyrus-reader-releases/releases/tag/v2.0.0',
  sha256: 'a'.repeat(64),
  autoInstall: false,
};

describe('notification state', () => {
  it('announces a version once', () => {
    expect(shouldNotify('2.0.0', '1.0.0')).toBe(true);
    expect(shouldNotify('2.0.0', '2.0.0')).toBe(false);
  });

  it('remembers the version locally', () => {
    localStorage.clear();
    markNotified('2.0.0');
    expect(localStorage.getItem(NOTIFIED_KEY)).toBe('2.0.0');
  });
});

describe('asset file names', () => {
  it('accepts installer names and refuses unsafe ones', () => {
    expect(assetFileName(`${manifest.windowsUrl}`)).toBe('app.msi');
    expect(assetFileName('https://example.com/a b.exe')).toBeNull();
    expect(assetFileName('https://example.com/notes.txt')).toBeNull();
    expect(assetFileName('not a url')).toBeNull();
  });
});

describe('download and install', () => {
  beforeEach(() => {
    invoke.mockReset();
    tauri = false;
  });

  it('does nothing in a browser build', async () => {
    const outcome = await downloadAndInstall(manifest, 'windows');
    expect(outcome.state).toBe('skipped');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reports a missing asset for the platform', async () => {
    tauri = true;
    const outcome = await downloadAndInstall({ ...manifest, windowsUrl: null }, 'windows');
    expect(outcome.state).toBe('skipped');
    expect(outcome.message).toContain('No installer');
  });
});

describe('launch notification', () => {
  beforeEach(() => {
    toast.mockClear();
  });

  it('announces a new version once in the desktop app', async () => {
    tauri = true;
    localStorage.clear();
    mockedCheck.mockResolvedValue({ state: 'update', manifest });
    renderHook(() => useAutoUpdate());
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Version 2.0.0 is available.'));
    expect(localStorage.getItem(NOTIFIED_KEY)).toBe('2.0.0');
  });

  it('stays silent in a browser build', async () => {
    tauri = false;
    mockedCheck.mockReset();
    renderHook(() => useAutoUpdate());
    await Promise.resolve();
    expect(mockedCheck).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});
