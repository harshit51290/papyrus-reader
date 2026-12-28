import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  BookOpen,
  Check,
  Download,
  FileAudio,
  ListOrdered,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  DEFAULT_EXPORT_SETTINGS,
  EXPORT_FORMATS,
  EXPORT_QUALITIES,
  bitrateLabel,
  durationLabel,
  exportFileName,
  exportFormatLabel,
  exportQualityLabel,
  historyPreview,
  historyRowLabel,
  parseExportChapters,
  parseExportJobs,
  parseExportOutcome,
  parseHistoryEntries,
  parsePronunciationRule,
  pronunciationRuleSummary,
  type ExportChapter,
  type ExportFormat,
  type ExportJob,
  type ExportOutcome,
  type ExportQuality,
  type ExportSettings,
  type NarrationHistoryEntry,
  type PronunciationRule,
  type PronunciationRuleKind,
} from '@/lib/narrationTools';

/**
 * The export surface (features 308–311, 321–331, 360).
 *
 * Everything the reader needs to turn a document into an audiobook: the
 * format, the quality, the chapters, the cover, where the file goes, and what
 * has already been exported.
 *
 * ## An export is a plan
 *
 * The panel builds an {@link ExportPlan} — format, chapters, cover, quality —
 * and hands it to the backend. Nothing is written until the reader presses
 * the button, and the plan is complete before that, so the panel can show
 * exactly what is going to happen.
 *
 * ## The unavailable outcome is an outcome
 *
 * A machine with no `ffmpeg` cannot write an MP3 or an M4B. That is reported
 * as a *result*, with the missing tool named, rather than as a failure: the
 * reader can still export a WAV, and a panel that reported an error would
 * look like the app was broken.
 *
 * ## The pronunciation dictionary lives here too
 *
 * The rules are what the voice is given before it speaks, and they are read
 * and written here rather than in the reading view — the reading view is for
 * reading, and this is where the reader sets the voice up.
 */

export interface ExportPanelProps {
  /** Whether the panel is on screen. */
  readonly open: boolean;
  /** The document being exported. */
  readonly documentId: string;
  /** Its title, used to name the file. */
  readonly documentTitle: string;
  /** Closes the panel. */
  readonly onClose: () => void;
}

/** How many history rows the panel shows. */
const HISTORY_LIMIT = 20;

export function ExportPanel({ open, documentId, documentTitle, onClose }: ExportPanelProps) {
  const [settings, setSettings] = useState<ExportSettings>(DEFAULT_EXPORT_SETTINGS);
  const [chapters, setChapters] = useState<ExportChapter[]>([]);
  const [chosenChapters, setChosenChapters] = useState<readonly number[]>([]);
  const [coverPath, setCoverPath] = useState('');
  const [outputPath, setOutputPath] = useState('');
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const [queue, setQueue] = useState<ExportJob[]>([]);
  const [history, setHistory] = useState<NarrationHistoryEntry[]>([]);
  const [rules, setRules] = useState<PronunciationRule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** The file name the reader's title suggests. */
  const suggestedName = useMemo(
    () => exportFileName(documentTitle, settings.format),
    [documentTitle, settings.format],
  );

  useEffect(() => {
    setOutputPath(suggestedName);
    setCoverPath('');
    setChosenChapters([]);
    setOutcome(null);
  }, [documentId, suggestedName]);

  /** Reads everything the panel shows. */
  const refresh = useCallback(async () => {
    try {
      const [chapterList, jobList, entryList, ruleList] = await Promise.all([
        invoke<unknown>('tts_chapters', { documentId }),
        invoke<unknown>('tts_export_queue'),
        invoke<unknown>('tts_history', { documentId, limit: HISTORY_LIMIT }),
        invoke<unknown>('tts_pronunciation_rules'),
      ]);
      setChapters(parseExportChapters(chapterList));
      setQueue(parseExportJobs(jobList));
      setHistory(parseHistoryEntries(entryList));
      setRules(
        Array.isArray(ruleList)
          ? ruleList
              .map((entry) => parsePronunciationRule(entry))
              .filter((entry): entry is PronunciationRule => entry !== null)
          : [],
      );
    } catch (failure) {
      setError(message(failure));
    }
  }, [documentId]);

  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open, refresh]);

  /**
   * The plan the backend is handed.
   *
   * An empty chapter list means the whole document, which is what the plan
   * says when the reader has not chosen any.
   */
  const plan = useMemo(
    () => ({
      format: settings.format,
      chapters: chosenChapters
        .map((index) => chapters[index])
        .filter((chapter): chapter is ExportChapter => chapter !== undefined)
        .map((chapter) => ({
          title: chapter.title,
          start_page: chapter.start_page,
          end_page: chapter.end_page,
        })),
      cover_path: coverPath.trim() === '' ? null : coverPath.trim(),
      quality: settings.quality,
    }),
    [settings.format, settings.quality, chosenChapters, chapters, coverPath],
  );

  /** Writes the file. */
  const run = useCallback(async () => {
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const raw = await invoke<unknown>('tts_export', {
        documentId,
        plan,
        output: outputPath.trim() === '' ? suggestedName : outputPath.trim(),
      });
      const parsed = parseExportOutcome(raw);
      setOutcome(
        parsed ?? {
          kind: 'unavailable',
          reason: 'the backend sent an export result this app cannot read',
        },
      );
      await refresh();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }, [documentId, plan, outputPath, suggestedName, refresh]);

  /** Adds a job to the queue without writing it yet. */
  const enqueue = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const raw = await invoke<unknown>('tts_enqueue_export', {
        job: {
          id: `${documentId}:${settings.format}`,
          document_id: documentId,
          document_title: documentTitle,
          format: settings.format,
          output_path: outputPath.trim() === '' ? suggestedName : outputPath.trim(),
          state: 'queued',
          error: null,
          created_at: new Date().toISOString(),
        },
      });
      setQueue(parseExportJobs(raw));
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }, [documentId, documentTitle, settings.format, outputPath, suggestedName]);

  if (!open) return null;

  return (
    <aside
      aria-label="Narration export"
      className="flex h-full w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
    >
      <header className="flex items-center gap-2 border-b border-border px-4 py-3">
        <h2 className="text-sm font-medium">Export</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the export panel"
          className="ml-auto rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </button>
      </header>

      <div className="scrollbar-slim flex-1 space-y-6 overflow-y-auto p-4">
        {/* The format and the quality. */}
        <section aria-label="Format and quality" className="space-y-3">
          <label
            className="block text-xs font-medium text-muted-foreground"
            htmlFor="export-format"
          >
            Format
          </label>
          <select
            id="export-format"
            value={settings.format}
            onChange={(event) =>
              setSettings((current) => ({
                ...current,
                format: event.target.value as ExportFormat,
              }))
            }
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          >
            {EXPORT_FORMATS.map((format) => (
              <option key={format} value={format}>
                {exportFormatLabel(format)}
              </option>
            ))}
          </select>

          <label
            className="block text-xs font-medium text-muted-foreground"
            htmlFor="export-quality"
          >
            Quality
          </label>
          <select
            id="export-quality"
            value={settings.quality}
            onChange={(event) =>
              setSettings((current) => ({
                ...current,
                quality: event.target.value as ExportQuality,
              }))
            }
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          >
            {EXPORT_QUALITIES.map((quality) => (
              <option key={quality} value={quality}>
                {exportQualityLabel(quality)}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">{bitrateLabel(settings.quality)}</p>
        </section>

        {/* The chapters. */}
        <section aria-label="Chapters" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <ListOrdered className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Chapters — {chosenChapters.length} of {chapters.length} chosen
          </h3>
          {chapters.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              This document has no outline, so the whole book is one chapter.
            </p>
          ) : (
            <ul className="space-y-1">
              {chapters.map((chapter, index) => {
                const chosen = chosenChapters.includes(index);
                return (
                  <li key={`${chapter.title}:${chapter.start_page}`}>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={chosen}
                        onChange={() =>
                          setChosenChapters((current) =>
                            chosen
                              ? current.filter((entry) => entry !== index)
                              : [...current, index].sort((a, b) => a - b),
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="min-w-0 flex-1">
                        {chapter.title}
                        <span className="block text-xs text-muted-foreground">
                          pages {chapter.start_page}–{chapter.end_page}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* The cover. */}
        <section aria-label="Cover" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <BookOpen className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Cover
          </h3>
          <label className="block text-xs text-muted-foreground" htmlFor="export-cover">
            Image path (optional)
          </label>
          <input
            id="export-cover"
            type="text"
            value={coverPath}
            onChange={(event) => setCoverPath(event.target.value)}
            placeholder="/path/to/cover.jpg"
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          />
        </section>

        {/* Where the file goes. */}
        <section aria-label="Output" className="space-y-2">
          <label
            className="block text-xs font-medium text-muted-foreground"
            htmlFor="export-output"
          >
            Save as
          </label>
          <input
            id="export-output"
            type="text"
            value={outputPath}
            onChange={(event) => setOutputPath(event.target.value)}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void run()}
              disabled={busy}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm text-accent-foreground transition-opacity disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Export
            </button>
            <button
              type="button"
              onClick={() => void enqueue()}
              disabled={busy}
              aria-label="Add to the export queue"
              title="Add to the export queue"
              className="rounded-md border border-border px-2 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </div>
        </section>

        {/* What came of it. */}
        {outcome !== null && (
          <section aria-label="The result" role="status">
            {outcome.kind === 'written' ? (
              <div className="rounded-md border border-border bg-elevated p-3 text-sm">
                <p className="flex items-center gap-2">
                  <Check className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} aria-hidden />
                  Written
                </p>
                <p className="mt-1 break-all text-xs text-muted-foreground">{outcome.path}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {outcome.bytes} bytes · {outcome.chapters} chapters
                </p>
              </div>
            ) : (
              <div className="rounded-md border border-border bg-elevated p-3 text-sm">
                <p className="font-medium">Not available on this machine</p>
                <p className="mt-1 text-xs text-muted-foreground">{outcome.reason}</p>
              </div>
            )}
          </section>
        )}

        {/* The queue. */}
        <section aria-label="Export queue" className="space-y-2">
          <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <FileAudio className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            Queue — {queue.length} {queue.length === 1 ? 'job' : 'jobs'}
          </h3>
          {queue.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is queued.</p>
          ) : (
            <ul className="space-y-1">
              {queue.map((job) => (
                <li key={job.id} className="rounded-md border border-border p-2 text-sm">
                  <p className="truncate">{job.document_title}</p>
                  <p className="text-xs text-muted-foreground">
                    {job.format.toUpperCase()} · {job.state}
                  </p>
                  <p className="break-all text-xs text-muted-foreground">{job.output_path}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* The history. */}
        <section aria-label="Reading history" className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Recently read — {history.length} {history.length === 1 ? 'stretch' : 'stretches'}
          </h3>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing has been read yet.</p>
          ) : (
            <ul className="space-y-1">
              {history.map((entry) => (
                <li key={entry.id} className="rounded-md border border-border p-2 text-sm">
                  <p className="text-xs text-muted-foreground">
                    {historyRowLabel({
                      id: entry.id,
                      documentId: entry.document_id,
                      page: entry.page,
                      startedAtMs: entry.started_at_ms,
                      durationMs: entry.duration_ms,
                      sentences: entry.sentences,
                      text: entry.text,
                    })}
                  </p>
                  <p className="truncate">{historyPreview(entry.text)}</p>
                  <p className="text-xs text-muted-foreground">
                    {durationLabel(entry.duration_ms)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* The pronunciation dictionary. */}
        <PronunciationDictionary rules={rules} onChanged={() => void refresh()} />

        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </aside>
  );
}

/**
 * The pronunciation dictionary (features 308–311).
 *
 * A rule is a pattern and a replacement, and a rule that matches nothing is a
 * no-op rather than an error — so the list says what each rule *is* rather
 * than claiming it works.
 */
function PronunciationDictionary({
  rules,
  onChanged,
}: {
  rules: readonly PronunciationRule[];
  onChanged: () => void;
}) {
  const [pattern, setPattern] = useState('');
  const [replacement, setReplacement] = useState('');
  const [kind, setKind] = useState<PronunciationRuleKind>('exact');
  const [error, setError] = useState<string | null>(null);

  const add = useCallback(async () => {
    setError(null);
    try {
      await invoke('tts_add_pronunciation_rule', {
        rule: {
          id: `${kind}:${pattern}`,
          pattern,
          replacement,
          kind,
          enabled: true,
        },
      });
      setPattern('');
      setReplacement('');
      onChanged();
    } catch (failure) {
      setError(message(failure));
    }
  }, [kind, pattern, replacement, onChanged]);

  const remove = useCallback(
    async (id: string) => {
      setError(null);
      try {
        await invoke('tts_remove_pronunciation_rule', { id });
        onChanged();
      } catch (failure) {
        setError(message(failure));
      }
    },
    [onChanged],
  );

  const exportRules = useCallback(async () => {
    setError(null);
    try {
      const json = await invoke<string>('tts_export_pronunciation_rules');
      await navigator.clipboard.writeText(json);
    } catch (failure) {
      setError(message(failure));
    }
  }, []);

  const importRules = useCallback(async () => {
    setError(null);
    try {
      const json = await navigator.clipboard.readText();
      await invoke('tts_import_pronunciation_rules', { json });
      onChanged();
    } catch (failure) {
      setError(message(failure));
    }
  }, [onChanged]);

  return (
    <section aria-label="Pronunciation dictionary" className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        Pronunciation — {rules.length} {rules.length === 1 ? 'rule' : 'rules'}
      </h3>

      <ul className="space-y-1">
        {rules.map((rule) => (
          <li
            key={rule.id}
            className="flex items-start gap-2 rounded-md border border-border p-2 text-sm"
          >
            <span className="min-w-0 flex-1">
              {pronunciationRuleSummary(rule)}
              <span className="block text-xs text-muted-foreground">{rule.kind}</span>
            </span>
            <button
              type="button"
              onClick={() => void remove(rule.id)}
              aria-label={`Remove the rule for ${rule.pattern || rule.kind}`}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            </button>
          </li>
        ))}
      </ul>

      <div className="space-y-2 rounded-md border border-border p-2">
        <select
          value={kind}
          onChange={(event) => setKind(event.target.value as PronunciationRuleKind)}
          aria-label="The kind of rule"
          className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm"
        >
          <option value="exact">A word</option>
          <option value="regex">A pattern</option>
          <option value="number">Numbers as words</option>
        </select>
        <input
          type="text"
          value={pattern}
          onChange={(event) => setPattern(event.target.value)}
          placeholder="papyrus"
          aria-label="What to look for"
          className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm"
        />
        <input
          type="text"
          value={replacement}
          onChange={(event) => setReplacement(event.target.value)}
          placeholder="pay-puh-rus"
          aria-label="What to say instead"
          className="w-full rounded-md border border-border bg-background px-2 py-1 text-sm"
        />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void add()}
            className="flex-1 rounded-md bg-accent px-2 py-1 text-sm text-accent-foreground"
          >
            Add
          </button>
          <button
            type="button"
            onClick={() => void exportRules()}
            aria-label="Copy the pronunciation rules"
            title="Copy the rules"
            className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void importRules()}
            aria-label="Import pronunciation rules"
            title="Paste and import rules"
            className="rounded-md border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      </div>

      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

/** The message of a failure. */
function message(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}
