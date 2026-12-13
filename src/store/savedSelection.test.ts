import { beforeEach, describe, expect, it } from 'vitest';
import { savedSelectionFor, useSavedSelection } from '@/store/savedSelection';

/**
 * Feature 65: the session memory — one selection per document, replaced on
 * save, cleared on demand.
 */

beforeEach(() => {
  useSavedSelection.getState().clearAll();
});

describe('useSavedSelection (feature 65)', () => {
  it('starts empty', () => {
    expect(useSavedSelection.getState().byDocument).toEqual({});
  });

  it('saves a selection retrievable per document', () => {
    useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'first' }, 1);
    useSavedSelection.getState().save({ documentId: 'b', page: 2, text: 'second' }, 2);

    expect(savedSelectionFor(useSavedSelection.getState().byDocument, 'a')?.text).toBe('first');
    expect(savedSelectionFor(useSavedSelection.getState().byDocument, 'b')?.page).toBe(2);
  });

  it('replaces rather than accumulates per document', () => {
    useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'old' }, 1);
    const newer = useSavedSelection.getState().save({ documentId: 'a', page: 5, text: 'new' }, 2);

    expect(Object.keys(useSavedSelection.getState().byDocument)).toEqual(['a']);
    expect(savedSelectionFor(useSavedSelection.getState().byDocument, 'a')).toEqual(newer);
  });

  it('returns the saved selection with a stable id', () => {
    const first = useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'same' }, 1);
    const second = useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'same' }, 2);
    expect(second.id).toBe(first.id);
  });

  it('clears one document without touching the others', () => {
    useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'keep me' }, 1);
    useSavedSelection.getState().save({ documentId: 'b', page: 1, text: 'clear me' }, 1);
    useSavedSelection.getState().clear('b');

    expect(savedSelectionFor(useSavedSelection.getState().byDocument, 'a')).not.toBeNull();
    expect(savedSelectionFor(useSavedSelection.getState().byDocument, 'b')).toBeNull();
  });

  it('clear on an absent document is a no-op', () => {
    const before = useSavedSelection.getState().byDocument;
    useSavedSelection.getState().clear('nope');
    expect(useSavedSelection.getState().byDocument).toBe(before);
  });

  it('clearAll empties the map', () => {
    useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'x' }, 1);
    useSavedSelection.getState().clearAll();
    expect(useSavedSelection.getState().byDocument).toEqual({});
  });
});

describe('savedSelectionFor (feature 65)', () => {
  it('returns null for a null or undefined document id', () => {
    expect(savedSelectionFor({ a: savedSelectionForDoc() }, null)).toBeNull();
    expect(savedSelectionFor({}, undefined)).toBeNull();
  });
});

function savedSelectionForDoc() {
  return useSavedSelection.getState().save({ documentId: 'a', page: 1, text: 'x' }, 1);
}
