/**
 * Where the open document is published, so a diagnostics tool can reach it.
 *
 * ## Why this exists
 *
 * The render benchmark needs the PDF.js document. The document lives inside
 * the viewer, which lives inside the reader surface, and the diagnostics panel
 * lives somewhere else entirely — it is a panel about the *app*, not about
 * the document. Passing the document down to it would mean threading it
 * through every component in between, for the sake of one tool.
 *
 * So the viewer publishes the open document here, and the benchmark asks for
 * it. The registry holds **one** document, because the app has one document
 * open at a time, and it clears the entry when the viewer unmounts so a
 * benchmark cannot run against a document that has been closed.
 *
 * ## Why it is not a React store
 *
 * The document is not *state* the UI renders: nothing re-renders when it
 * changes, and the benchmark reads it once, imperatively, when the reader
 * presses the button. A Zustand store would add a subscription that no
 * component needs. A module-level holder with a getter is the smaller thing
 * that does the same job.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';

/** The document the viewer published, or null when none is open. */
let current: PDFDocumentProxy | null = null;

/** The listeners waiting to be told the document changed. */
const listeners = new Set<(document: PDFDocumentProxy | null) => void>();

/**
 * Publishes the open document, or clears it with null.
 *
 * Called by the viewer when it opens a document and when it unmounts. A
 * listener is told only when the document actually changed, so a viewer that
 * re-publishes the same document on every render does not wake the
 * benchmark for nothing.
 */
export function setCurrentDocument(document: PDFDocumentProxy | null): void {
  if (current === document) return;
  current = document;
  for (const listener of listeners) {
    listener(document);
  }
}

/** The document the viewer published, or null when none is open. */
export function getCurrentDocument(): PDFDocumentProxy | null {
  return current;
}

/**
 * Watches for the open document to change.
 *
 * The listener is called immediately with the current document, so a caller
 * does not have to read the value and then subscribe to it — which would
 * leave a gap in which the document could change.
 */
export function subscribeToDocument(
  listener: (document: PDFDocumentProxy | null) => void,
): () => void {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}
