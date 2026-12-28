/**
 * The viewer's loading and failure surfaces, in a module that imports
 * nothing heavy.
 *
 * The parent renders these while the lazily loaded viewer chunk loads — or
 * failed to load — so this file must not import the PDF engine. Importing
 * the fallbacks from `PdfViewer` itself would pull that chunk into the
 * initial bundle and defeat the lazy load they exist to cover.
 */

/** Shows while the viewer loads; also the parent's Suspense fallback. */
export function PdfViewerLoadingFallback() {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <p className="text-sm text-muted-foreground">Opening document…</p>
    </div>
  );
}

export interface PdfViewerLoadErrorProps {
  /** Override the heading, e.g. when the reader itself failed to load. */
  title?: string;
  /** Plain-words explanation; never a raw loading message. */
  message?: string;
  /**
   * Retry action. For a failed document this reopens it. For a viewer that
   * failed to load at all, note that React caches a failed lazy load, so the
   * parent must create a fresh lazy component (or reload) for a retry to
   * fetch anything; without a handler this button reloads the reader.
   */
  onRetry?: () => void;
}

/**
 * The calm failure surface shared by a document that would not open and a
 * viewer that failed to load. The parent renders it from its own error
 * boundary around the lazy viewer. Its copy is always plain words supplied
 * by the caller — never a raw error.
 */
export function PdfViewerLoadError({
  title = 'Could not open this document',
  message = 'This document could not be opened. It may be damaged, or it may not be a document we can read.',
  onRetry,
}: PdfViewerLoadErrorProps) {
  return (
    <div className="flex h-full items-center justify-center p-8">
      <div
        role="alert"
        className="max-w-md rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-center"
      >
        <p className="text-sm font-medium text-destructive">{title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{message}</p>
        <button
          type="button"
          onClick={onRetry ?? (() => window.location.reload())}
          className="mt-3 min-h-[44px] rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-foreground"
        >
          Try again
        </button>
      </div>
    </div>
  );
}
