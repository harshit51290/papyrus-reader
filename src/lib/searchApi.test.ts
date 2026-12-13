/**
 * The search scope wire format (feature 599 adds the collection).
 *
 * A saved search stores its scope as JSON, and the UI switches scope as a
 * discriminated union. If either side loses the collection on the way
 * through, a saved "this shelf only" search silently widens to the whole
 * library — the exact failure the other scope payloads are pinned against.
 * One test drives the parsing boundary the way a remembered history row
 * arrives; the rest run the pure functions without React and without Tauri.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { readerScope, searchListHistory, wireScope } from '@/lib/searchApi';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

/** Flips the Tauri bridge detection the way a real Tauri window would. */
function setTauri(value: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (value) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

describe('the collection scope rides the wire intact (feature 599)', () => {
  it('maps the reader-facing scope to the backend field names', () => {
    expect(wireScope({ kind: 'collection', collectionId: 'coll-1' })).toEqual({
      kind: 'collection',
      collection_id: 'coll-1',
    });
  });

  it('maps a stored collection scope back to the reader-facing one', () => {
    expect(readerScope({ kind: 'collection', collection_id: 'coll-1' })).toEqual({
      kind: 'collection',
      collectionId: 'coll-1',
    });
  });

  it('carries the collection through a save-and-recall round trip', () => {
    // The scope a panel saves is the scope a panel recalls: narrowing the
    // search to a shelf must survive both spellings of the field names.
    const scope = { kind: 'collection' as const, collectionId: 'c-2' };
    const wire = wireScope(scope);
    expect(wire).not.toBeNull();
    expect(readerScope(wire as NonNullable<typeof wire>)).toEqual(scope);
  });

  describe('parsing remembered searches', () => {
    beforeEach(() => setTauri(true));
    afterEach(() => {
      setTauri(false);
      vi.mocked(invoke).mockReset();
    });

    it('accepts a collection scope in a remembered history row', async () => {
      const raw = {
        id: 'h1',
        query: 'beach',
        scope: { kind: 'collection', collection_id: 'coll-7' },
        created_at: '2026-01-01T00:00:00Z',
        last_run_at: '2026-01-01T00:00:00Z',
        run_count: 3,
      };
      vi.mocked(invoke).mockResolvedValueOnce([raw]);

      const entries = await searchListHistory({});

      expect(entries).toHaveLength(1);
      expect(entries[0].scope).toEqual({ kind: 'collection', collection_id: 'coll-7' });
    });
  });
});
