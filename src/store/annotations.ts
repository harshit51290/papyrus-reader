import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  trashAnnotation,
  createAnnotation,
  updateAnnotation,
  restoreAnnotation,
  deleteAnnotation,
  setAnnotationColor,
  listAnnotations,
} from '@/lib/api';
import {
  DEFAULT_HIGHLIGHT_COLOR,
  isLive,
  normalizeHighlightColor,
  type Annotation,
  type AnnotationSort,
  type AnnotationType,
} from '@/lib/annotations';
import {
  clearAllVersions,
  clearVersions,
  recordVersion,
  versionsOf,
  type AnnotationHistory,
  type AnnotationVersion,
} from '@/lib/annotationHistory';
import { debounce, type Debounced } from '@/lib/debounce';
import { quadsForAngle, type Quad } from '@/lib/annotationGeometry';

/** Filter applied to the in-memory listing (features 500, 501). */
export interface AnnotationQuery {
  type?: AnnotationType | 'all';
  color?: string | 'all';
  tag?: string | 'all';
  /** Free text over the passage and the note. */
  text?: string;
  includeDeleted?: boolean;
  sort?: AnnotationSort;
}

/**
 * How long to wait after the reader stops typing before the note under a
 * highlight is written (feature 495).
 *
 * Long enough to coalesce a sentence, short enough that a thought typed and
 * never blurred still reaches the database. The blur path flushes, so in
 * practice the write lands sooner.
 */
export const CONTENT_SAVE_DEBOUNCE_MS = 800;

/** The default, applied when no filter is supplied. */
export const DEFAULT_QUERY: Required<AnnotationQuery> = {
  type: 'all',
  color: 'all',
  tag: 'all',
  text: '',
  includeDeleted: false,
  sort: 'page',
};

export interface HighlightRequest {
  page: number;
  text: string;
  rects: Quad[];
  /** The page's total rotation when the selection was made. */
  rotation: number;
}

/**
 * Per-document annotation state, plus the mutations the UI performs.
 *
 * Kept separate from the reader store on purpose. `useReader` holds *view*
 * state that survives a document change (zoom, rotation, spread); annotations
 * belong to one document and must not leak into the next. Keeping them in their
 * own store means `documentId` is the only coupling, and a stale async response
 * cannot write into a different document's list.
 *
 * Every mutation goes to the backend first and only then updates local state.
 * The optimistic alternative would need a rollback path for each of eight
 * mutations, and a highlight that appears and then vanishes on a failed write is
 * worse than one that does not appear.
 */
export function useAnnotations(documentId: string | null) {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState<AnnotationQuery>(DEFAULT_QUERY);
  const /** Bumped after every mutation, to force the listing to re-derive. */ [
      revision,
      setRevision,
    ] = useState(0);
  /**
   * The per-annotation version ring (feature 496): the last
   * {@link VERSION_RING_SIZE} states of every annotation, recorded before
   * each save.
   */
  const [history, setHistory] = useState<AnnotationHistory>({});
  /**
   * A live view of the listing for the save paths to read the *prior* state
   * from, before the backend answers.
   */
  const annotationsRef = useRef<Annotation[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    annotationsRef.current = annotations;
  }, [annotations]);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  /** Records the current state of `id` as a version, if it is known. */
  const recordCurrent = useCallback((id: string) => {
    const prior = annotationsRef.current.find((a) => a.id === id);
    if (!prior) return;
    // Detach NOW, not inside the state updater: React runs updaters after the
    // await resumes, by which point the backend mock may already have mutated
    // the shared row object.
    const detached: Annotation = {
      ...prior,
      rects: prior.rects.map((rect) => ({ ...rect })),
      tags: [...prior.tags],
      geometry: { ...prior.geometry },
    };
    setHistory((h) => recordVersion(h, id, detached));
  }, []);

  /** Clears the history when the document changes (feature 496). */
  useEffect(() => {
    setHistory(clearAllVersions());
  }, [documentId]);

  const refresh = useCallback(() => setRevision((r) => r + 1), []);

  useEffect(() => {
    if (!documentId) {
      setAnnotations([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    // `include_deleted: true` on purpose.
    //
    // The panel has a trash view (feature 497), and the trash is a *filter* over
    // one list, not a second query. Fetching the live rows only would mean the
    // trashed ones were never in the list and the trash view could never show
    // anything — the restore button would have nothing to restore.
    listAnnotations(documentId, { include_deleted: true })
      .then((list) => {
        if (!cancelled) {
          setAnnotations(list);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [documentId, revision]);

  /** Records a failure without losing the existing list. */
  const fail = useCallback((e: unknown) => {
    setError(e instanceof Error ? e.message : String(e));
  }, []);

  /**
   * Creates a highlight (feature 451).
   *
   * Returns the created annotation so the caller can toast its page, rather than
   * leaving it to re-query and hope the new row is in the list it reads back.
   */
  const highlight = useCallback(
    async (request: HighlightRequest): Promise<Annotation> => {
      if (!documentId) throw new Error('no document open');
      const created = await createAnnotation({
        document_id: documentId,
        page_number: request.page,
        annotation_type: 'highlight',
        selected_text: request.text,
        color: DEFAULT_HIGHLIGHT_COLOR,
        rects: request.rects,
        rotation: request.rotation,
      });
      refresh();
      return created;
    },
    [documentId, refresh],
  );

  /** Creates a mark of any type and colour (features 451–455). */
  const create = useCallback(
    async (
      request: HighlightRequest,
      type: AnnotationType,
      color?: string,
    ): Promise<Annotation> => {
      if (!documentId) throw new Error('no document open');
      const created = await createAnnotation({
        document_id: documentId,
        page_number: request.page,
        annotation_type: type,
        selected_text: request.text,
        color: normalizeHighlightColor(color ?? DEFAULT_HIGHLIGHT_COLOR),
        rects: request.rects,
        rotation: request.rotation,
      });
      refresh();
      return created;
    },
    [documentId, refresh],
  );

  const edit = useCallback(
    async (id: string, patch: Parameters<typeof updateAnnotation>[1]) => {
      // Feature 496: keep the state about to be displaced.
      recordCurrent(id);
      const updated = await updateAnnotation(id, patch);
      refresh();
      return updated;
    },
    [refresh, recordCurrent],
  );

  /**
   * The debounced content save (feature 495), one timer per annotation.
   *
   * Typing in the note under a highlight schedules a write for the moment
   * the reader stops; the blur path flushes it. `updateAnnotation` is called
   * exactly once per quiet period, with the latest text — never one call
   * per keystroke, and never with a stale intermediate value.
   */
  const runContentSave = useCallback(
    (id: string, content: string) => {
      if (mounted.current) recordCurrent(id);
      updateAnnotation(id, { content })
        .then(() => {
          if (mounted.current) refresh();
        })
        .catch((e: unknown) => {
          if (mounted.current) fail(e);
        });
    },
    [recordCurrent, refresh, fail],
  );

  const contentSavers = useRef(new Map<string, Debounced<[string, string]>>());

  const saverFor = useCallback(
    (id: string) => {
      let saver = contentSavers.current.get(id);
      if (!saver) {
        saver = debounce(runContentSave, CONTENT_SAVE_DEBOUNCE_MS);
        contentSavers.current.set(id, saver);
      }
      return saver;
    },
    [runContentSave],
  );

  /** Schedules (or replaces) the pending content save for one note. */
  const scheduleContentSave = useCallback(
    (id: string, content: string) => saverFor(id)(id, content),
    [saverFor],
  );

  /** Writes the pending content save now, if there is one (feature 495). */
  const flushContentSave = useCallback((id?: string) => {
    if (id !== undefined) {
      contentSavers.current.get(id)?.flush();
      return;
    }
    for (const saver of contentSavers.current.values()) saver.flush();
  }, []);

  /** Drops the pending content save without writing (Escape abandoned it). */
  const cancelContentSave = useCallback((id?: string) => {
    if (id !== undefined) {
      contentSavers.current.get(id)?.cancel();
      return;
    }
    for (const saver of contentSavers.current.values()) saver.cancel();
  }, []);

  // Feature 495: flush and reset savers when switching or leaving a document.
  useEffect(() => {
    const savers = contentSavers.current;
    return () => {
      for (const saver of savers.values()) saver.flush();
      savers.clear();
    };
  }, [documentId]);

  /**
   * Record a version before a recolour, too — a colour change displaces the
   * state the reader had (feature 496).
   */
  const recolor = useCallback(
    async (ids: string[], color: string) => {
      for (const id of ids) recordCurrent(id);
      const changed = await setAnnotationColor(ids, normalizeHighlightColor(color));
      refresh();
      return changed;
    },
    [refresh, recordCurrent],
  );

  const trash = useCallback(
    async (id: string) => {
      recordCurrent(id);
      const trashed = await trashAnnotation(id);
      refresh();
      return trashed;
    },
    [refresh, recordCurrent],
  );

  const restore = useCallback(
    async (id: string) => {
      recordCurrent(id);
      const restored = await restoreAnnotation(id);
      refresh();
      return restored;
    },
    [refresh, recordCurrent],
  );

  const destroy = useCallback(
    async (id: string) => {
      // A destroyed annotation's versions are gone with it (feature 496).
      setHistory((h) => clearVersions(h, id));
      await deleteAnnotation(id);
      refresh();
    },
    [refresh],
  );

  /**
   * The live annotations for one page.
   *
   * Rotation is *not* resolved here: `AnnotationLayer` owns that, because it is
   * the thing that knows the page's current angle. Resolving it in the store
   * would mean threading a rotation argument through every caller and getting
   * two different answers as soon as one of them forgot.
   *
   * Kept out of the memo on purpose — this is a filter over a list the caller
   * already has, and memoising per page number would allocate a cache keyed on
   * every page the reader has ever visited.
   */
  const liveForPage = useCallback(
    (page: number) => annotations.filter((a) => a.page_number === page && isLive(a)),
    [annotations],
  );

  /** Every distinct tag in use, for the filter (feature 499). */
  const tags = useMemo(() => {
    const seen = new Set<string>();
    for (const a of annotations) for (const tag of a.tags) seen.add(tag);
    return [...seen].sort();
  }, [annotations]);

  /** The filtered listing the panel shows. */
  const filtered = useMemo(() => {
    const { type, color, tag, text, sort = 'page', includeDeleted } = query;
    const needle = (text ?? '').trim().toLowerCase();

    const matched = annotations.filter((a) => {
      if (!includeDeleted && !isLive(a)) return false;
      if (type !== 'all' && a.annotation_type !== type) return false;
      if (color !== 'all' && a.color.toLowerCase() !== color) return false;
      if (tag !== undefined && tag !== 'all' && !a.tags.includes(tag)) return false;
      if (needle.length > 0) {
        const haystack = `${a.selected_text} ${a.content}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    return sortAnnotations(matched, sort);
  }, [annotations, query]);

  /** Number in the trash, for the panel's count (feature 497). */
  const trashedCount = useMemo(() => annotations.filter((a) => !isLive(a)).length, [annotations]);

  /** The versions recorded for `id`, newest first (feature 496). */
  const versions = useCallback((id: string) => versionsOf(history, id), [history]);

  /**
   * Writes a recorded version back (feature 496).
   *
   * Goes through {@link edit}, which records the state being displaced —
   * so a restore is itself undoable, the way an undo stack should behave.
   */
  const restoreVersion = useCallback(
    async (id: string, version: AnnotationVersion) => {
      const snap = version.snapshot;
      return edit(id, {
        annotation_type: snap.annotation_type,
        content: snap.content,
        color: snap.color,
        rects: snap.rects,
        rotation: snap.rotation,
        tags: snap.tags,
      });
    },
    [edit],
  );

  /** Drops the recorded versions for `id` (feature 496). */
  const clearAnnotationHistory = useCallback(
    (id: string) => setHistory((h) => clearVersions(h, id)),
    [],
  );

  return {
    annotations,
    filtered,
    tags,
    trashedCount,
    loading,
    error,
    query,
    setQuery,
    highlight,
    create,
    edit,
    scheduleContentSave,
    flushContentSave,
    cancelContentSave,
    versions,
    restoreVersion,
    clearAnnotationHistory,
    recolor,
    trash,
    restore,
    destroy,
    liveForPage,
    refresh,
    fail,
  };
}

/**
 * Sorts a listing the way the backend does.
 *
 * Deliberately duplicated rather than imported: the backend sorts in SQL, this
 * sorts in memory, and neither can call the other. The page-order tie-break uses
 * the *captured* frame (angle 0) rather than the on-screen one, so the order a
 * reader sees does not change when they rotate the page.
 */
function sortAnnotations(list: Annotation[], sort: AnnotationSort): Annotation[] {
  const copy = [...list];
  switch (sort) {
    case 'color':
      copy.sort(
        (a, b) =>
          a.color.localeCompare(b.color) ||
          a.page_number - b.page_number ||
          a.created_at.localeCompare(b.created_at),
      );
      break;
    case 'date':
      copy.sort(
        (a, b) => b.created_at.localeCompare(a.created_at) || a.page_number - b.page_number,
      );
      break;
    default:
      copy.sort(
        (a, b) =>
          a.page_number - b.page_number ||
          topmostQuad(a) - topmostQuad(b) ||
          a.created_at.localeCompare(b.created_at),
      );
  }
  return copy;
}

function topmostQuad(annotation: Annotation): number {
  const quads = quadsForAngle(annotation.rects, annotation.rotation, 0);
  let best = Infinity;
  for (const q of quads) if (q.y < best) best = q.y;
  return Number.isFinite(best) ? best : 0;
}
