/**
 * The "new version is ready" popup shown once per release on launch.
 *
 * Plain words, one job each: "Update now" starts the platform's install
 * path, "Remind me later" hides this version until the next release.
 * Escape is the same as "Remind me later".
 */

import { useEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import type { UpdateManifest } from '@/lib/appUpdates';
import type { UpdatePlatform } from '@/lib/autoUpdate';

export interface UpdateDialogProps {
  readonly manifest: UpdateManifest;
  readonly currentVersion: string;
  readonly platform: UpdatePlatform;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onUpdate: () => void;
  readonly onLater: () => void;
}

const PLATFORM_LINE: Record<UpdatePlatform, string> = {
  windows:
    'Update now downloads the setup file, checks it, and then opens the installer. Your library, books, and notes stay untouched.',
  android:
    'Update now opens the APK download in your browser. Android will ask you to confirm the install — that is normal.',
  other: 'Update now opens the download page, where you can pick the installer for your system.',
};

export function UpdateDialog({
  manifest,
  currentVersion,
  platform,
  busy,
  error,
  onUpdate,
  onLater,
}: UpdateDialogProps) {
  const updateRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    updateRef.current?.focus();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      onLater();
    };
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [busy, onLater]);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-dialog-title"
        aria-describedby="update-dialog-body"
        className="w-full max-w-md rounded-xl border border-border bg-surface p-5 text-foreground shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Download className="h-5 w-5 text-accent" aria-hidden />
            <h2 id="update-dialog-title" className="text-base font-semibold tracking-tight">
              A new version is ready
            </h2>
          </div>
          <button
            type="button"
            onClick={onLater}
            disabled={busy}
            aria-label="Dismiss this update notice"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div id="update-dialog-body" className="mt-2 space-y-3 text-sm">
          <p>
            You have version <span className="font-medium">{currentVersion}</span>. Version{' '}
            <span className="font-medium">{manifest.version}</span> is available now.
          </p>
          <p className="text-muted-foreground">{PLATFORM_LINE[platform]}</p>
          {manifest.notes !== '' && (
            <div>
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                What&apos;s new
              </h3>
              <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-line text-xs text-muted-foreground">
                {manifest.notes}
              </p>
            </div>
          )}
          {error !== null && (
            <p role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-xs">
              {error}
            </p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onLater}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center rounded-md border border-border px-3 py-2 text-sm text-foreground hover:bg-muted disabled:opacity-50"
          >
            Remind me later
          </button>
          <button
            ref={updateRef}
            type="button"
            onClick={onUpdate}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden />
            {busy ? 'Downloading…' : 'Update now'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default UpdateDialog;
