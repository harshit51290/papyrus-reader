import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { usePrefs } from '@/store/prefs';
import { useReader } from '@/store/reader';
import { useDictionary } from '@/store/dictionary';
import { DictionaryCard } from '@/components/DictionaryCard';
import { DictionaryBrowse } from '@/components/DictionaryBrowse';
import { KnownWordsControls } from '@/components/KnownWordsText';
import { SavedWordsPanel } from '@/components/SavedWordsPanel';
import { NotesPanel } from '@/components/NotesPanel';
import { InsightPanel } from '@/components/InsightPanel';
import { StudyDashboard } from '@/components/StudyDashboard';
import { StudyToolsPanel } from '@/components/StudyToolsPanel';
import { AppearancePanel } from '@/components/AppearancePanel';
import { AccessibilityPanel } from '@/components/AccessibilityPanel';
import { LibraryPanel } from '@/components/LibraryPanel';
import { PageTintPicker } from '@/components/PageTintPicker';

/**
 * The tabs the context panel carries.
 *
 * A discriminated union rather than a string, so a tab that gains a
 * requirement (a document id, a page number) cannot be rendered without it —
 * the compiler says so instead of the panel rendering an empty tab.
 */
type PanelTab =
  | { kind: 'words' }
  | { kind: 'notes' }
  | { kind: 'insights' }
  | { kind: 'study' }
  | { kind: 'tools' }
  | { kind: 'library' }
  | { kind: 'look' };

const TABS: { id: PanelTab['kind']; label: string }[] = [
  { id: 'words', label: 'Words' },
  { id: 'notes', label: 'Notes' },
  { id: 'insights', label: 'Insights' },
  { id: 'study', label: 'Study' },
  { id: 'tools', label: 'Practice' },
  { id: 'library', label: 'Library' },
  { id: 'look', label: 'Look' },
];

export function ContextPanel() {
  const { setContextPanelOpen } = usePrefs();
  const { selection, document, clearSelection, page } = useReader();
  const lookup = useDictionary((state) => state.lookup);
  const [tab, setTab] = useState<PanelTab['kind']>('words');

  // Looking up on selection, rather than waiting for a separate "define" click,
  // is what makes double-clicking a word feel instant. The token inside the
  // store drops a superseded response, so dragging a selection across several
  // words settles on the last one rather than whichever request resolved last.
  useEffect(() => {
    if (selection) void lookup(selection.term);
  }, [selection, lookup]);

  // A selection belongs to the words tab. Switching away and back keeps the
  // selection, but arriving on the words tab with a fresh selection should
  // show it — so the tab follows the selection only when there is one.
  useEffect(() => {
    if (selection) setTab('words');
  }, [selection]);

  return (
    <aside
      // Rounded and bordered to match the thumbnail rail, so the reading surface
      // reads as a third panel rather than butting into the sidebar edge.
      className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
      aria-label="Context panel"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium">Context</h2>
        <button
          type="button"
          onClick={() => setContextPanelOpen(false)}
          aria-label="Close context panel"
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {/*
        The tab strip.

        `role="tablist"` with real tabs, because a row of buttons that only
        *looks* like tabs is announced as a row of buttons and the reader
        cannot tell which one is showing.
      */}
      <div
        role="tablist"
        aria-label="Context panel sections"
        className="flex border-b border-border"
      >
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`context-tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls={`context-panel-${entry.id}`}
            onClick={() => setTab(entry.id)}
            className={[
              'flex-1 border-b-2 px-2 py-1.5 text-xs transition-colors',
              tab === entry.id
                ? 'border-accent text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            ].join(' ')}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`context-panel-${tab}`}
        aria-labelledby={`context-tab-${tab}`}
        className="scrollbar-slim flex-1 overflow-y-auto p-4"
      >
        {tab === 'words' && (
          <>
            {selection ? (
              <DictionaryCard
                context={selection.text}
                documentId={document?.id ?? ''}
                pageNumber={selection.page}
                onDismiss={clearSelection}
              />
            ) : (
              <p className="mb-4 text-xs text-muted-foreground">
                Select text in the document to look it up here.
              </p>
            )}
            <DictionaryBrowse />
            <div className="my-4 border-t border-border pt-4">
              <KnownWordsControls />
            </div>
            <SavedWordsPanel documentId={document?.id ?? ''} />
          </>
        )}

        {tab === 'notes' && <NotesPanel documentId={document?.id ?? ''} pageNumber={page} />}

        {tab === 'insights' && document && (
          <InsightPanel
            documentId={document.id}
            onNavigate={(page) => useReader.getState().setPage(page)}
          />
        )}
        {tab === 'insights' && !document && (
          <p className="text-xs text-muted-foreground">Open a document to analyse it.</p>
        )}

        {tab === 'study' && <StudyDashboard />}

        {tab === 'tools' && <StudyToolsPanel documentId={document?.id ?? ''} />}

        {tab === 'library' && <LibraryPanel />}

        {tab === 'look' && (
          <>
            <AppearancePanel />
            <div className="mt-8 border-t border-border pt-6">
              <AccessibilityPanel />
            </div>
            <div className="mt-6">
              <PageTintPicker />
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
