/**
 * In-app update popup state.
 *
 * On launch the desktop/Android app checks the latest GitHub release once.
 * When a newer version exists (and this version has not already been
 * dismissed), `pending` is set and App shows <UpdateDialog>. Tapping
 * "Update now" downloads the Windows setup file, verifies its sha256 in
 * Rust, and opens the installer; on Android it opens the APK download in
 * the browser, because Android itself must confirm that install.
 * "Remind me later" hides this version until the next release.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'react-hot-toast';
import { checkForUpdate, downloadFor, validSha256, type UpdateManifest } from '@/lib/appUpdates';
import { isTauri } from '@/lib/narration';

/** Remember which versions the reader has already dismissed, locally. */
export const NOTIFIED_KEY = 'papyrus.notifiedUpdate';

/** Fallback when the running build cannot report its own version. */
export const FALLBACK_APP_VERSION = '0.3.1';

export type UpdatePlatform = 'android' | 'windows' | 'other';

/** Which kind of device is asking: phone, Windows desktop, or anything else. */
export function detectPlatform(userAgent?: string): UpdatePlatform {
  const agent =
    typeof userAgent === 'string'
      ? userAgent
      : typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
        ? navigator.userAgent
        : '';
  if (/android/i.test(agent)) return 'android';
  if (/win/i.test(agent)) return 'windows';
  return 'other';
}

/** True the first time a version is seen; storage failures do not repeat spam. */
export function shouldNotify(version: string, stored: string | null): boolean {
  return typeof version === 'string' && version !== '' && stored !== version;
}

/** Remember a version as dismissed, without throwing when storage is blocked. */
export function markNotified(version: string): void {
  if (typeof version !== 'string' || version === '') return;
  try {
    window.localStorage.setItem(NOTIFIED_KEY, version);
  } catch {
    // No storage means a repeat notice on next launch; still better than no notice.
  }
}

function storedNotifiedVersion(): string | null {
  try {
    return window.localStorage.getItem(NOTIFIED_KEY);
  } catch {
    return null;
  }
}

/** The file name portion of an asset URL, or null when it is not a safe name. */
export function assetFileName(url: string): string | null {
  if (typeof url !== 'string') return null;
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
 * Turn any low-level failure into plain words for the popup. Raw errors can
 * carry file paths, links, or status numbers, none of which belong in the
 * reader-facing message; a failed safety check gets its own honest sentence.
 */
function plainFailureMessage(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (/checksum|sha256|hash|digest|mismatch|verif/i.test(text)) {
    return 'The download did not pass its safety check. Nothing was installed.';
  }
  return fallback;
}

/**
 * Download, verify and launch a published Windows setup file.
 * The browser build has no Rust side, so it reports a skip instead of
 * silently doing nothing. The checksum is checked in Rust before any file
 * is written or launched, and a file without a usable checksum is never
 * offered for in-app install at all.
 */
export async function downloadAndInstall(
  manifest: UpdateManifest,
  platform: 'android' | 'windows',
): Promise<InstallOutcome> {
  let tauri = false;
  try {
    tauri = isTauri();
  } catch {
    tauri = false;
  }
  if (!tauri) {
    return { state: 'skipped', message: 'Downloads work in the desktop app.' };
  }
  const url = downloadFor(manifest, platform);
  if (url === null) {
    return { state: 'skipped', message: 'No installer was published for this platform.' };
  }
  if (assetFileName(url) === null) {
    return { state: 'failed', message: 'The update could not be installed.' };
  }
  const sha256 = validSha256(manifest?.sha256);
  if (sha256 === null) {
    return { state: 'skipped', message: 'No verified installer was published for this platform.' };
  }
  try {
    // Rust downloads, verifies the checksum, and saves — the webview
    // never touches tens of megabytes of installer bytes.
    const saved = await invoke<{ path: string }>('system_download_update', {
      url,
      sha256,
    });
    const path =
      saved !== null &&
      typeof saved === 'object' &&
      typeof saved.path === 'string' &&
      saved.path.trim() !== ''
        ? saved.path
        : null;
    if (path === null) {
      return { state: 'failed', message: 'The update could not be installed.' };
    }
    await invoke('system_install_update', { path });
    const versionText =
      typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : null;
    return {
      state: 'installing',
      message:
        versionText === null ? 'Installing the new version.' : `Installing version ${versionText}.`,
    };
  } catch (error) {
    return {
      state: 'failed',
      message: plainFailureMessage(error, 'The update could not be installed.'),
    };
  }
}

/**
 * The link to open in the browser: the Android download when one was
 * published, otherwise the release page. Only usable https links qualify,
 * so the popup never sends the reader to a missing or malformed address.
 */
export function browserUrlFor(manifest: UpdateManifest, platform: UpdatePlatform): string | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const candidates =
    platform === 'android' ? [manifest.apkUrl, manifest.releaseUrl] : [manifest.releaseUrl];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!/^https:\/\//i.test(trimmed)) continue;
    try {
      new URL(trimmed);
      return trimmed;
    } catch {
      // Not a usable link; keep looking.
    }
  }
  return null;
}

/** Open a URL in the device browser (APK downloads, release page). */
async function openInBrowser(url: string): Promise<void> {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error('Nothing to open.');
  }
  const { open } = await import('@tauri-apps/plugin-shell');
  await open(url.trim());
}

export interface AutoUpdateState {
  readonly pending: UpdateManifest | null;
  readonly currentVersion: string;
  readonly platform: UpdatePlatform;
  readonly busy: boolean;
  readonly error: string | null;
  readonly updateNow: () => void;
  readonly dismiss: () => void;
}

/** Check once on launch; show the popup once per new version. */
export function useAutoUpdate(): AutoUpdateState {
  const [pending, setPending] = useState<UpdateManifest | null>(null);
  const [currentVersion, setCurrentVersion] = useState(FALLBACK_APP_VERSION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      let version = FALLBACK_APP_VERSION;
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        version = await getVersion();
      } catch {
        // Older builds / tests: the compiled-in fallback still compares fine.
      }
      if (cancelled) return;
      setCurrentVersion(version);
      const result = await checkForUpdate(version);
      if (cancelled || result.state !== 'update') return;
      if (!shouldNotify(result.manifest.version, storedNotifiedVersion())) return;
      setPending(result.manifest);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dismiss = useCallback(() => {
    if (pending === null) return;
    markNotified(pending.version);
    setPending(null);
    setError(null);
  }, [pending]);

  const updateNow = useCallback(() => {
    if (pending === null || busyRef.current) return;
    const manifest = pending;
    const platform = detectPlatform();
    void (async () => {
      busyRef.current = true;
      setBusy(true);
      setError(null);
      try {
        if (platform === 'android') {
          await openInBrowser(downloadFor(manifest, 'android') ?? manifest.releaseUrl);
          markNotified(manifest.version);
          setPending(null);
          toast(
            'Your browser is downloading the APK. Android will ask you to confirm the install.',
          );
          return;
        }
        if (platform === 'windows' && manifest.windowsUrl !== null && manifest.sha256 !== null) {
          const outcome = await downloadAndInstall(manifest, 'windows');
          if (outcome.state === 'installing') {
            markNotified(manifest.version);
            setPending(null);
            toast(outcome.message);
          } else {
            setError(
              `${outcome.message} You can also open the release page to download it by hand.`,
            );
          }
          return;
        }
        await openInBrowser(manifest.releaseUrl);
        markNotified(manifest.version);
        setPending(null);
      } catch (e) {
        setError(
          `${e instanceof Error ? e.message : 'The update could not be started.'} You can also open the release page to download it by hand.`,
        );
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    })();
  }, [pending]);

  return { pending, currentVersion, platform: detectPlatform(), busy, error, updateNow, dismiss };
}
