/**
 * Dictionary search, browse mode (feature 441).
 *
 * A type-ahead over the installed vocabulary: the reader types a stem or a
 * wildcard (`pre*`, `*tion`, `c?t`) and the matching headwords from the
 * installed packs render as a list. Clicking one runs a normal lookup.
 *
 * ## The browser build tells the truth
 *
 * The browser carries pack *metadata*, no entries, so there is nothing to
 * search. Browse in the browser therefore renders a one-line note instead of
 * an empty list that reads like "no matches" - the same honesty rule the
 * fake lookup follows (features 441, 361-class decisions).
 */
import { useEffect, useState } from 'react';
import { isTauri } from '@/lib/api';
import { dictionaryMatch } from '@/lib/dictionaryApi';
import { useDictionary } from '@/store/dictionary';
import { Search } from 'lucide-react';

export interface DictionaryBrowseProps {
  /** Max matches to render. */
  readonly limit?: number;
}

export function DictionaryBrowse({ limit = 50 }: DictionaryBrowseProps) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<string[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lookup = useDictionary((state) => state.lookup);

  const trimmed = query.trim();
  useEffect(() => {
    if (trimmed === '') {
      setMatches([]);
      setError(null);
      setIsSearching(false);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    // A bare stem gets the wildcard it implies; an explicit `*` or `?` is
    // taken literally by the backend's wildcard matcher.
    const pattern = /[*?]/.test(trimmed) ? trimmed : `${trimmed}*`;
    dictionaryMatch({ kind: 'wildcard', pattern, limit })
      .then((results) => {
        if (cancelled) return;
        setMatches(results);
        setError(null);
        setIsSearching(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setMatches([]);
        setError(e instanceof Error ? e.message : String(e));
        setIsSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [trimmed, limit]);

  if (!isTauri()) {
    return (
      <section aria-label="Browse dictionary" className="space-y-1.5">
        <h3 className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
          <Search className="h-3 w-3" aria-hidden /> Browse
        </h3>
        <p className="text-[11px] text-muted-foreground">
          Browsing needs the desktop core. The browser build carries the pack list, not the
          vocabulary.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Browse dictionary" className="space-y-1.5">
      <h3 className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
        <Search className="h-3 w-3" aria-hidden /> Browse
      </h3>
      <input
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Type to browse (wildcards: pre*, *tion)"
        aria-label="Browse the dictionary"
        className="w-full rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
      />
      {trimmed !== '' && isSearching && (
        <p className="text-[11px] text-muted-foreground">Searching…</p>
      )}
      {error !== null && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      {trimmed !== '' && !isSearching && error === null && matches.length === 0 && (
        <p className="text-[11px] text-muted-foreground">
          No headwords match “{trimmed}” in the installed packs.
        </p>
      )}
      {matches.length > 0 && (
        <ul
          aria-label="Matching headwords"
          className="flex max-h-40 flex-wrap gap-1 overflow-y-auto"
        >
          {matches.map((match) => (
            <li key={match}>
              <button
                type="button"
                onClick={() => void lookup(match)}
                className="rounded border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
              >
                {match}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
