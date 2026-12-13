import { useEffect, useRef } from 'react';
import { ListTree } from 'lucide-react';
import type { OutlineEntry } from '@/lib/api';
import { activeOutlineIndex, indentFor, MAX_INDENT_LEVEL } from '@/lib/outline';

export interface OutlinePanelProps {
  entries: OutlineEntry[];
  /** Currently displayed page, 1-based. */
  page: number;
  /** Called with the target page when an entry is chosen. */
  onNavigate: (page: number) => void;
}

/**
 * Document outline (feature 85), with click-to-navigate (86) and a highlight
 * tracking the current page (87).
 *
 * Renders nothing when the document has no outline — many PDFs, especially
 * scanned ones, simply do not have one.
 */
export function OutlinePanel({ entries, page, onNavigate }: OutlinePanelProps) {
  const activeIndex = activeOutlineIndex(entries, page);
  const activeRef = useRef<HTMLButtonElement>(null);

  // Keep the current section in view while paging through the document,
  // without stealing focus from the reader.
  useEffect(() => {
    if (activeIndex < 0) return;
    activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (entries.length === 0) return null;

  return (
    <nav
      aria-label="Table of contents"
      className="flex w-64 shrink-0 flex-col border-l border-border bg-surface"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <ListTree className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="text-sm font-medium">Contents</h2>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{entries.length}</span>
      </div>

      <ol className="scrollbar-slim flex-1 overflow-y-auto py-1">
        {entries.map((entry, index) => {
          const isActive = index === activeIndex;
          const depth = Math.min(entry.level, MAX_INDENT_LEVEL);

          return (
            <li key={`${entry.title}-${entry.page_number}-${index}`}>
              <button
                ref={isActive ? activeRef : undefined}
                type="button"
                onClick={() => onNavigate(entry.page_number)}
                aria-current={isActive ? 'true' : undefined}
                style={{ paddingLeft: `${indentFor(entry) + 12}px` }}
                className={[
                  'flex w-full items-baseline gap-2 py-1.5 pr-3 text-left text-sm transition-colors',
                  isActive
                    ? 'bg-accent/10 font-medium text-accent'
                    : 'text-foreground hover:bg-muted',
                  // Subsections are visually subordinate to their chapter.
                  depth > 0 && !isActive ? 'text-muted-foreground' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <span className="min-w-0 flex-1 break-words">{entry.title}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {entry.page_number}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
