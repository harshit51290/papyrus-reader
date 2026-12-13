/**
 * Browser-side stand-ins for the annotation commands.
 *
 * The reader runs in three places: the Tauri desktop app, a plain browser via
 * the Vite dev server (which is how the Playwright suite drives it), and later
 * the WASM build. In the latter two the Rust core is absent, and every
 * annotation call would reject — so a reader who opens a PDF in a browser sees
 * a highlight button that silently does nothing.
 *
 * These stores keep the whole annotation feature exercisable without a backend:
 * the same UI code paths run, the geometry and CSS are the real ones, and the
 * only thing missing is durability. `isBrowserOnly` marks the panel so nobody
 * mistakes a session's highlights for saved ones.
 *
 * Keyed by document id, so opening a second document cannot show the first
 * one's annotations.
 */

import type {
  Annotation,
  AnnotationFilter,
  AnnotationSort,
  CreateAnnotationParams,
  UpdateAnnotationParams,
} from '@/lib/annotations';
import { quadsForAngle, topmost } from '@/lib/annotationGeometry';

/** documentId → its annotations. */
const stores = new Map<string, Annotation[]>();

let sequence = 0;

/** A distinct id, since `crypto.randomUUID` is unavailable on insecure origins. */
function nextId(): string {
  sequence += 1;
  return `local-${Date.now().toString(36)}-${sequence}`;
}

function now(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function requireStore(documentId: string): Annotation[] {
  let list = stores.get(documentId);
  if (!list) {
    list = [];
    stores.set(documentId, list);
  }
  return list;
}

function matches(a: Annotation, filter: AnnotationFilter): boolean {
  if (!filter.include_deleted && a.deleted_at !== null) return false;
  if (filter.annotation_type && a.annotation_type !== filter.annotation_type) return false;
  if (filter.color && a.color.toLowerCase() !== filter.color.toLowerCase()) return false;
  if (filter.tag && !a.tags.includes(filter.tag)) return false;
  if (filter.page && a.page_number !== filter.page) return false;
  return true;
}

/**
 * Sorts the way the Rust service does.
 *
 * Both implementations have to agree or the order changes the moment the reader
 * switches between the desktop app and a browser session, which reads as a bug
 * in one of them.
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
      // Page order, then top-to-bottom on the page. The positional tie-break
      // matters: two highlights created in the same second on the same page
      // would otherwise come back in an arbitrary order.
      copy.sort(
        (a, b) =>
          a.page_number - b.page_number ||
          topmost(quadsForAngle(a.rects, a.rotation, 0)) -
            topmost(quadsForAngle(b.rects, b.rotation, 0)) ||
          a.created_at.localeCompare(b.created_at),
      );
  }
  return copy;
}

export const fakeListAnnotations = async (
  documentId: string,
  filter: AnnotationFilter = {},
  sort: AnnotationSort = 'page',
): Promise<Annotation[]> =>
  sortAnnotations(
    requireStore(documentId).filter((a) => matches(a, filter)),
    sort,
  );

export const fakeAnnotationsOnPage = async (documentId: string, page: number) =>
  sortAnnotations(
    requireStore(documentId).filter((a) => matches(a, { page })),
    'page',
  );

export const fakeAnnotationPageCounts = async (
  documentId: string,
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  for (const a of requireStore(documentId)) {
    if (a.deleted_at === null) counts[a.page_number] = (counts[a.page_number] ?? 0) + 1;
  }
  return counts;
};

export const fakeCreateAnnotation = async (params: CreateAnnotationParams): Promise<Annotation> => {
  const annotation: Annotation = {
    id: nextId(),
    document_id: params.document_id,
    page_number: params.page_number,
    annotation_type: params.annotation_type ?? 'highlight',
    content: params.content ?? '',
    color: (params.color ?? '#facc15').toLowerCase(),
    selected_text: params.selected_text,
    rects: params.rects,
    tags: params.tags ?? [],
    rotation: params.rotation ?? 0,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    layer: params.layer ?? '',
    geometry: params.geometry ?? { kind: 'none' },
  };
  requireStore(params.document_id).push(annotation);
  return { ...annotation, rects: [...annotation.rects], tags: [...annotation.tags] };
};

export const fakeUpdateAnnotation = async (
  id: string,
  params: UpdateAnnotationParams,
): Promise<Annotation> => {
  for (const list of stores.values()) {
    const found = list.find((a) => a.id === id);
    if (!found) continue;
    if (params.annotation_type) found.annotation_type = params.annotation_type;
    if (params.content !== undefined) found.content = params.content;
    if (params.color) found.color = params.color.toLowerCase();
    if (params.rects) found.rects = params.rects;
    if (params.rotation !== undefined) found.rotation = params.rotation;
    if (params.tags) found.tags = params.tags;
    found.updated_at = now();
    return { ...found, rects: [...found.rects], tags: [...found.tags] };
  }
  throw new Error(`Not found: annotation ${id}`);
};

export const fakeSetAnnotationColor = async (ids: string[], color: string): Promise<number> => {
  let changed = 0;
  for (const list of stores.values()) {
    for (const a of list) {
      if (ids.includes(a.id) && a.deleted_at === null) {
        a.color = color.toLowerCase();
        changed += 1;
      }
    }
  }
  return changed;
};

export const fakeTrashAnnotation = async (id: string): Promise<Annotation> => {
  const found = findOrThrow(id);
  if (found.deleted_at === null) found.deleted_at = now();
  return { ...found, tags: [...found.tags] };
};

export const fakeRestoreAnnotation = async (id: string): Promise<Annotation> => {
  const found = findOrThrow(id);
  found.deleted_at = null;
  return { ...found, tags: [...found.tags] };
};

export const fakeDeleteAnnotation = async (id: string): Promise<void> => {
  for (const [key, list] of stores) {
    const index = list.findIndex((a) => a.id === id);
    if (index >= 0) {
      list.splice(index, 1);
      if (list.length === 0) stores.delete(key);
      return;
    }
  }
  throw new Error(`Not found: annotation ${id}`);
};

/**
 * Substring search over the passage and the note.
 *
 * Not FTS5, and not pretending to be: this is a session-local stand-in for the
 * desktop build's real index. It matches the Rust behaviour that matters for a
 * test — trashed annotations never come back — and nothing more.
 */
export const fakeSearchAnnotations = async (
  documentId: string,
  query: string,
  limit = 200,
): Promise<Annotation[]> => {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) throw new Error('Invalid argument: search query is empty');

  const hits = requireStore(documentId).filter(
    (a) =>
      a.deleted_at === null &&
      (a.selected_text.toLowerCase().includes(needle) || a.content.toLowerCase().includes(needle)),
  );
  return hits.slice(0, limit).map((a) => ({ ...a, tags: [...a.tags] }));
};

export const fakeExportAnnotationsMarkdown = async (
  documentId: string,
  title: string,
): Promise<string> => {
  const heading = title.trim() ? `Highlights — ${title.trim()}` : 'Highlights';
  const list = sortAnnotations(
    requireStore(documentId).filter((a) => a.deleted_at === null),
    'page',
  );
  if (list.length === 0) return `# ${heading}\n\n_No annotations yet._\n`;

  let out = `# ${heading}\n\n`;
  let page: number | null = null;
  for (const a of list) {
    if (page !== a.page_number) {
      page = a.page_number;
      out += `\n## Page ${page}\n\n`;
    }
    const passage = a.selected_text.trim();
    if (passage) {
      for (const line of passage.split('\n')) out += `> ${line.trim()}\n`;
      out += '>\n';
    }
    if (a.content.trim()) {
      for (const line of a.content.trim().split('\n')) out += `${line.trimEnd()}\n`;
      out += '\n';
    }
    out += a.tags.length > 0 ? `\`${a.tags.join('` · `')}\`\n\n` : '\n';
  }
  return out;
};

function findOrThrow(id: string): Annotation {
  for (const list of stores.values()) {
    const found = list.find((a) => a.id === id);
    if (found) return found;
  }
  throw new Error(`Not found: annotation ${id}`);
}

/** Clears every store. Used by tests between cases. */
export function resetFakeAnnotations(): void {
  stores.clear();
  sequence = 0;
}

/**
 * Installs a fixed set of annotations, for tests and the Playwright fixtures.
 *
 * The E2E suite needs a page with highlights on it, and the fixture PDF has
 * none: driving a real drag through PDF.js's text layer is slow and flaky, and
 * would test PDF.js rather than this app.
 */
export function seedFakeAnnotations(
  documentId: string,
  annotations: Partial<Annotation>[],
): Annotation[] {
  const created = annotations.map((seed, index) => {
    const annotation: Annotation = {
      id: seed.id ?? `${documentId}-seed-${index}`,
      document_id: documentId,
      page_number: seed.page_number ?? 1,
      annotation_type: seed.annotation_type ?? 'highlight',
      content: seed.content ?? '',
      color: (seed.color ?? '#facc15').toLowerCase(),
      selected_text: seed.selected_text ?? 'seeded passage',
      rects: seed.rects ?? [{ x: 0.1, y: 0.1, w: 0.4, h: 0.02 }],
      tags: seed.tags ?? [],
      rotation: seed.rotation ?? 0,
      created_at: seed.created_at ?? now(),
      updated_at: seed.updated_at ?? now(),
      deleted_at: seed.deleted_at ?? null,
      layer: seed.layer ?? '',
      geometry: seed.geometry ?? { kind: 'none' },
    };
    return annotation;
  });
  stores.set(documentId, [...created]);
  return created;
}
