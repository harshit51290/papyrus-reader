import { useEffect, useState } from 'react';
import { Keyboard, RotateCcw } from 'lucide-react';
import {
  PLATFORM,
  SHORTCUT_COMMANDS,
  SHORTCUT_GROUP_LABELS,
  chordConflict,
  formatChord,
  normaliseChord,
  type Shortcut,
  type ShortcutCommandId,
  type ShortcutGroup,
} from '@/lib/accessibility';
import { useAccessibility } from '@/store/accessibility';

/**
 * The shortcut editor (features 833, 834).
 *
 * ## Why the editor records a key rather than asking for a name
 *
 * A reader does not know what their binding is called. They know that they
 * pressed *that combination*. So the editor listens for a key, normalises it
 * into a chord, and shows them what it means - and refuses to record a
 * modifier on its own, because a reader who taps Control alone did not mean
 * to rebind anything.
 *
 * ## The guard that matters
 *
 * The recording listener is on the window, so it sees every key. It has to
 * let go of the keys a reader is typing into a field: a global keydown
 * listener that swallows keystrokes is the classic way to break a text
 * input, and the reader's own keyboard handling in `ReaderSurface.tsx`
 * already guards for exactly this.
 *
 * ## A collision is reported before it is applied
 *
 * A reader who binds `Ctrl+K` to two commands has broken one of them. The
 * editor names the command it collides with and offers to use the chord
 * anyway, because sometimes two commands really do want the same key and
 * the reader is the only one who knows that.
 */

/** A capture that is waiting for the reader to confirm it. */
interface PendingBinding {
  readonly commandId: string;
  readonly chord: Shortcut;
  /** The command the chord already belongs to. */
  readonly conflictId: string;
}

/** The readable name of a command, or its id when it is not one we know. */
function commandLabel(commandId: string): string {
  const found = SHORTCUT_COMMANDS.find((command) => command.id === commandId);
  return found?.label ?? commandId;
}

/** The groups, in the order they are listed. */
const GROUP_ORDER: readonly ShortcutGroup[] = ['navigation', 'view', 'document'];

export function ShortcutEditor() {
  const shortcuts = useAccessibility((state) => state.shortcuts);
  const activeProfile = useAccessibility((state) => state.activeProfile);
  const setShortcut = useAccessibility((state) => state.setShortcut);
  const resetShortcut = useAccessibility((state) => state.resetShortcut);
  const resetShortcuts = useAccessibility((state) => state.resetShortcuts);
  const resetToProfile = useAccessibility((state) => state.resetToProfile);

  /** The command whose chord is being recorded, if any. */
  const [recording, setRecording] = useState<ShortcutCommandId | null>(null);
  /** A capture that collides with another command. */
  const [pending, setPending] = useState<PendingBinding | null>(null);


  useEffect(() => {
    if (!recording) return;
    // Captured, so the closure below cannot see a `null` command.
    const commandId = recording;

    function onKeyDown(event: KeyboardEvent): void {
      const target = event.target;
      // Never steal a key from a field the reader is typing in. The same
      // guard the reader's own keyboard handling uses.
      if (target instanceof HTMLElement) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
        if (target.isContentEditable) return;
      }

      const chord = normaliseChord(
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        },
        PLATFORM,
      );

      // A modifier on its own is not a shortcut. Keep listening: the reader
      // is on their way to a chord, not finished with one.
      if (chord === null) return;

      event.preventDefault();
      event.stopPropagation();

      const conflictId = chordConflict(shortcuts, commandId, chord);
      setRecording(null);

      if (conflictId !== null) {
        // Say which command it collides with, and let the reader decide.
        setPending({ commandId, chord, conflictId });
        return;
      }

      setShortcut(commandId, chord);
    }

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recording, shortcuts, setShortcut]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {recording
            ? 'Press the key combination you want.'
            : 'Choose a command, then record the keys you want to use for it.'}
        </p>
        <button
          type="button"
          onClick={() => resetShortcuts()}
          className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Reset all
        </button>
      </div>

      {GROUP_ORDER.map((group) => {
        const commands = SHORTCUT_COMMANDS.filter((command) => command.group === group);
        return (
          <section key={group} aria-label={SHORTCUT_GROUP_LABELS[group]}>
            <h4 className="mb-1.5 text-xs font-medium text-muted-foreground">
              {SHORTCUT_GROUP_LABELS[group]}
            </h4>
            <ul className="space-y-1">
              {commands.map((command) => {
                const chord = shortcuts[command.id] ?? '';
                const isRecording = recording === command.id;
                const pendingHere = pending?.commandId === command.id ? pending : null;

                return (
                  <li
                    key={command.id}
                    className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                      {command.label}
                    </span>

                    {pendingHere ? (
                      <span className="flex items-center gap-2">
                        <span className="text-xs font-medium text-accent">
                          {formatChord(pendingHere.chord)}
                        </span>
                        <span role="alert" className="text-xs text-destructive">
                          Already used by {commandLabel(pendingHere.conflictId)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShortcut(pendingHere.commandId, pendingHere.chord);
                            setPending(null);
                          }}
                          className="rounded px-1.5 py-0.5 text-xs text-foreground underline hover:bg-muted"
                        >
                          Use anyway
                        </button>
                        <button
                          type="button"
                          onClick={() => setPending(null)}
                          className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <span className="flex items-center gap-1.5">
                        <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                          {chord ? formatChord(chord) : 'Not set'}
                        </kbd>
                        <button
                          type="button"
                          onClick={() => {
                            setPending(null);
                            setRecording(isRecording ? null : command.id);
                          }}
                          aria-pressed={isRecording}
                          className={[
                            'flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors',
                            isRecording
                              ? 'bg-accent/10 text-accent'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                          ].join(' ')}
                        >
                          <Keyboard className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                          {isRecording ? 'Press keys' : 'Record'}
                          <span className="sr-only"> the shortcut for {command.label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => resetShortcut(command.id)}
                          className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          Reset
                          <span className="sr-only"> the shortcut for {command.label}</span>
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      <button
        type="button"
        onClick={() => resetToProfile(activeProfile)}
        className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        Reset every shortcut to the {activeProfile} profile
      </button>
    </div>
  );
}
