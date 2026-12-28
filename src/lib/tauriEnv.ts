/**
 * Single source of truth for detecting the Tauri desktop runtime.
 *
 * Replaces 13 duplicated `isTauri()` helpers across `src/lib/*Api.ts` and stores.
 */
export function isTauri(): boolean {
  return (
    typeof window !== 'undefined' &&
    ('__TAURI_INTERNALS__' in window || '__TAURI__' in window)
  );
}
