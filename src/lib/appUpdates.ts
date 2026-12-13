/**
 * Update checks that keep working when the source repository is private.
 *
 * The app reads a small public manifest from a separate releases repository.
 * It never reads the private source repo and never needs a token. It reports
 * an available update and opens the download page; installing an APK is a
 * decision the phone owner makes, not something this code silently does.
 */

/** Where the public release manifest lives, independent of source visibility. */
export const UPDATE_MANIFEST_URL =
  'https://raw.githubusercontent.com/harshit51290/papyrus-reader-releases/main/updates.json';

/** The manifest published beside release assets. */
export interface UpdateManifest {
  readonly version: string;
  readonly publishedAt: string;
  readonly notes: string;
  readonly apkUrl: string | null;
  readonly windowsUrl: string | null;
  readonly releaseUrl: string;
  /** sha256 of the Windows asset, checked before an automatic install. */
  readonly sha256: string | null;
  /** Set by the publisher when an update may be downloaded and installed. */
  readonly autoInstall: boolean;
}

/** Accept only GitHub URLs from the known releases repository. */
function releaseHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^https:\/\/github\.com\/harshit51290\/papyrus-reader-releases\/releases\//.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/** Parse untrusted JSON from the network into a manifest, or refuse it. */
export function parseUpdateManifest(value: unknown): UpdateManifest | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(record.version)) return null;
  const releaseUrl = releaseHttpsUrl(record.releaseUrl);
  if (releaseUrl === null) return null;
  const apkUrl =
    record.apkUrl === null || record.apkUrl === undefined ? null : releaseHttpsUrl(record.apkUrl);
  const windowsUrl =
    record.windowsUrl === null || record.windowsUrl === undefined
      ? null
      : releaseHttpsUrl(record.windowsUrl);
  let sha256: string | null = null;
  if (typeof record.sha256 === 'string') {
    const value = record.sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(value)) return null;
    sha256 = value;
  }
  return {
    version: record.version,
    publishedAt: typeof record.publishedAt === 'string' ? record.publishedAt : '',
    notes: typeof record.notes === 'string' ? record.notes : '',
    apkUrl,
    windowsUrl,
    releaseUrl,
    sha256,
    autoInstall: record.autoInstall === true,
  };
}

/** Compare dotted numeric versions; unknown formats sort as older. */
export function compareVersions(left: string, right: string): number {
  const parts = (value: string) => {
    if (!/^\d+(\.\d+)*$/.test(value)) return [0];
    return value.split('.').map(Number);
  };
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

/** True only when the published version is newer than the installed one. */
export function isUpdateAvailable(current: string, manifest: UpdateManifest): boolean {
  return compareVersions(manifest.version, current) > 0;
}

/** The result a check can produce, including an honest no-release state. */
export type UpdateCheck =
  | { readonly state: 'update'; readonly manifest: UpdateManifest }
  | { readonly state: 'current'; readonly version: string }
  | { readonly state: 'unavailable'; readonly reason: string };

/**
 * Fetch and validate the manifest with an injected fetch function.
 *
 * A private source repo has no effect here: the manifest URL belongs to a
 * separate public repository. Any network failure is reported, never hidden
 * behind an empty "no update" result.
 */
export async function checkForUpdate(
  currentVersion: string,
  fetcher: typeof fetch = fetch,
  url: string = UPDATE_MANIFEST_URL,
): Promise<UpdateCheck> {
  try {
    const response = await fetcher(url);
    if (!response.ok)
      return { state: 'unavailable', reason: `release server returned ${response.status}` };
    const manifest = parseUpdateManifest(await response.json());
    if (manifest === null) return { state: 'unavailable', reason: 'release manifest is invalid' };
    return isUpdateAvailable(currentVersion, manifest)
      ? { state: 'update', manifest }
      : { state: 'current', version: currentVersion };
  } catch (error) {
    return {
      state: 'unavailable',
      reason: error instanceof Error ? error.message : 'network error',
    };
  }
}

/** Which asset to offer for this platform; null when none was published. */
export function downloadFor(
  manifest: UpdateManifest,
  platform: 'android' | 'windows',
): string | null {
  return platform === 'android' ? manifest.apkUrl : manifest.windowsUrl;
}
