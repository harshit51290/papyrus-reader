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
  const setContextPanelOpen = usePrefs((s) => s.setContextPanelOpen);
  const selection = useReader((s) => s.selection);
  const document = useReader((s) => s.document);
  const clearSelection = useReader((s) => s.clearSelection);
  const page = useReader((s) => s.page);
  const lookup = useDictionary((state) => state.lookup);
  const [tab, setTab] = useState<PanelTab['kind']>('words');

  useEffect(() => {
    if (selection) void lookup(selection.term);
  }, [selection, lookup]);

  useEffect(() => {
    if (selection) setTab('words');
  }, [selection]);

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const idx = TABS.findIndex((t) => t.id === tab);
    if (idx < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const targetTab = TABS[next].id;
    setTab(targetTab);
    window.document.getElementById(`context-tab-${targetTab}`)?.focus();
  }

  return (
    <aside
      className="panel-surface flex w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-surface"
      aria-label="Context panel"
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface px-4">
        <h2 className="text-sm font-semibold tracking-tight">Tools & Context</h2>
        <button
          type="button"
          onClick={() => setContextPanelOpen(false)}
          aria-label="Close context panel"
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Context panel sections"
        onKeyDown={onTabKeyDown}
        className="grid grid-cols-7 border-b border-border bg-muted/25"
      >
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`context-tab-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            aria-selected={tab === entry.id}
            aria-controls={`context-panel-${entry.id}`}
            onClick={() => setTab(entry.id)}
            className={[
              'min-w-0 truncate border-b-2 px-1 py-2 text-center text-[11px] font-medium whitespace-nowrap transition-colors',
              tab === entry.id
                ? 'border-accent bg-accent/5 text-foreground'
                : 'border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground',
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
