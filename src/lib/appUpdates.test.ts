/** Tests for public-release update checks with a private source repository. */

import { describe, expect, it, vi } from 'vitest';
import {
  checkForUpdate,
  compareVersions,
  downloadFor,
  isUpdateAvailable,
  parseUpdateManifest,
  UPDATE_MANIFEST_URL,
  type UpdateManifest,
} from '@/lib/appUpdates';

const url = 'https://github.com/harshit51290/papyrus-reader-releases/releases/tag/v1.0.0';
const manifest: UpdateManifest = {
  version: '1.1.0',
  publishedAt: '2026-12-13T00:00:00Z',
  notes: 'Fixed page tinting.',
  apkUrl: `${url}/papyrus-reader-1.1.0.apk`,
  windowsUrl: `${url}/papyrus-reader-1.1.0.msi`,
  releaseUrl: url,
  sha256: 'a'.repeat(64),
  autoInstall: true,
};

function fetcher(body: unknown, ok = true, status = 200): typeof fetch {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  }) as unknown as typeof fetch;
}

describe('manifest parsing', () => {
  it('accepts a valid manifest with both assets', () => {
    expect(parseUpdateManifest(manifest)).toEqual(manifest);
  });

  it('accepts a manifest with no APK yet', () => {
    expect(parseUpdateManifest({ ...manifest, apkUrl: null })?.apkUrl).toBeNull();
  });

  it('refuses bad versions, non-GitHub assets and malformed objects', () => {
    expect(parseUpdateManifest({ ...manifest, version: 'latest' })).toBeNull();
    expect(parseUpdateManifest({ ...manifest, releaseUrl: 'https://example.com/x' })).toBeNull();
    expect(parseUpdateManifest({ ...manifest, sha256: 'nope' })).toBeNull();
    expect(parseUpdateManifest(null)).toBeNull();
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
  it('fetches the public manifest and reports a newer release', async () => {
    const fetchMock = fetcher(manifest);
    const result = await checkForUpdate('1.0.0', fetchMock);
    expect(fetchMock).toHaveBeenCalledWith(UPDATE_MANIFEST_URL);
    expect(result).toEqual({ state: 'update', manifest });
  });

  it('says current when the installed version matches', async () => {
    expect(await checkForUpdate('1.1.0', fetcher(manifest))).toEqual({
      state: 'current',
      version: '1.1.0',
    });
  });

  it('reports a bad manifest honestly', async () => {
    expect(await checkForUpdate('1.0.0', fetcher({ version: 'x' }))).toEqual({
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
