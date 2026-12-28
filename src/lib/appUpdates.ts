/**
 * Update checks against this repository's own latest GitHub release.
 *
 * No separate releases repository and no token: the app reads the public
 * GitHub Releases API, finds the Windows setup file and the Android APK
 * among the release assets, and takes the Windows asset's sha256 from the
 * published SHA256SUMS.txt. A release with no setup/APK asset simply offers
 * the release page instead.
 */

/** GitHub API endpoint for the newest published release of this app. */
export const UPDATE_MANIFEST_URL =
  'https://api.github.com/repos/harshit51290/papyrus-reader/releases/latest';

/** Download URLs must belong to this repository's releases. */
const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/harshit51290/papyrus-reader/releases/download/';
const RELEASE_PAGE_PREFIX = 'https://github.com/harshit51290/papyrus-reader/releases/';
const CHECKSUMS_ASSET = 'SHA256SUMS.txt';

/** The assets of the latest release that the in-app updater can offer. */
export interface UpdateManifest {
  readonly version: string;
  readonly publishedAt: string;
  readonly notes: string;
  readonly apkUrl: string | null;
  readonly windowsUrl: string | null;
  readonly releaseUrl: string;
  /** sha256 of the Windows setup asset, checked before any install. */
  readonly sha256: string | null;
  /** Always false: the popup asks first; nothing installs unasked. */
  readonly autoInstall: boolean;
}

/** Accept only HTTPS download URLs published by this repository. */
function releaseHttpsUrl(value: unknown, prefix: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.startsWith(prefix) ? trimmed : null;
}

interface ReleaseAsset {
  readonly name: string;
  readonly url: string;
}

function parseAsset(value: unknown): ReleaseAsset | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.name !== 'string' || record.name === '') return null;
  const url = releaseHttpsUrl(record.browser_download_url, RELEASE_DOWNLOAD_PREFIX);
  return url === null ? null : { name: record.name, url };
}

/** Parse SHA256SUMS.txt lines (`<hex>  <name>`) into a name → hex map. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(\S.*)$/.exec(line.trim());
    if (match !== null) sums.set(match[2].trim(), match[1].toLowerCase());
  }
  return sums;
}

/**
 * Turn a GitHub latest-release payload into a manifest, or refuse it.
 * The Windows setup executable is preferred; the MSI is the fallback.
 */
export function parseGithubRelease(
  value: unknown,
  checksums: ReadonlyMap<string, string> = new Map(),
): UpdateManifest | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.draft === true || record.prerelease === true) return null;
  if (typeof record.tag_name !== 'string') return null;
  const version = record.tag_name.trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const releaseUrl = releaseHttpsUrl(record.html_url, RELEASE_PAGE_PREFIX);
  if (releaseUrl === null) return null;

  const assets = (Array.isArray(record.assets) ? record.assets : [])
    .map(parseAsset)
    .filter((asset): asset is ReleaseAsset => asset !== null);
  const windows =
    assets.find((a) => a.name.toLowerCase().endsWith('-setup.exe')) ??
    assets.find((a) => a.name.toLowerCase().endsWith('.msi')) ??
    null;
  const apk = assets.find((a) => a.name.toLowerCase().endsWith('.apk')) ?? null;

  return {
    version,
    publishedAt: typeof record.published_at === 'string' ? record.published_at : '',
    notes: typeof record.body === 'string' ? record.body.trim().slice(0, 4000) : '',
    apkUrl: apk?.url ?? null,
    windowsUrl: windows?.url ?? null,
    releaseUrl,
    sha256: windows === null ? null : (checksums.get(windows.name) ?? null),
    autoInstall: false,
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

function checksumsAssetUrl(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.assets)) return null;
  for (const raw of record.assets) {
    const asset = parseAsset(raw);
    if (asset !== null && asset.name === CHECKSUMS_ASSET) return asset.url;
  }
  return null;
}

/**
 * Fetch the latest release and, when needed, its SHA256SUMS.txt.
 * A missing/unreadable checksum file leaves sha256 null (the popup then
 * opens the download page instead of installing in-app); a failed release
 * fetch is reported, never hidden behind an empty "no update" result.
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
    const release: unknown = await response.json();
    let manifest = parseGithubRelease(release);
    if (manifest === null) return { state: 'unavailable', reason: 'release manifest is invalid' };
    if (manifest.windowsUrl !== null && manifest.sha256 === null) {
      const sumsUrl = checksumsAssetUrl(release);
      if (sumsUrl !== null) {
        try {
          const sumsResponse = await fetcher(sumsUrl);
          if (sumsResponse.ok && typeof sumsResponse.text === 'function') {
            manifest =
              parseGithubRelease(release, parseChecksums(await sumsResponse.text())) ?? manifest;
          }
        } catch {
          // No checksum, no in-app install — the popup falls back to the page.
        }
      }
    }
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
