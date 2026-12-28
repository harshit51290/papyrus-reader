/** Tests for update checks against this repo's latest GitHub release. */

import { describe, expect, it, vi } from 'vitest';
import {
  checkForUpdate,
  compareVersions,
  downloadFor,
  isUpdateAvailable,
  parseChecksums,
  parseGithubRelease,
  UPDATE_MANIFEST_URL,
  type UpdateManifest,
} from '@/lib/appUpdates';

const tagUrl = 'https://github.com/harshit51290/papyrus-reader/releases/tag/v1.1.0';
const download = (name: string) =>
  `https://github.com/harshit51290/papyrus-reader/releases/download/v1.1.0/${name}`;
const setupName = 'papyrus-reader-v1.1.0-windows-x64-setup.exe';
const sha = 'a'.repeat(64);

const release = {
  tag_name: 'v1.1.0',
  html_url: tagUrl,
  published_at: '2026-12-13T00:00:00Z',
  body: 'Fixed page tinting.',
  draft: false,
  prerelease: false,
  assets: [
    { name: setupName, browser_download_url: download(setupName) },
    {
      name: 'papyrus-reader-v1.1.0-windows-x64.msi',
      browser_download_url: download('papyrus-reader-v1.1.0-windows-x64.msi'),
    },
    {
      name: 'papyrus-reader-v1.1.0-android-arm64.apk',
      browser_download_url: download('papyrus-reader-v1.1.0-android-arm64.apk'),
    },
    { name: 'SHA256SUMS.txt', browser_download_url: download('SHA256SUMS.txt') },
  ],
};
const sumsText = `${sha}  ${setupName}\n`;

const manifest: UpdateManifest = {
  version: '1.1.0',
  publishedAt: '2026-12-13T00:00:00Z',
  notes: 'Fixed page tinting.',
  apkUrl: download('papyrus-reader-v1.1.0-android-arm64.apk'),
  windowsUrl: download(setupName),
  releaseUrl: tagUrl,
  sha256: sha,
  autoInstall: false,
};

function fetcher(body: unknown, ok = true, status = 200): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
    text: async () => sumsText,
  }) as unknown as typeof fetch;
}

describe('release parsing', () => {
  it('prefers the setup exe over the MSI and reads the checksum', () => {
    expect(parseGithubRelease(release, parseChecksums(sumsText))).toEqual(manifest);
  });

  it('ignores assets published by another repository', () => {
    const evil = {
      ...release,
      assets: [
        {
          name: 'evil.apk',
          browser_download_url: 'https://github.com/someone/else/releases/download/x/evil.apk',
        },
      ],
    };
    expect(parseGithubRelease(evil)?.apkUrl).toBeNull();
  });

  it('refuses drafts, bad tags and foreign release pages', () => {
    expect(parseGithubRelease({ ...release, draft: true })).toBeNull();
    expect(parseGithubRelease({ ...release, tag_name: 'latest' })).toBeNull();
    expect(parseGithubRelease({ ...release, html_url: 'https://example.com/x' })).toBeNull();
    expect(parseGithubRelease(null)).toBeNull();
  });

  it('parses checksum lines', () => {
    expect(parseChecksums(sumsText).get(setupName)).toBe(sha);
    expect(parseChecksums('nope\n').size).toBe(0);
  });
});

describe('version comparison', () => {
  it('orders numeric parts', () => {
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('2.0', '2.0.0')).toBe(0);
  });

  it('treats an unknown installed version as older', () => {
    expect(isUpdateAvailable('dev', manifest)).toBe(true);
    expect(isUpdateAvailable('1.1.0', manifest)).toBe(false);
  });
});

describe('update check', () => {
  it('fetches the latest release and reports a newer one', async () => {
    const fetchMock = fetcher(release);
    const result = await checkForUpdate('1.0.0', fetchMock);
    expect(fetchMock).toHaveBeenCalledWith(UPDATE_MANIFEST_URL);
    expect(result).toEqual({ state: 'update', manifest });
  });

  it('says current when the installed version matches', async () => {
    expect(await checkForUpdate('1.1.0', fetcher(release))).toEqual({
      state: 'current',
      version: '1.1.0',
    });
  });

  it('reports a bad release honestly', async () => {
    expect(await checkForUpdate('1.0.0', fetcher({ tag_name: 'x' }))).toEqual({
      state: 'unavailable',
      reason: 'release manifest is invalid',
    });
  });

  it('reports HTTP and network failures instead of hiding them', async () => {
    expect(await checkForUpdate('1.0.0', fetcher({}, false, 404))).toMatchObject({
      state: 'unavailable',
      reason: 'release server returned 404',
    });
    expect(
      await checkForUpdate('1.0.0', (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch),
    ).toMatchObject({ state: 'unavailable', reason: 'offline' });
  });
});

describe('asset choice', () => {
  it('returns the asset for the platform, or null when none exists', () => {
    expect(downloadFor(manifest, 'android')).toBe(manifest.apkUrl);
    expect(downloadFor({ ...manifest, apkUrl: null }, 'android')).toBeNull();
    expect(downloadFor(manifest, 'windows')).toBe(manifest.windowsUrl);
  });
});
