import { useState } from 'react';
import { FileText, X } from 'lucide-react';
import {
  acceptDroppedFile,
  describeRecency,
  recentFileLabel,
  type RecentFile,
} from '@/lib/readerWindow';

/**
 * The recently-opened list, and the drop target (features 2, 3).
 *
 * ## The drop target refuses, and says why
 *
 * A PDF and nothing else. When something else is dropped the target says what
 * was wrong with it — "that is not a PDF" — rather than doing nothing, because
 * a drop that is silently ignored reads as a broken window rather than as a
 * refusal. The message is a `role="status"` region, so it is announced as
 * well as shown.
 *
 * ## The list is a list, not a menu of buttons
 *
 * Each row is a button that opens the document and a second button that
 * forgets it, and the two are separate actions: "open this" and "stop
 * offering this" are not the same thing, and a reader who wants to remove a
 * file that has been deleted should not have to open it first.
 */
export interface RecentFilesProps {
  /** The recently-opened documents, newest first. */
  readonly files: readonly RecentFile[];
  /** Called when a document is chosen. */
  readonly onOpen: (file: RecentFile) => void;
  /** Called when a document should stop being offered. */
  readonly onForget?: (file: RecentFile) => void;
  /** Called when the whole list should be emptied. */
  readonly onClear?: () => void;
  /** Called with the file that was dropped on the window. */
  readonly onFileDropped?: (file: File) => void;
  /** Called when the reader hides the recent files panel without clearing history. */
  readonly onDismiss?: () => void;
}

export function RecentFiles({
  files,
  onOpen,
  onForget,
  onClear,
  onFileDropped,
  onDismiss,
}: RecentFilesProps) {
  const [dragging, setDragging] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const now = new Date();

  function handleDrop(event: React.DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);

    const dropped = Array.from(event.dataTransfer?.files ?? []);
    const outcome = acceptDroppedFile(
      dropped.map((file) => ({ name: file.name, type: file.type })),
    );

    if (outcome.kind === 'refused') {
      setRefusal(outcome.reason);
      return;
    }

    setRefusal(null);
    const file = dropped[0];
    if (file) onFileDropped?.(file);
  }

  return (
    <section
      aria-label="Recent files"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={[
        'rounded-lg border border-dashed bg-surface/95 p-3 shadow-md backdrop-blur-sm transition-colors',
        dragging ? 'border-accent bg-accent/5' : 'border-border',
      ].join(' ')}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-foreground">Recent files</h2>
        <div className="flex items-center gap-1">
          {files.length > 0 && onClear && (
            <button
              type="button"
              onClick={onClear}
              className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Clear
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Close recent files"
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      </div>

      {files.length === 0 ? (
        <p className="pt-1.5 text-xs text-muted-foreground">
          Nothing yet. Drop a PDF here to open it.
        </p>
      ) : (
        <ul className="pt-1.5">
          {files.map((file) => {
            const label = recentFileLabel(file);
            return (
              <li key={file.path} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onOpen(file)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left text-xs text-foreground hover:bg-muted"
                >
                  <FileText
                    className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                    strokeWidth={1.5}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    {describeRecency(file.opened_at, now)}
                  </span>
                </button>
                {onForget && (
                  <button
                    type="button"
                    onClick={() => onForget(file)}
                    aria-label={`Forget ${label}`}
                    className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/*
        The refusal is announced, not just drawn: a drop that is refused with
        no explanation reads as a window that ignored the reader.
      */}
      <p role="status" className="pt-1.5 text-xs text-muted-foreground">
        {refusal ?? 'Drop a PDF here to open it.'}
      </p>
    </section>
  );
}
