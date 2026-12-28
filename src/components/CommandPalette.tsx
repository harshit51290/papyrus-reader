import { Fragment, useCallback, useEffect, useRef } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';
import { isPaletteShortcut, usePalette } from '@/store/palette';
import {
  COMMAND_GROUP_LABELS,
  labelIndices,
  resultCommands,
  type CommandGroup,
  type PaletteResults,
  type ScoredCommand,
} from '@/lib/palette';

/**
 * The quick command palette (features 577–581).
 *
 * One keystroke, a few letters, and the reader is where they meant to go. The
 * whole surface is keyboard-first: arrows move the selection, Enter runs it,
 * Escape leaves, and focus is held inside the overlay until it closes and then
 * handed back to whatever had it. A reader who never touches the mouse reaches
 * every command in this app the same way.
 *
 * Nothing here decides *what* to show — the store holds the command list and the
 * ranking, and `@/lib/palette` holds the scorer. This file is the panel that
 * reads them, which is why there is no per-command `if` anywhere in it.
 *
 * Mounted once, by the orchestrator, with no props. That is deliberate: a
 * palette reachable only from a toolbar button is not a shortcut, and making
 * the component self-closing keeps the integration to one element.
 */
export function CommandPalette() {
  const open = usePalette((s) => s.open);
  const query = usePalette((s) => s.query);
  const results = usePalette((s) => s.results);
  const selected = usePalette((s) => s.selected);
  const setQuery = usePalette((s) => s.setQuery);
  const moveSelection = usePalette((s) => s.moveSelection);
  const select = usePalette((s) => s.select);
  const run = usePalette((s) => s.run);
  const runSelected = usePalette((s) => s.runSelected);
  const hide = usePalette((s) => s.hide);
  const toggle = usePalette((s) => s.toggle);

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * Where focus was before the palette opened.
   *
   * Restoring it is the difference between "the palette closed" and "the
   * palette took something from you": a reader who reached for the palette with
   * the keyboard must find their caret back in the page they were reading.
   */
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // The chord is on the window, not on this panel, because the panel does not
  // exist until the chord is pressed. Bound once with a stable `toggle`.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isPaletteShortcut(event)) return;
      // The reader asked for the palette; the browser's own Ctrl+K (focus the
      // address bar, clear the line) must not also happen.
      event.preventDefault();
      void toggle();
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggle]);

  // Move focus in on open, close on Escape from anywhere in the palette, and hand focus back on close.
  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();

    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      hide();
    };
    window.addEventListener('keydown', onEscape, true);

    return () => {
      window.removeEventListener('keydown', onEscape, true);
      const active = document.activeElement;
      if (active === null || active === document.body) {
        restoreFocusRef.current?.focus();
      }
      restoreFocusRef.current = null;
    };
  }, [open, hide]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          event.stopPropagation();
          moveSelection(1);
          break;
        case 'ArrowUp':
          event.preventDefault();
          event.stopPropagation();
          moveSelection(-1);
          break;
        case 'Enter':
          event.preventDefault();
          event.stopPropagation();
          runSelected();
          break;
        case 'Escape':
          event.preventDefault();
          event.stopPropagation();
          hide();
          break;
        default:
          break;
      }
    },
    [moveSelection, runSelected, hide],
  );

  /**
   * Holds Tab inside the overlay.
   *
   * Only the field and the close button can take focus, so the trap is a cycle
   * between two elements rather than a general focus manager. Escape already
   * leaves, but a reader holding Tab must not be able to tab out into a reader
   * they can no longer see the palette over.
   */
  function cycleFocus(event: React.KeyboardEvent<HTMLDivElement>): void {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = dialog.querySelectorAll<HTMLElement>(
      'input, button, [href], select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open) return null;

  const rows = resultCommands(results);
  const activeId = rows[selected] ? `palette-option-${rows[selected].command.id}` : undefined;

  return (
    <div
      // A click outside is a dismissal, but a click *inside* must not close the
      // palette as it bubbles — that would close it on every row press.
      className="fixed inset-0 z-50 flex items-start justify-center bg-foreground/20 p-4 pt-[10vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) hide();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(event) => {
          // Tab is handled on the dialog rather than on the field: the close
          // button can hold focus too, and the trap has to hold from either of
          // them. Every other key belongs to the field alone.
          if (event.key === 'Tab') cycleFocus(event);
        }}
        className="flex max-h-[60vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-elevated shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-label="Search commands"
            aria-autocomplete="list"
            aria-activedescendant={activeId}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Type a command, or a page number…"
            className="w-full bg-transparent py-3 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onClick={hide}
            aria-label="Close the command palette"
            className="shrink-0 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            Esc
          </button>
        </div>

        <div
          id="palette-list"
          role="listbox"
          aria-label="Commands"
          className="min-h-0 flex-1 overflow-y-auto py-1"
        >
          {rows.length === 0 ? (
            <EmptyRow results={results} query={query} />
          ) : (
            <Rows rows={rows} selected={selected} onSelect={select} onRun={run} />
          )}
        </div>

        <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
          ↑↓ to move · Enter to run · Esc to close
        </p>
      </div>
    </div>
  );
}

/** The grouped list of matching commands. */
function Rows({
  rows,
  selected,
  onSelect,
  onRun,
}: {
  rows: readonly ScoredCommand[];
  selected: number;
  onSelect: (index: number) => void;
  onRun: (command: ScoredCommand['command']) => void;
}) {
  let previousGroup: CommandGroup | null = null;

  return (
    <>
      {rows.map((row, index) => {
        const { command } = row;
        // A heading whenever the group changes, so two runs of the same group
        // get two headings — a heading per *run* is what makes the list
        // readable when ranking interleaves groups.
        const heading = command.group !== previousGroup ? command.group : null;
        previousGroup = command.group;

        return (
          <Fragment key={command.id}>
            {heading && (
              <h2
                // `presentation`: a group label inside a listbox must not become
                // an accessible child of it, or a screen reader announces every
                // row under a node that reads as an option.
                role="presentation"
                className="px-3 pb-1 pt-2 text-xs font-medium text-muted-foreground"
              >
                {COMMAND_GROUP_LABELS[heading]}
              </h2>
            )}
            <div
              id={`palette-option-${command.id}`}
              role="option"
              aria-selected={index === selected}
              // `onMouseMove` rather than `onMouseEnter`: the palette re-ranks on
              // every keystroke, and an enter that fired on the row under a
              // stationary pointer would move the selection out from under it.
              onMouseMove={() => onSelect(index)}
              onClick={() => onRun(command)}
              className={[
                // No `motion-safe:` needed: `index.css` already zeroes every
                // transition duration under `prefers-reduced-motion`, and this
                // colour change carries nothing the colour itself does not.
                'flex cursor-pointer items-baseline gap-2 px-3 py-2 text-sm transition-colors',
                index === selected ? 'bg-accent/10 text-foreground' : 'text-muted-foreground',
              ].join(' ')}
            >
              <span className="min-w-0 flex-1 truncate">
                <Label row={row} />
              </span>
              <CornerDownLeft
                className={[
                  'h-3.5 w-3.5 shrink-0',
                  index === selected ? 'text-accent' : 'text-muted-foreground',
                ].join(' ')}
                aria-hidden
              />
            </div>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * The row's label, with the matched letters emphasised.
 *
 * The scorer reports positions in the whole haystack, and the label is the
 * first part of it, so anything past the label's length belongs to a keyword
 * and has nothing on screen to point at.
 */
function Label({ row }: { row: ScoredCommand }) {
  const label = row.command.label;
  const hits = new Set(labelIndices(row.indices, label.length));
  if (hits.size === 0) return <>{label}</>;

  return (
    <>
      {label.split('').map((char, index) =>
        hits.has(index) ? (
          <mark key={index} className="bg-transparent font-semibold text-accent">
            {char}
          </mark>
        ) : (
          <span key={index}>{char}</span>
        ),
      )}
    </>
  );
}

/**
 * What the palette says when it has nothing to list.
 *
 * "Still loading" and "nothing matched" are different claims about the world,
 * and one message for both of them tells the reader to give up on a command
 * that exists.
 */
function EmptyRow({ results, query }: { results: PaletteResults; query: string }) {
  if (results.kind === 'loading') {
    return (
      <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
        Loading this document’s highlights and bookmarks…
      </p>
    );
  }

  return (
    <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
      {query.trim()
        ? `No command matches “${query.trim()}”.`
        : 'No commands yet. Open a document to navigate it.'}
    </p>
  );
}
