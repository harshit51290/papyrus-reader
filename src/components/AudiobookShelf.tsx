import type { ExportJob, ExportJobState } from '@/lib/libraryApi';

/**
 * The audiobook shelf.
 *
 * Feature 332. One row per export job the TTS side recorded, in the order
 * the writer kept them, showing what the record says: the document it was
 * exported for, when, the file it wrote, and how far it got. The rows stay
 * plain on purpose. The record carries no file size, so no size is shown
 * rather than one the shelf invented; the app has no reveal-in-file-manager
 * command, so the file is a listed path and nothing else.
 */
export function AudiobookShelf({ jobs, isLoading }: { jobs: ExportJob[]; isLoading: boolean }) {
  if (isLoading) {
    return (
      <section aria-label="Audiobooks">
        <p className="px-4 py-8 text-center text-xs text-muted-foreground">
          Loading the audiobooks…
        </p>
      </section>
    );
  }
  if (jobs.length === 0) {
    return (
      <section aria-label="Audiobooks">
        <p className="px-4 py-8 text-center text-xs text-muted-foreground">
          No exported audiobooks yet.
        </p>
      </section>
    );
  }
  return (
    <section aria-label="Audiobooks" className="scrollbar-slim min-h-0 flex-1 overflow-auto p-3">
      <ul className="space-y-1">
        {jobs.map((job) => (
          <li
            key={job.id}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-xs"
          >
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate font-medium" title={job.document_title}>
                {job.document_title}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatDate(job.created_at)}
              </span>
            </div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="min-w-0 flex-1 truncate" title={fileName(job.output_path)}>
                {fileName(job.output_path)}
              </span>
              <span className="shrink-0 text-muted-foreground">{job.format.toUpperCase()}</span>
              <span className="shrink-0">{STATE_LABELS[job.state]}</span>
            </div>
            <p className="break-all text-muted-foreground">{job.output_path}</p>
            {job.state === 'failed' && job.error !== null && (
              <p className="mt-1 break-all text-destructive">{job.error}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A state a reader can read, for each of the four the record carries. */
const STATE_LABELS: Record<ExportJobState, string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
};

/** The file a path ends in, whatever separator the writing machine used. */
function fileName(path: string): string {
  if (path === '') return 'No file';
  return path.split(/[\\/]+/).pop() ?? path;
}

/** A date, as a day and a month. Unknown dates say so. Same words as the library's own copy. */
function formatDate(value: string): string {
  if (!value) return 'No date';
  const parsed = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(parsed.getTime())) return 'No date';
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
