import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SEARCH_PROVIDER,
  isSearchProvider,
  openWebSearch,
  searchUrl,
  SEARCH_PROVIDERS,
  SEARCH_PROVIDER_LABELS,
} from '@/lib/searchProvider';

/**
 * Feature 62: the provider service behind "Search the web for selection", pinned.
 */

describe('searchUrl (feature 62)', () => {
  it('builds encoded Google URLs', () => {
    expect(searchUrl('google', 'hello world')).toBe(
      'https://www.google.com/search?q=hello%20world',
    );
  });

  it('builds encoded DuckDuckGo URLs', () => {
    expect(searchUrl('duckduckgo', 'a&b=c')).toBe('https://duckduckgo.com/?q=a%26b%3Dc');
  });

  it('builds encoded Bing URLs', () => {
    expect(searchUrl('bing', 'café au lait')).toBe(
      `https://www.bing.com/search?q=${encodeURIComponent('café au lait')}`,
    );
  });

  it('trims surrounding whitespace before encoding', () => {
    expect(searchUrl('google', '  padded query  ')).toBe(
      'https://www.google.com/search?q=padded%20query',
    );
  });

  it('throws on an empty query rather than opening a bare homepage', () => {
    expect(() => searchUrl('google', '')).toThrow(/non-empty/);
    expect(() => searchUrl('google', '   ')).toThrow(/non-empty/);
  });

  it('every advertised provider has a label and a URL shape', () => {
    for (const provider of SEARCH_PROVIDERS) {
      expect(SEARCH_PROVIDER_LABELS[provider]).toBeTruthy();
      expect(searchUrl(provider, 'x')).toContain(encodeURIComponent('x'));
    }
    expect(DEFAULT_SEARCH_PROVIDER).toBe('google');
  });
});

describe('openWebSearch (feature 62)', () => {
  it('opens the URL in a new tab with noopener,noreferrer', () => {
    const opener = vi.fn();
    expect(openWebSearch('hello world', 'google', opener)).toBe(true);
    expect(opener).toHaveBeenCalledWith(
      'https://www.google.com/search?q=hello%20world',
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('returns false for an empty query without calling the opener', () => {
    const opener = vi.fn();
    expect(openWebSearch('   ', 'google', opener)).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it('returns false when the opener throws, rather than crashing the UI', () => {
    const opener = vi.fn(() => {
      throw new Error('popup blocked');
    });
    expect(openWebSearch('x', 'google', opener)).toBe(false);
  });

  it('uses the default provider when none is given', () => {
    const opener = vi.fn();
    openWebSearch('test', undefined, opener);
    expect(opener.mock.calls[0][0]).toContain('google.com');
  });
});

describe('isSearchProvider (feature 62)', () => {
  it('accepts exactly the three providers', () => {
    expect(isSearchProvider('google')).toBe(true);
    expect(isSearchProvider('duckduckgo')).toBe(true);
    expect(isSearchProvider('bing')).toBe(true);
    expect(isSearchProvider('yahoo')).toBe(false);
    expect(isSearchProvider(undefined)).toBe(false);
  });
});
