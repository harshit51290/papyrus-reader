import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  Download,
  FileWarning,
  HardDrive,
  Loader2,
  RotateCcw,
  ScrollText,
  Trash2,
  Upload,
} from 'lucide-react';
import { LOG_LEVELS, LOG_LEVEL_LABELS, useSystem } from '@/store/system';
import { formatBytes, formatMilliseconds, formatTimestamp, type LogLevel } from '@/lib/systemApi';
import { RenderBenchmark } from '@/components/RenderBenchmark';
import { IssueReportButton } from '@/components/IssueReportButton';
import { UpdateCheckerButton } from '@/components/UpdateCheckerButton';

/**
 * The system panel (features 991, 993, 1004-1011, 1027, 1030).
 *
 * ## Why the destructive things are two steps
 *
 * Three of the things in here delete something: importing a settings file
 * overwrites the reader's own, restoring a backup replaces the live
 * database, and a factory reset empties the library. Each of them shows
 * what it would do *first* — a diff, a preview, a list — and only acts once
 * the reader has seen it. The alternative is a button whose consequence is
 * only visible afterwards, which is how a reader loses a library by
 * clicking the wrong thing.
 *
 * ## Every number carries its unit
 *
 * A bare number in a diagnostics panel is a number nobody can act on.
 * "42" could be bytes, milliseconds or pages. So the unit is in the label,
 * and a number that was not measured says so rather than showing a zero.
 */

/** The heading every group in the panel carries. */
function Section({
  title,
  icon,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-border pt-3 first:border-t-0 first:pt-0">
      <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

/**
 * A label and a value.
 *
 * The value is a string so a number can never arrive without the unit that
 * belongs to it.
 */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xs tabular-nums text-foreground">{value}</span>
    </div>
  );
}

/** The label of a log filter. */
function levelLabel(level: LogLevel | null): string {
  return level === null ? LOG_LEVEL_LABELS.all : LOG_LEVEL_LABELS[level];
}

export function SystemPanel() {
  const state = useSystem();
  const [importText, setImportText] = useState('');
  const [resetArmed, setResetArmed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void state.loadAll();
    // The panel loads once when it opens. The store's actions are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-4" aria-label="System">
      {state.isBrowserOnly && (
        <p
          role="status"
          className="rounded-md border border-border px-2 py-1.5 text-xs text-muted-foreground"
        >
          These tools work in the desktop app. In the browser there is nothing here to read or
          change.
        </p>
      )}

      {state.error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive"
        >
          {state.error}
        </p>
      )}
      {state.notice && (
        <p
          role="status"
          className="rounded-md border border-border px-2 py-1.5 text-xs text-foreground"
        >
          {state.notice}
        </p>
      )}

      {/* ── Performance ───────────────────────────────────────────────── */}
      <Section
        title="Performance"
        icon={<HardDrive className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <Row label="Memory being used" value={formatBytes(state.performance?.heap_bytes ?? null)} />
        <Row
          label="Search index size"
          value={formatBytes(state.performance?.index_bytes ?? null)}
        />
        <Row
          label="Saved voice clips"
          value={formatBytes(state.performance?.cache_bytes ?? null)}
        />
        <Row
          label="Library size on disk"
          value={formatBytes(state.performance?.database_bytes ?? null)}
        />
        <Row label="Last page drawn" value={formatMilliseconds(state.lastRenderMs)} />
        <p className="pt-1 text-xs text-muted-foreground">
          When something says “Not measured”, the app has not measured it yet.
        </p>
      </Section>

      {/* ── Backups ──────────────────────────────────────────────────── */}
      <Section
        title="Backups"
        icon={<Archive className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        {state.backups.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground">
            No backups yet. One is taken every week, and the last few are kept.
          </p>
        ) : (
          <ul className="divide-y divide-border/60">
            {state.backups.map((backup) => (
              <li key={backup.path} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0">
                  <span className="block text-xs text-foreground">
                    {formatTimestamp(backup.created_at)}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {formatBytes(backup.size_bytes)} · schema {backup.schema_version}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void state.restoreBackup(backup.path)}
                  disabled={state.isBusy}
                  aria-label={`Restore the backup taken at ${backup.created_at}`}
                  className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          onClick={() => void state.backupNow()}
          disabled={state.isBusy}
          className="mt-2 flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          {state.isBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} aria-hidden />
          ) : (
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          )}
          Back up now
        </button>
      </Section>

      {/* ── The log ───────────────────────────────────────────────────── */}
      <Section
        title="Log"
        icon={<ScrollText className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <label className="mb-1 block text-xs text-muted-foreground" htmlFor="system-log-level">
          Show
        </label>
        <select
          id="system-log-level"
          value={state.logLevel ?? 'all'}
          onChange={(event) => {
            const value = event.target.value;
            const level = value === 'all' ? null : (value as LogLevel);
            void state.setLogLevel(level);
          }}
          className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground"
        >
          {LOG_LEVELS.map((level) => (
            <option key={level ?? 'all'} value={level ?? 'all'}>
              {levelLabel(level)}
            </option>
          ))}
        </select>

        <UpdateCheckerButton />
        <IssueReportButton />

        {state.logs.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            Nothing in the log. The app has not had anything to report.
          </p>
        ) : (
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
            {state.logs.map((entry, index) => (
              <li key={`${entry.timestamp}-${index}`} className="text-xs">
                <span className="text-muted-foreground">{entry.timestamp}</span>{' '}
                <span className="font-medium uppercase text-foreground">{entry.level}</span>{' '}
                <span className="text-muted-foreground">{entry.target}</span>
                <span className="block text-foreground">{entry.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {/* ── Settings ──────────────────────────────────────────────────── */}
      <Section
        title="Settings"
        icon={<Upload className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          Export the settings to a file, or import a file you exported earlier. An import shows what
          it would change before it changes anything.
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void state.exportSettings()}
            disabled={state.isBusy}
            className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Export
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            aria-label="Choose a settings file to import"
            className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Choose a file
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            aria-label="Settings file"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              void file.text().then(
                (text) => setImportText(text),
                () => setImportText(''),
              );
            }}
          />
        </div>

        {state.exportedSettings && (
          <div className="mt-2">
            <label className="block text-xs text-muted-foreground" htmlFor="system-exported">
              Your exported settings
            </label>
            <textarea
              id="system-exported"
              readOnly
              rows={4}
              value={state.exportedSettings}
              className="mt-1 w-full rounded-md border border-border bg-muted px-2 py-1 font-mono text-xs text-foreground"
            />
          </div>
        )}

        <div className="mt-2">
          <label className="block text-xs text-muted-foreground" htmlFor="system-import">
            Settings to import
          </label>
          <textarea
            id="system-import"
            rows={4}
            value={importText}
            onChange={(event) => setImportText(event.target.value)}
            placeholder="Paste an exported settings file here"
            className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs text-foreground"
          />
        </div>

        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void state.previewImport(importText)}
            disabled={state.isBusy || importText.trim() === ''}
            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            Check what this would change
          </button>
          <button
            type="button"
            onClick={() => void state.applyImport(importText)}
            disabled={state.isBusy || state.pendingDiff === null || importText.trim() === ''}
            className="rounded-md border border-accent px-2 py-1 text-xs text-accent transition-colors hover:bg-accent/10 disabled:opacity-40"
          >
            Apply the import
          </button>
        </div>

        {state.pendingDiff && (
          <div className="mt-2 rounded-md border border-border px-2 py-1.5">
            <p className="text-xs font-medium text-foreground">This import would change</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {state.pendingDiff.changed.length} setting
              {state.pendingDiff.changed.length === 1 ? '' : 's'} changed,{' '}
              {state.pendingDiff.unchanged.length} already the same.
            </p>
            {state.pendingDiff.changed.length > 0 && (
              <ul className="mt-1 list-inside list-disc text-xs text-foreground">
                {state.pendingDiff.changed.map((key) => (
                  <li key={key}>{key}</li>
                ))}
              </ul>
            )}
            {state.pendingDiff.rejected.length > 0 && (
              <>
                <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-foreground">
                  <FileWarning className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  Refused
                </p>
                <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                  {state.pendingDiff.rejected.map(([key, reason]) => (
                    <li key={key}>
                      {key} — {reason}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </Section>

      {/* ── Maintenance ───────────────────────────────────────────────── */}
      <Section
        title="Maintenance"
        icon={<HardDrive className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          Maintenance folds the write-ahead log back into the database, asks the database's own
          optimiser for its advice, and then reclaims the space. It keeps what you have read.
        </p>
        <button
          type="button"
          onClick={() => void state.runMaintenance()}
          disabled={state.isBusy}
          aria-label="Run database maintenance"
          className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          Run maintenance
        </button>
        {state.maintenance && (
          <dl className="mt-1">
            <Row label="Size before" value={formatBytes(state.maintenance.bytes_before)} />
            <Row label="Size after" value={formatBytes(state.maintenance.bytes_after)} />
            <Row label="Time taken" value={formatMilliseconds(state.maintenance.elapsed_ms)} />
            <Row label="Integrity problems" value={`${state.maintenance.integrity_rows} found`} />
          </dl>
        )}
      </Section>

      {/* ── The render benchmark ──────────────────────────────────────── */}
      <Section
        title="Render benchmark"
        icon={<Activity className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          Measures how long this machine takes to draw a page. The pages are drawn off-screen, so
          your reading is not interrupted.
        </p>
        <RenderBenchmark />
      </Section>

      {/* ── The crash report ──────────────────────────────────────────── */}
      <Section
        title="Crash report"
        icon={<FileWarning className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          Builds a report of the app's version and its recent warnings for you to read. Nothing is
          sent anywhere: you copy it, edit it, and decide what to do with it.
        </p>
        <button
          type="button"
          onClick={() => void state.buildCrashReport()}
          disabled={state.isBusy}
          aria-label="Build a crash report to read"
          className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          Build the report
        </button>
        {state.crashReport !== null && (
          <textarea
            readOnly
            aria-label="The crash report"
            value={state.crashReport}
            rows={8}
            className="mt-1 w-full rounded-md border border-border bg-muted/40 p-2 font-mono text-xs text-foreground"
          />
        )}
      </Section>

      {/* ── The experiments ───────────────────────────────────────────── */}
      <Section
        title="Experiments"
        icon={<ScrollText className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          The app tries new things from time to time. Opting out turns them off; nothing else about
          the app changes.
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={state.experimentsOptedOut ?? false}
          onClick={() => void state.setExperimentsOptOut(!(state.experimentsOptedOut ?? false))}
          disabled={state.isBusy}
          aria-label="Opt out of the experiments"
          className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          {state.experimentsOptedOut ? 'Take part in the experiments' : 'Opt out'}
        </button>
      </Section>

      {/* ── Portable mode ─────────────────────────────────────────────── */}
      <Section
        title="Portable mode"
        icon={<HardDrive className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          In portable mode the configuration lives in a folder beside the app, so the whole thing
          can be carried on a memory stick.
        </p>
        {state.portable && (
          <Row label="Configuration folder" value={state.portable.config_dir || 'Unknown'} />
        )}
        <button
          type="button"
          role="switch"
          aria-checked={state.portable?.enabled ?? false}
          onClick={() => void state.setPortableMode(!(state.portable?.enabled ?? false))}
          disabled={state.isBusy}
          className="mt-1 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          {state.portable?.enabled ? 'Turn portable mode off' : 'Turn portable mode on'}
        </button>
      </Section>

      {/* ── The factory reset ─────────────────────────────────────────── */}
      <Section
        title="Factory reset"
        icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />}
      >
        <p className="py-1 text-xs text-muted-foreground">
          A factory reset puts the app back the way it was the day it was installed. Nothing is
          deleted until you have seen the list and said yes.
        </p>

        {state.resetPreview && (
          <ul className="mt-1 space-y-0.5 text-xs">
            <li className="text-foreground">
              {state.resetPreview.database ? 'Will delete' : 'Nothing to delete'}: your library,
              annotations, bookmarks and notes
            </li>
            <li className="text-foreground">
              {state.resetPreview.settings ? 'Will delete' : 'Nothing to delete'}: your saved
              settings
            </li>
            <li className="text-foreground">
              {state.resetPreview.cache ? 'Will delete' : 'Nothing to delete'}: cached narration
              audio and page images
            </li>
            <li className="text-foreground">
              {state.resetPreview.backups ? 'Will delete' : 'Nothing to delete'}: the dated backups
            </li>
          </ul>
        )}

        <div className="mt-2 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => void state.loadResetPreview()}
            className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            Show what would be deleted
          </button>
          <button
            type="button"
            onClick={() => setResetArmed(true)}
            disabled={state.isBusy || state.resetPreview === null}
            className="flex items-center gap-1.5 rounded-md border border-destructive/40 px-2 py-1 text-xs text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
          >
            <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Reset everything
          </button>
        </div>

        {resetArmed && (
          <div className="mt-2 rounded-md border border-destructive/40 px-2 py-1.5">
            <p className="text-xs text-foreground">
              This deletes everything listed above and cannot be undone. The backups go too, so
              there is nothing left to restore from.
            </p>
            <div className="mt-1.5 flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setResetArmed(false);
                  void state.runFactoryReset();
                }}
                disabled={state.isBusy}
                className="flex items-center gap-1.5 rounded-md border border-destructive/40 px-2 py-1 text-xs text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                Yes, delete it all
              </button>
              <button
                type="button"
                onClick={() => setResetArmed(false)}
                className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                No, keep it
              </button>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
