import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, Info, Lock, X } from 'lucide-react';
import {
  documentPermissions,
  documentProperties,
  documentUpdateMetadata,
  type DocumentProperties,
  type ForbiddenOperation,
  type Permissions,
} from '@/lib/readerToolsApi';
import { formatFileSize, formatPageDimensions } from '@/lib/readerTools';

/**
 * The document's properties (features 109–114), with the metadata editable
 * (110).
 *
 * The panel shows every field, including the ones that are empty. A reader
 * looking for the author of an anonymous document needs to see that the field
 * exists and is empty; a panel that hid the empty ones would look exactly
 * like a panel that had nothing to report.
 *
 * Four of the fields cannot be edited, and say so:
 *
 * - The **PDF version**, the **file size** and the **page size** are facts
 *   about the file, and there is nothing the reader could change about them.
 * - The **permissions** are the file owner's decisions, not the reader's.
 *
 * Editing the metadata renames the document *in the library*. The PDF on disk
 * is not rewritten — that would mean rewriting the file, which is a
 * different feature — and the panel says so rather than letting the reader
 * believe the file changed.
 */

export interface PropertiesPanelProps {
  /** The document whose properties are shown. */
  documentId: string;
  /** Called when the reader closes the panel. */
  onClose?: () => void;
}

/** The metadata the reader may edit. */
const EDITABLE_FIELDS = ['title', 'author', 'subject', 'keywords', 'creator', 'producer'] as const;

type EditableField = (typeof EDITABLE_FIELDS)[number];

/** How each forbidden operation reads to a person. */
const OPERATION_LABEL: Record<ForbiddenOperation, string> = {
  print: 'Printing',
  modify: 'Changing the contents',
  copy: 'Copying text and images',
  annotate: 'Adding annotations',
  fill_forms: 'Filling in forms',
  extract_for_accessibility: 'Extracting for a screen reader',
  assemble: 'Inserting, rotating or deleting pages',
  print_high_resolution: 'Printing at high resolution',
};

/** How each editable field is named to the reader. */
const FIELD_LABEL: Record<EditableField, string> = {
  title: 'Title',
  author: 'Author',
  subject: 'Subject',
  keywords: 'Keywords',
  creator: 'Creator',
  producer: 'Producer',
};

/** The values of the editable fields, as the panel holds them. */
type Draft = Record<EditableField, string>;

function draftFrom(properties: DocumentProperties): Draft {
  return {
    title: properties.title,
    author: properties.author,
    subject: properties.subject,
    keywords: properties.keywords,
    creator: properties.creator,
    producer: properties.producer,
  };
}

export function PropertiesPanel({ documentId, onClose }: PropertiesPanelProps) {
  const [properties, setProperties] = useState<DocumentProperties | null>(null);
  const [permissions, setPermissions] = useState<Permissions | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /**
   * Loads the properties and the permissions.
   *
   * Both are read from the file, so they are read together: a panel that
   * showed the properties while the permissions were still loading would be
   * a panel that said "this file restricts nothing" before it had looked.
   */
  const load = useCallback(async () => {
    setError(null);
    try {
      const [loaded, loadedPermissions] = await Promise.all([
        documentProperties({ documentId }),
        documentPermissions({ documentId }),
      ]);
      setProperties(loaded);
      setPermissions(loadedPermissions);
      setDraft(draftFrom(loaded));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [documentId]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * The fields the reader actually changed.
   *
   * A partial edit, because the backend writes only the fields it is given:
   * sending all six would write back values the reader never touched, and a
   * file that had no subject would gain an empty one in the library.
   */
  const changes = useMemo(() => {
    if (!draft || !properties) return null;
    const original = draftFrom(properties);
    const changed: Partial<Record<EditableField, string>> = {};
    for (const field of EDITABLE_FIELDS) {
      if (draft[field] !== original[field]) changed[field] = draft[field];
    }
    return changed;
  }, [draft, properties]);

  const save = useCallback(async () => {
    if (!changes || Object.keys(changes).length === 0) return;
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await documentUpdateMetadata({ documentId, metadata: changes });
      // The library row now carries the new values, so the panel's baseline
      // moves with it and a second save does not re-send the same edit.
      setProperties((current) => (current ? { ...current, ...changes } : current));
      setStatus('Renamed in your library. The PDF file itself is unchanged.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  }, [changes, documentId]);

  const setField = useCallback((field: EditableField, value: string) => {
    setDraft((current) => (current ? { ...current, [field]: value } : current));
    setStatus(null);
  }, []);

  const titleIsBlank = draft !== null && draft.title.trim().length === 0;
  const nothingChanged = changes !== null && Object.keys(changes).length === 0;

  return (
    <aside
      aria-label="Document properties"
      className="flex w-80 shrink-0 flex-col border-l border-border bg-surface"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Info className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <h2 className="text-sm font-medium">Properties</h2>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close document properties"
            className="ml-auto rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <div className="scrollbar-slim flex-1 overflow-y-auto px-3 py-2">
        {error && (
          <p
            role="alert"
            className="mb-3 rounded-md border border-border px-2 py-1.5 text-xs text-destructive"
          >
            {error}
          </p>
        )}

        {!properties && !error && (
          <p className="text-xs text-muted-foreground">Reading the file…</p>
        )}

        {properties && draft && (
          <>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-xs font-medium text-muted-foreground">
                Metadata — editable
              </legend>

              {EDITABLE_FIELDS.map((field) => (
                <label key={field} className="block">
                  <span className="text-xs text-muted-foreground">{FIELD_LABEL[field]}</span>
                  <input
                    type="text"
                    value={draft[field]}
                    onChange={(event) => setField(field, event.target.value)}
                    className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
                  />
                </label>
              ))}
            </fieldset>

            <p className="mt-2 text-xs text-muted-foreground">
              Editing renames this document in your library. The PDF file on disk is not changed.
            </p>

            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || nothingChanged || titleIsBlank}
              className="mt-2 rounded-md bg-accent px-3 py-1 text-sm text-accent-foreground disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>

            {titleIsBlank && (
              <p className="mt-1 text-xs text-muted-foreground">A document needs a title.</p>
            )}
            {status && (
              <p role="status" className="mt-2 text-xs text-muted-foreground">
                {status}
              </p>
            )}

            <h3 className="mt-4 border-t border-border pt-3 text-xs font-medium text-muted-foreground">
              File — read only
            </h3>
            <dl className="mt-2 space-y-2">
              <div>
                <dt className="text-xs text-muted-foreground">PDF version</dt>
                <dd className="text-sm tabular-nums">{properties.version || 'Not declared'}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">File size</dt>
                <dd className="text-sm tabular-nums">{formatFileSize(properties.file_size)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Pages</dt>
                <dd className="text-sm tabular-nums">{properties.pages} pages</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Page size</dt>
                <dd className="text-sm tabular-nums">
                  {properties.page_dimensions
                    ? formatPageDimensions(properties.page_dimensions)
                    : 'No pages'}
                </dd>
              </div>
            </dl>

            <div className="mt-4 border-t border-border pt-3">
              <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Lock className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                Permissions
              </h3>

              {!permissions && <p className="text-xs text-muted-foreground">Reading…</p>}

              {permissions && !permissions.encrypted && (
                <p className="mt-1 text-xs text-muted-foreground">
                  This file sets no restrictions. Everything the reader can do, they can do.
                </p>
              )}

              {permissions && permissions.encrypted && (
                <>
                  <p className="mt-1 text-xs text-muted-foreground">
                    This file is encrypted
                    {permissions.owner_password ? ' and has an owner password' : ''}. The owner
                    decides what a reader may do with it.
                  </p>
                  {permissions.forbidden.length === 0 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      No operation is forbidden by the file.
                    </p>
                  ) : (
                    <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                      {permissions.forbidden.map((operation) => (
                        <li key={operation} className="flex items-center gap-1.5">
                          <FileText className="h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden />
                          {OPERATION_LABEL[operation]} is forbidden
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
