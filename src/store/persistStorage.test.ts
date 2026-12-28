/**
 * Persisted state must fail soft: a corrupt entry reads as "nothing stored"
 * and a blocked or full storage must not throw out of a store write.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSafePersistStorage } from '@/store/persistStorage';

interface FakeStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** A minimal in-memory `Storage` stand-in, swapped in as the global. */
function fakeStorage(initial: Record<string, string> = {}): FakeStorageLike {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
    removeItem: (key) => {
      entries.delete(key);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSafePersistStorage', () => {
  it('round-trips a stored value', () => {
    const fake = fakeStorage();
    vi.stubGlobal('localStorage', fake);
    const storage = createSafePersistStorage<{ density: string }>();

    storage.setItem('papyrus.prefs', { state: { density: 'compact' }, version: 1 });

    expect(storage.getItem('papyrus.prefs')).toEqual({
      state: { density: 'compact' },
      version: 1,
    });
  });

  it('reads a missing key as nothing stored', () => {
    vi.stubGlobal('localStorage', fakeStorage());
    expect(createSafePersistStorage().getItem('papyrus.prefs')).toBeNull();
  });

  it('reads truncated JSON as nothing stored instead of throwing', () => {
    vi.stubGlobal('localStorage', fakeStorage({ 'papyrus.prefs': '{"state":{"density":"com' }));
    expect(createSafePersistStorage().getItem('papyrus.prefs')).toBeNull();
  });

  it('reads a throwing getItem as nothing stored', () => {
    const fake = fakeStorage();
    fake.getItem = () => {
      throw new Error('storage blocked');
    };
    vi.stubGlobal('localStorage', fake);

    expect(() => createSafePersistStorage().getItem('papyrus.prefs')).not.toThrow();
    expect(createSafePersistStorage().getItem('papyrus.prefs')).toBeNull();
  });

  it('swallows a throwing setItem (quota full) instead of breaking the write', () => {
    const fake = fakeStorage();
    fake.setItem = () => {
      throw new Error('quota exceeded');
    };
    vi.stubGlobal('localStorage', fake);
    const storage = createSafePersistStorage<{ density: string }>();

    expect(() =>
      storage.setItem('papyrus.prefs', { state: { density: 'compact' }, version: 1 }),
    ).not.toThrow();
  });

  it('swallows a throwing removeItem', () => {
    const fake = fakeStorage({ 'papyrus.prefs': '{}' });
    fake.removeItem = () => {
      throw new Error('storage blocked');
    };
    vi.stubGlobal('localStorage', fake);

    expect(() => createSafePersistStorage().removeItem('papyrus.prefs')).not.toThrow();
  });

  it('treats a missing localStorage as nothing stored and writes nowhere', () => {
    vi.stubGlobal('localStorage', undefined);
    const storage = createSafePersistStorage<{ density: string }>();

    expect(storage.getItem('papyrus.prefs')).toBeNull();
    expect(() =>
      storage.setItem('papyrus.prefs', { state: { density: 'compact' }, version: 1 }),
    ).not.toThrow();
    expect(() => storage.removeItem('papyrus.prefs')).not.toThrow();
  });
});
