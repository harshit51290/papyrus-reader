/**
 * Feature 62. "Search the web for this selection": a small provider service.
 *
 * A selected phrase is turned into a search URL with `searchUrl` and opened
 * in a new tab/window with `openWebSearch`. The service is deliberately
 * tiny: the set of providers is closed, the URL shapes are unit-tested, and
 * the opener is injectable so tests (and non-browser hosts) never touch a
 * real window.
 *
 * In the Tauri shell, `window.open` is the only safe in-webview route to the
 * user's browser; it is used with `noopener,noreferrer`. If no window is
 * available (tests, SSR), `openWebSearch` returns false rather than throwing.
 */

export type SearchProvider = 'google' | 'duckduckgo' | 'bing';

export const SEARCH_PROVIDERS: readonly SearchProvider[] = ['google', 'duckduckgo', 'bing'];

export const SEARCH_PROVIDER_LABELS: Record<SearchProvider, string> = {
  google: 'Google',
  duckduckgo: 'DuckDuckGo',
  bing: 'Bing',
};

/** The default provider, used when the caller does not choose one. */
export const DEFAULT_SEARCH_PROVIDER: SearchProvider = 'google';

/** Whether `value` is a known provider. */
export function isSearchProvider(value: unknown): value is SearchProvider {
  return value === 'google' || value === 'duckduckgo' || value === 'bing';
}

const PROVIDER_ENDPOINTS: Record<SearchProvider, (query: string) => string> = {
  google: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  duckduckgo: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
};

/**
 * The URL for a query at a provider.
 *
 * An empty or whitespace-only query is a caller bug; it throws rather than
 * silently opening a bare search home page, because a button that opens
 * Google for nothing looks broken and must fail loudly in tests.
 */
export function searchUrl(provider: SearchProvider, query: string): string {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new Error('searchUrl requires a non-empty query');
  }
  // The Record type is total over SearchProvider, so a missing endpoint is a
  // compile error at the definition site, not a runtime case.
  return PROVIDER_ENDPOINTS[provider](trimmed);
}

/** The opener signature, matching `window.open`'s parameter list. */
export type WebSearchOpener = (url: string, target: string, features: string) => unknown;

const WINDOW_FEATURES = 'noopener,noreferrer';

/**
 * Open a web search for `query` in a new tab.
 *
 * Returns true when an opener was invoked, false when there is no window to
 * open in (tests, SSR) or the query is empty. Never throws into the UI.
 */
export function openWebSearch(
  query: string,
  provider: SearchProvider = DEFAULT_SEARCH_PROVIDER,
  opener?: WebSearchOpener,
): boolean {
  const trimmed = query.trim();
  if (trimmed.length === 0) return false;

  const open = opener ?? (typeof window !== 'undefined' ? window.open.bind(window) : undefined);
  if (!open) return false;

  try {
    open(searchUrl(provider, trimmed), '_blank', WINDOW_FEATURES);
    return true;
  } catch {
    return false;
  }
}
