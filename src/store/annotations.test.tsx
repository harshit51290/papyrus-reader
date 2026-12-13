import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useAnnotations, CONTENT_SAVE_DEBOUNCE_MS } from '@/store/annotations';
import { VERSION_RING_SIZE } from '@/lib/annotationHistory';
import type { Annotation } from '@/lib/annotations';
import {
  listAnnotations,
  updateAnnotation,
  createAnnotation,
  trashAnnotation,
  restoreAnnotation,
  deleteAnnotation,
  setAnnotationColor,
} from '@/lib/api';

/**
 * The annotation store's own seams: the auto-save debounce (feature 495) and
 * the per-annotation version ring (feature 496).
 *
 * The API layer is mocked; everything else — the timers, the history, the
 * re-derivation — runs for real.
 */

vi.mock('@/lib/api', () => ({
  listAnnotations: vi.fn(),
  updateAnnotation: vi.fn(),
  createAnnotation: vi.fn(),
  trashAnnotation: vi.fn(),
  restoreAnnotation: vi.fn(),
  deleteAnnotation: vi.fn(),
  setAnnotationColor: vi.fn(),
}));

const docId = 'doc-1';

/** A mutable fake backend row. */
let rows: Annotation[];

function row(id: string, content: string, updatedAt = '2026-01-01 00:00:00'): Annotation {
  return {
    id,
    document_id: docId,
    page_number: 1,
    annotation_type: 'highlight',
    content,
    color: '#facc15',
    selected_text: `passage ${id}`,
    rects: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.02 }],
    tags: [],
    rotation: 0,
    layer: '',
    geometry: { kind: 'none' },
    created_at: '2026-01-01 00:00:00',
    updated_at: updatedAt,
    deleted_at: null,
  };
}

beforeEach(() => {
  rows = [row('a1', 'first note', '2026-01-01 00:00:00')];
  vi.mocked(listAnnotations).mockResolvedValue([...rows]);
  vi.mocked(updateAnnotation).mockImplementation(
    async (id: string, patch: Parameters<typeof updateAnnotation>[1]) => {
      const found = rows.find((a) => a.id === id);
      if (!found) throw new Error(`Not found: annotation ${id}`);
      Object.assign(found, patch);
      found.updated_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
      return { ...found };
    },
  );
  vi.mocked(trashAnnotation).mockImplementation(async (id: string) => {
    const found = rows.find((a) => a.id === id);
    if (!found) throw new Error(`Not found: annotation ${id}`);
    found.deleted_at = '2026-01-02 00:00:00';
    return { ...found };
  });
  vi.mocked(restoreAnnotation).mockImplementation(async (id: string) => {
    const found = rows.find((a) => a.id === id);
    if (!found) throw new Error(`Not found: annotation ${id}`);
    found.deleted_at = null;
    return { ...found };
  });
  vi.mocked(deleteAnnotation).mockResolvedValue(undefined);
  vi.mocked(setAnnotationColor).mockResolvedValue(1);
  vi.mocked(createAnnotation).mockResolvedValue(row('new', ''));
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('auto-save debounce (feature 495)', () => {
  it('does not write on every keystroke; writes once after the quiet period', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnotations(docId));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      result.current.scheduleContentSave('a1', 'v1');
      result.current.scheduleContentSave('a1', 'v12');
      result.current.scheduleContentSave('a1', 'v123');
    });

    expect(vi.mocked(updateAnnotation)).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTENT_SAVE_DEBOUNCE_MS);
    });

    expect(vi.mocked(updateAnnotation)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateAnnotation)).toHaveBeenCalledWith('a1', { content: 'v123' });
  });

  it('flush writes the pending value immediately', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnotations(docId));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      result.current.scheduleContentSave('a1', 'pending');
    });
    await act(async () => {
      result.current.flushContentSave('a1');
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(vi.mocked(updateAnnotation)).toHaveBeenCalledWith('a1', { content: 'pending' });
  });

  it('cancel drops the pending value without writing', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnotations(docId));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      result.current.scheduleContentSave('a1', 'abandoned');
      result.current.cancelContentSave('a1');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTENT_SAVE_DEBOUNCE_MS * 2);
    });

    expect(vi.mocked(updateAnnotation)).not.toHaveBeenCalled();
  });

  it('debounces each annotation independently', async () => {
    vi.useFakeTimers();
    rows.push(row('a2', 'second', '2026-01-01 00:00:01'));
    const { result } = renderHook(() => useAnnotations(docId));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      result.current.scheduleContentSave('a1', 'for first');
      result.current.scheduleContentSave('a2', 'for second');
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTENT_SAVE_DEBOUNCE_MS);
    });

    expect(vi.mocked(updateAnnotation)).toHaveBeenCalledWith('a1', { content: 'for first' });
    expect(vi.mocked(updateAnnotation)).toHaveBeenCalledWith('a2', { content: 'for second' });
  });
});

describe('version history (feature 496)', () => {
  it('records the displaced state on edit', async () => {
    const { result } = renderHook(() => useAnnotations(docId));

    await waitFor(() => expect(result.current.annotations).toHaveLength(1));

    await act(async () => {
      await result.current.edit('a1', { content: 'second note' });
    });

    const versions = result.current.versions('a1');
    expect(versions).toHaveLength(1);
    expect(versions[0].snapshot.content).toBe('first note');
  });

  it('records on the debounced auto-save path too', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnotations(docId));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      result.current.scheduleContentSave('a1', 'typed once');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTENT_SAVE_DEBOUNCE_MS);
    });

    expect(result.current.versions('a1').map((v) => v.snapshot.content)).toEqual(['first note']);
  });

  it('caps the ring at VERSION_RING_SIZE', async () => {
    const { result } = renderHook(() => useAnnotations(docId));

    await waitFor(() => expect(result.current.annotations).toHaveLength(1));

    for (let i = 0; i < VERSION_RING_SIZE + 5; i += 1) {
      await act(async () => {
        await result.current.edit('a1', { content: `edit ${i}` });
      });
    }

    expect(result.current.versions('a1')).toHaveLength(VERSION_RING_SIZE);
  });

  it('restoreVersion writes the snapshot back and is itself undoable', async () => {
    const { result } = renderHook(() => useAnnotations(docId));

    await waitFor(() => expect(result.current.annotations).toHaveLength(1));

    await act(async () => {
      await result.current.edit('a1', { content: 'second note' });
    });

    const [prior] = result.current.versions('a1');
    expect(prior.snapshot.content).toBe('first note');

    await act(async () => {
      await result.current.restoreVersion('a1', prior);
    });

    // The row was written back to the old contentâ€¦
    expect(vi.mocked(updateAnnotation)).toHaveBeenLastCalledWith(
      'a1',
      expect.objectContaining({ content: 'first note' }),
    );
    // â€¦and the restore itself recorded the state it displaced.
    expect(result.current.versions('a1')[0].snapshot.content).toBe('second note');
  });

  it('destroy drops the annotationâ€™s history', async () => {
    const { result } = renderHook(() => useAnnotations(docId));

    await waitFor(() => expect(result.current.annotations).toHaveLength(1));

    await act(async () => {
      await result.current.edit('a1', { content: 'second note' });
    });
    expect(result.current.versions('a1')).toHaveLength(1);

    await act(async () => {
      await result.current.destroy('a1');
    });
    expect(result.current.versions('a1')).toHaveLength(0);
  });

  it('clearAnnotationHistory drops the ring without touching the row', async () => {
    const { result } = renderHook(() => useAnnotations(docId));

    await waitFor(() => expect(result.current.annotations).toHaveLength(1));

    await act(async () => {
      await result.current.edit('a1', { content: 'second note' });
      result.current.clearAnnotationHistory('a1');
    });

    expect(result.current.versions('a1')).toHaveLength(0);
    expect(rows[0].content).toBe('second note');
  });
});
