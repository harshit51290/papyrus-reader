import { describe, expect, it } from 'vitest';
import {
  createSavedSelection,
  findSavedSelection,
  fnv1a,
  savedSelectionFromAnchor,
  savedSelectionId,
} from '@/lib/savedSelection';

/**
 * Feature 65: the saved-selection shape and its stable id, pinned.
 */

const base = { documentId: 'doc-1', page: 3, text: 'The quick brown fox.' };

describe('fnv1a', () => {
  it('is deterministic and 8 hex chars', () => {
    expect(fnv1a('hello')).toBe(fnv1a('hello'));
    expect(fnv1a('hello')).toMatch(/^[0-9a-f]{8}$/);
  });

  it('differs for different inputs', () => {
    expect(fnv1a('hello')).not.toBe(fnv1a('world'));
    expect(fnv1a('a')).not.toBe(fnv1a('b'));
  });

  it('handles empty input', () => {
    expect(fnv1a('')).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('savedSelectionId (feature 65)', () => {
  it('is document + page + passage hash', () => {
    expect(savedSelectionId('doc-1', 3, 'abc')).toBe(`doc-1:3:${fnv1a('abc')}`);
  });

  it('ignores surrounding whitespace when hashing', () => {
    expect(savedSelectionId('d', 1, '  abc  ')).toBe(savedSelectionId('d', 1, 'abc'));
  });

  it('differs across pages and documents for the same passage', () => {
    expect(savedSelectionId('d', 1, 'abc')).not.toBe(savedSelectionId('d', 2, 'abc'));
    expect(savedSelectionId('d1', 1, 'abc')).not.toBe(savedSelectionId('d2', 1, 'abc'));
  });
});

describe('createSavedSelection (feature 65)', () => {
  it('produces the documented shape', () => {
    const saved = createSavedSelection({ ...base, quadCount: 4 }, 1_700_000_000_000);
    expect(saved).toEqual({
      id: savedSelectionId('doc-1', 3, 'The quick brown fox.'),
      documentId: 'doc-1',
      page: 3,
      text: 'The quick brown fox.',
      quadCount: 4,
      savedAt: 1_700_000_000_000,
    });
  });

  it('defaults quadCount to 0 and clamps negatives', () => {
    expect(createSavedSelection(base).quadCount).toBe(0);
    expect(createSavedSelection({ ...base, quadCount: -2 }).quadCount).toBe(0);
  });

  it('coerces a nonsense page to 1', () => {
    expect(createSavedSelection({ ...base, page: 0 }).page).toBe(1);
    expect(createSavedSelection({ ...base, page: Number.NaN }).page).toBe(1);
  });

  it('saving the same passage twice yields the same id', () => {
    const a = createSavedSelection(base);
    const b = createSavedSelection(base);
    expect(a.id).toBe(b.id);
  });
});

describe('savedSelectionFromAnchor (feature 65)', () => {
  it('carries page, text and quad count across, nothing else', () => {
    const saved = savedSelectionFromAnchor(
      'doc-9',
      { page: 7, text: 'passage', quads: [{}, {}, {}] },
      123,
    );
    expect(saved.page).toBe(7);
    expect(saved.text).toBe('passage');
    expect(saved.quadCount).toBe(3);
    expect(saved.documentId).toBe('doc-9');
    expect(saved.savedAt).toBe(123);
  });

  it('tolerates a missing quads array', () => {
    const saved = savedSelectionFromAnchor('doc-9', { page: 1, text: 'x' });
    expect(saved.quadCount).toBe(0);
  });
});

describe('findSavedSelection (feature 65)', () => {
  it('finds the document’s selection and misses others', () => {
    const saved = createSavedSelection(base);
    expect(findSavedSelection({ 'doc-1': saved }, 'doc-1')?.id).toBe(saved.id);
    expect(findSavedSelection({ 'doc-1': saved }, 'doc-2')).toBeNull();
    expect(findSavedSelection({}, 'doc-1')).toBeNull();
  });
});
