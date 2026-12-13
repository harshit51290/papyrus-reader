/**
 * Checks the public release manifest from Settings → System.
 *
 * A private source repository does not affect this: the manifest lives in a
 * separate public releases repository. The button reports what it found and
 * links to the download; it never installs anything without the reader.
 */

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { checkForUpdate, downloadFor, type UpdateCheck } from '@/lib/appUpdates';

const APP_VERSION = '0.1.0';

function platform(): 'android' | 'windows' {
  return typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)
    ? 'android'
    : 'windows';
}

export function UpdateCheckerButton() {
  const [result, setResult] = useState<UpdateCheck | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setBusy(true);
    setResult(await checkForUpdate(APP_VERSION));
    setBusy(false);
  };

  const asset = result?.state === 'update' ? downloadFor(result.manifest, platform()) : null;

  return (
    <div className="mt-3 space-y-2">
      <button
        type="button"
        onClick={() => void check()}
        disabled={busy}
        className="inline-flex min-h-[44px] items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-foreground hover:bg-muted disabled:opacity-50"
      >
        <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden />
        {busy ? 'Checking…' : 'Check for updates'}
      </button>

      {result?.state === 'update' && (
        <div className="text-xs text-foreground">
          <p>Version {result.manifest.version} is available.</p>
          {result.manifest.notes !== '' && (
            <p className="text-muted-foreground">{result.manifest.notes}</p>
          )}
          {asset !== null ? (
            <a
              className="inline-flex min-h-[44px] items-center rounded-md bg-accent px-3 py-2 font-medium text-accent-foreground"
              href={asset}
              target="_blank"
              rel="noreferrer"
            >
              Download version {result.manifest.version}
            </a>
          ) : (
            <a
              className="inline-flex min-h-[44px] items-center rounded-md bg-accent px-3 py-2 font-medium text-accent-foreground"
              href={result.manifest.releaseUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open the release page
            </a>
          )}
        </div>
      )}
      {result?.state === 'current' && (
        <p role="status" className="text-xs text-muted-foreground">
          Version {result.version} is the latest published build.
        </p>
      )}
      {result?.state === 'unavailable' && (
        <p role="status" className="text-xs text-muted-foreground">
          Update check failed: {result.reason}
        </p>
      )}
    </div>
  );
}

export default UpdateCheckerButton;
