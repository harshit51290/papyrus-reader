/**
 * Note reminders (feature 533).
 *
 * A reminder is a timer on a note with a date: "come back to this on the
 * 20th". The notes backend stores the note and knows nothing about
 * reminders, so — honestly — the reminder lives in `localStorage`, the same
 * place the reading store keeps its per-device bits. It is device-local, it
 * is not synced, and clearing the browser data clears it. That is stated,
 * not hidden.
 *
 * Three decisions carry the design.
 *
 * - **One reminder per note.** A note with two alarms is a note nobody
 *   trusts to ring; {@link upsertReminder} replaces the existing reminder
 *   rather than stacking a second one.
 * - **A reminder whose note is gone is dropped, not shown.** The list is
 *   built by joining against the live notes, so a deleted note does not
 *   leave a ghost alarm behind.
 * - **The storage parse is defensive.** Corrupt or half-written JSON in
 *   `localStorage` yields an empty list, never a crash — a reminder that
 *   throws on load takes the whole panel down with it.
 */

export interface NoteReminder {
  /** The branded note id the reminder belongs to. */
  readonly noteId: string;
  /** When the reminder fires, ISO 8601. */
  readonly remindAt: string;
}

/** Where reminders live, within the app's own storage key space. */
export const REMINDERS_STORAGE_KEY = 'papyrus.note-reminders';

/** The minimal storage contract, so tests can pass a fake. */
export interface ReminderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** One reminder joined against its note, ready to render. */
export interface ReminderRow {
  readonly noteId: string;
  readonly title: string;
  readonly remindAt: string;
  /** Whether the reminder is in the past. */
  readonly due: boolean;
}

/** Whether an instant is at or before `now`. An unparseable date is not due. */
export function reminderDue(remindAt: string, now: Date): boolean {
  const time = Date.parse(remindAt);
  if (Number.isNaN(time)) return false;
  return time <= now.getTime();
}

/**
 * Joins reminders against the notes they belong to.
 *
 * Sorted by fire time, due reminders first. Reminders whose note no longer
 * exists are dropped; reminders with an unparseable date are dropped too —
 * a timer that cannot be read is not a timer.
 */
export function dueReminders(
  reminders: readonly NoteReminder[],
  notes: readonly { id: string; title: string }[],
  now: Date,
): ReminderRow[] {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const rows: ReminderRow[] = [];
  for (const reminder of reminders) {
    const note = byId.get(reminder.noteId);
    if (!note) continue;
    const time = Date.parse(reminder.remindAt);
    if (Number.isNaN(time)) continue;
    rows.push({
      noteId: reminder.noteId,
      title: note.title === '' ? 'Untitled' : note.title,
      remindAt: reminder.remindAt,
      due: time <= now.getTime(),
    });
  }
  return rows.sort((a, b) => Date.parse(a.remindAt) - Date.parse(b.remindAt));
}

/** A short human label for a reminder's date, honest about the past. */
export function reminderLabel(remindAt: string, now: Date): string {
  const time = Date.parse(remindAt);
  if (Number.isNaN(time)) return 'Unreadable date';
  const date = new Date(time);
  const dayMs = 24 * 60 * 60 * 1000;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const that = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((that - today) / dayMs);
  if (time <= now.getTime()) return `Overdue — ${date.toLocaleDateString()}`;
  if (days === 0)
    return `Today — ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Tomorrow';
  return date.toLocaleDateString();
}

/** Reads the stored reminders, or an empty list when storage is unreadable. */
export function loadReminders(storage: ReminderStorage | undefined): NoteReminder[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(REMINDERS_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const reminders: NoteReminder[] = [];
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.noteId !== 'string' || record.noteId === '') continue;
      if (typeof record.remindAt !== 'string' || Number.isNaN(Date.parse(record.remindAt))) {
        continue;
      }
      reminders.push({ noteId: record.noteId, remindAt: record.remindAt });
    }
    return reminders;
  } catch {
    return [];
  }
}

/** Writes the reminders. Failures are swallowed — storage full is not fatal. */
export function saveReminders(
  storage: ReminderStorage | undefined,
  reminders: readonly NoteReminder[],
): void {
  if (!storage) return;
  try {
    storage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reminders));
  } catch {
    // Quota exceeded or storage denied: the list keeps working in memory.
  }
}

/** Sets (or replaces) the reminder for one note. */
export function upsertReminder(
  reminders: readonly NoteReminder[],
  reminder: NoteReminder,
): NoteReminder[] {
  return [...reminders.filter((r) => r.noteId !== reminder.noteId), reminder];
}

/** Removes the reminder for one note, if there is one. */
export function removeReminder(reminders: readonly NoteReminder[], noteId: string): NoteReminder[] {
  return reminders.filter((r) => r.noteId !== noteId);
}

/** The reminder for one note, if there is one. */
export function reminderFor(
  reminders: readonly NoteReminder[],
  noteId: string,
): NoteReminder | undefined {
  return reminders.find((r) => r.noteId === noteId);
}

/**
 * An ISO instant as a `datetime-local` input value (local wall time).
 *
 * Returns `''` for an unparseable instant — the input shows empty rather
 * than "Invalid Date", and the reminder is still listed elsewhere.
 */
export function toLocalInputValue(remindAt: string): string {
  const time = Date.parse(remindAt);
  if (Number.isNaN(time)) return '';
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * A `datetime-local` input value as an ISO instant.
 *
 * `new Date(value)` reads `YYYY-MM-DDTHH:mm` as *local* time, which is what
 * the reader meant — the reminder should fire at the wall-clock time they
 * picked. An unparseable value returns null so the caller clears rather
 * than stores a broken timer.
 */
export function fromLocalInputValue(value: string): string | null {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString();
}
