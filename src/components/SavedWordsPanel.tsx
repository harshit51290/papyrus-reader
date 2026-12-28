import { Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSavedWords } from '@/store/dictionary';
import { useStudy } from '@/store/dictionary';
import {
  groupSavedWordsByDocument,
  masteryLabel,
  type SavedWord,
} from '@/lib/dictionary';

export interface SavedWordsPanelProps {
  documentId?: string;
  cards?: ReturnType<typeof useStudy.getState>['dueCards'];
  onClose?: () => void;
}

const FILTERS: { value: ReturnType<typeof useSavedWords.getState>['filter']; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'starred', label: 'Starred' },
  { value: 'document', label: 'This document' },
  { value: 'unreviewed', label: 'Unreviewed' },
];

function cardForWord(word: SavedWord, cards: ReturnType<typeof useStudy.getState>['dueCards']): ReturnType<typeof useStudy.getState>['dueCards'][number] | null {
  for (const card of cards) {
    if (card.saved_word_id === word.id) return card;
  }
  return null;
}

export function SavedWordsPanel({ documentId = '', cards: cardsProp, onClose }: SavedWordsPanelProps) {
  const words = useSavedWords((state) => state.words);
  const filter = useSavedWords((state) => state.filter);
  const isLoading = useSavedWords((state) => state.isLoading);
  const error = useSavedWords((state) => state.error);
  const load = useSavedWords((state) => state.load);
  const setFilter = useSavedWords((state) => state.setFilter);
  const toggleStar = useSavedWords((state) => state.toggleStar);
  const setNote = useSavedWords((state) => state.setNote);

  const studyCards = useStudy((state) => state.dueCards);
  const cards = cardsProp !== undefined ? cardsProp : studyCards;

  const [editingId, setEditingId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>('');

  useEffect(() => {
    void load(documentId);
  }, [load, documentId]);

  const groups = groupSavedWordsByDocument(words);

  const handleFilterChange = (next: ReturnType<typeof useSavedWords.getState>['filter']) => {
    setFilter(next);
    void load(documentId);
  };

  const startEdit = (word: SavedWord) => {
    setEditingId(word.id);
    setNoteDraft(word.note);
  };

  const commitNote = async (id: string) => {
    if (editingId !== id) return;
    try {
      await setNote(id, noteDraft);
    } catch {
      // store records error
    }
    setEditingId(null);
  };

  return (
    <aside aria-label="Saved words" className="flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium">Saved words</h2>
        {onClose !== undefined && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close saved words panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <span aria-hidden>×</span>
          </button>
        )}
      </div>

      <div className="border-b border-border px-3 py-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0 uppercase tracking-wide">Filter</span>
          <select
            value={filter}
            onChange={(e) => handleFilterChange(e.target.value as ReturnType<typeof useSavedWords.getState>['filter'])}
            aria-label="Filter saved words"
            className="min-w-0 flex-1 rounded border border-border bg-background px-1 py-0.5 text-[11px] text-foreground"
          >
            {FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="scrollbar-slim min-h-0 flex-1 overflow-y-auto">
        {isLoading && <p className="px-3 py-3 text-xs text-muted-foreground">Loading...</p>}

        {error !== null && (
          <p role="alert" className="px-3 py-3 text-xs text-destructive">
            {error}
          </p>
        )}

        {!isLoading && words.length === 0 && (
          <p className="px-3 py-3 text-xs text-muted-foreground">
            No saved words yet. Double-click a word in the document and choose Save word to build
            your vocabulary.
          </p>
        )}

        {groups.map((group) => (
          <section key={group.documentId === '' ? '__unfiled__' : group.documentId} className="border-b border-border-subtle">
            <h3 className="bg-muted/40 px-3 py-1 text-xs font-medium text-muted-foreground">
              {group.documentId === '' ? 'Outside any document' : group.documentId}
            </h3>
            <ul>
              {group.words.map((word) => {
                const card = cardForWord(word, cards);
                const mastery = card !== null ? masteryLabel(card) : null;
                return (
                  <li key={word.id} className="px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-foreground">{word.headword}</p>
                        {word.lemma !== word.headword && (
                          <p className="text-[10px] text-muted-foreground">{word.lemma}</p>
                        )}
                        {word.context !== '' && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{word.context}</p>
                        )}
                        {mastery !== null && (
                          <span className="mt-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {mastery}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void toggleStar(word.id)}
                        aria-label={word.starred ? 'Unstar word' : 'Star word'}
                        aria-pressed={word.starred}
                        className="rounded p-1 text-muted-foreground hover:text-foreground"
                      >
                        <Star
                          className="h-4 w-4"
                          aria-hidden
                          fill={word.starred ? 'currentColor' : 'none'}
                        />
                      </button>
                    </div>

                    <div className="mt-1.5">
                      {editingId === word.id ? (
                        <textarea
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          onBlur={() => void commitNote(word.id)}
                          aria-label={'Note for ' + word.headword}
                          rows={2}
                          className="w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEdit(word)}
                          className="text-left text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          {word.note !== '' ? word.note : 'Add a note...'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}