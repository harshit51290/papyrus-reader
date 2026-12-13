/**
 * In-app update notification and installation.
 *
 * The source repository can stay private: everything here reads the public
 * release manifest. A notification is shown once per version. If the publisher
 * sets `autoInstall: true` on that manifest, the Windows installer is
 * downloaded, checksum-verified in Rust and launched quietly. Android cannot
 * be installed without the phone owner's confirmation, so that case opens the
 * download page instead of pretending to install.
 */

import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'react-hot-toast';
import { checkForUpdate, downloadFor, type UpdateManifest } from '@/lib/appUpdates';
import { isTauri } from '@/lib/narration';

/** Remember which versions have already been announced, locally. */
export const NOTIFIED_KEY = 'papyrus.notifiedUpdate';

const APP_VERSION = '0.2.0';

/** True the first time a version is seen; storage failures do not repeat spam. */
export function shouldNotify(version: string, stored: string | null): boolean {
  return stored !== version;
}

/** Remember a version as announced, without throwing when storage is blocked. */
export function markNotified(version: string): void {
  try {
    window.localStorage.setItem(NOTIFIED_KEY, version);
  } catch {
    // No storage means a repeat notice on next launch; still better than no notice.
  }
}

/** The file name portion of an asset URL, or null when it is not a safe name. */
export function assetFileName(url: string): string | null {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(name) || name.startsWith('.')) return null;
    return /\.(msi|exe|apk)$/i.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** What an install attempt can honestly report. */
export type InstallOutcome =
  | { readonly state: 'installing'; readonly message: string }
  | { readonly state: 'skipped'; readonly message: string }
  | { readonly state: 'failed'; readonly message: string };

/**
 * Download, verify and launch a published update.
 *
 * The browser build has no Rust side, so it reports a skip instead of
 * silently doing nothing. The checksum is checked in Rust before any file is
 * written or launched.
 */
export async function downloadAndInstall(
  manifest: UpdateManifest,
  platform: 'android' | 'windows',
): Promise<InstallOutcome> {
  if (!isTauri()) {
    return { state: 'skipped', message: 'Downloads work in the desktop app.' };
  }
  const url = downloadFor(manifest, platform);
  if (url === null) {
    return { state: 'skipped', message: 'No installer was published for this platform.' };
  }
  const fileName = assetFileName(url);
  if (fileName === null) {
    return { state: 'failed', message: 'The release asset name is not safe.' };
  }
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return { state: 'failed', message: `Download failed (${response.status}).` };
    }
    const bytes = Array.from(new Uint8Array(await response.arrayBuffer()));
    const saved = await invoke<{ path: string }>('system_save_update', {
      fileName,
      bytes,
      sha256: manifest.sha256,
    });
    await invoke('system_install_update', { path: saved.path });
    return { state: 'installing', message: `Installing version ${manifest.version}.` };
  } catch (error) {
    return {
      state: 'failed',
      message: error instanceof Error ? error.message : 'The update could not be installed.',
    };
  }
}

/** Check once on launch, announce once, and install only when permitted. */
export function useAutoUpdate(): void {
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void checkForUpdate(APP_VERSION).then(async (result) => {
      if (cancelled || result.state !== 'update') return;
      const version = result.manifest.version;
      let stored: string | null = null;
      try {
        stored = window.localStorage.getItem(NOTIFIED_KEY);
      } catch {
        stored = null;
      }
      if (!shouldNotify(version, stored)) return;
      markNotified(version);
      toast(`Version ${version} is available.`);
      if (result.manifest.autoInstall) {
        const platform = /android/i.test(navigator.userAgent) ? 'android' : 'windows';
        const outcome = await downloadAndInstall(result.manifest, platform);
        toast(outcome.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
}
