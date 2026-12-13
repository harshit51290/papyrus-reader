import { describe, expect, it } from 'vitest';
import {
  REMINDERS_STORAGE_KEY,
  dueReminders,
  fromLocalInputValue,
  loadReminders,
  reminderDue,
  reminderFor,
  reminderLabel,
  removeReminder,
  saveReminders,
  toLocalInputValue,
  upsertReminder,
  type NoteReminder,
  type ReminderStorage,
} from '@/lib/noteReminders';

/** A storage fake, so load/save can be tested without a browser. */
function fakeStorage(initial: Record<string, string> = {}): ReminderStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const reminder = (noteId: string, remindAt: string): NoteReminder => ({ noteId, remindAt });

describe('reminderDue (feature 533)', () => {
  const now = new Date('2026-11-19T12:00:00Z');

  it('is due when the date is in the past', () => {
    expect(reminderDue('2026-11-19T11:59:59Z', now)).toBe(true);
  });

  it('is due when the date is exactly now', () => {
    expect(reminderDue('2026-11-19T12:00:00Z', now)).toBe(true);
  });

  it('is not due when the date is in the future', () => {
    expect(reminderDue('2026-11-19T12:00:01Z', now)).toBe(false);
  });

  it('is not due for an unparseable date', () => {
    expect(reminderDue('not a date', now)).toBe(false);
  });
});

describe('dueReminders', () => {
  const now = new Date('2026-11-19T12:00:00Z');
  const notes = [
    { id: 'n1', title: 'Read chapter 4' },
    { id: 'n2', title: '' },
  ];

  it('joins reminders against their notes, sorted by fire time', () => {
    const rows = dueReminders(
      [reminder('n2', '2026-12-01T09:00:00Z'), reminder('n1', '2026-11-01T09:00:00Z')],
      notes,
      now,
    );
    expect(rows.map((r) => r.noteId)).toEqual(['n1', 'n2']);
    expect(rows[0].title).toBe('Read chapter 4');
    expect(rows[0].due).toBe(true);
    expect(rows[1].title).toBe('Untitled');
    expect(rows[1].due).toBe(false);
  });

  it('drops reminders whose note is gone', () => {
    const rows = dueReminders([reminder('ghost', '2026-11-01T09:00:00Z')], notes, now);
    expect(rows).toEqual([]);
  });

  it('drops reminders with an unparseable date', () => {
    const rows = dueReminders([reminder('n1', 'whenever')], notes, now);
    expect(rows).toEqual([]);
  });

  it('returns an empty list when there are no reminders', () => {
    expect(dueReminders([], notes, now)).toEqual([]);
  });
});

describe('reminderLabel', () => {
  const now = new Date('2026-11-19T12:00:00');

  it('says Overdue for a past date', () => {
    expect(reminderLabel('2026-11-01T09:00:00', now)).toMatch(/^Overdue — /);
  });

  it('says Today for today', () => {
    expect(reminderLabel('2026-11-19T18:00:00', now)).toMatch(/^Today — /);
  });

  it('says Tomorrow for tomorrow', () => {
    expect(reminderLabel('2026-11-20T09:00:00', now)).toBe('Tomorrow');
  });

  it('names unreadable dates honestly', () => {
    expect(reminderLabel('garbage', now)).toBe('Unreadable date');
  });
});

describe('loadReminders / saveReminders', () => {
  it('round-trips reminders through storage', () => {
    const storage = fakeStorage();
    const list = [reminder('n1', '2026-11-19T12:00:00Z')];
    saveReminders(storage, list);
    expect(loadReminders(storage)).toEqual(list);
  });

  it('writes under the app-namespaced key', () => {
    const storage = fakeStorage();
    saveReminders(storage, []);
    expect(storage.data[REMINDERS_STORAGE_KEY]).toBe('[]');
  });

  it('returns an empty list for corrupt JSON', () => {
    const storage = fakeStorage({ [REMINDERS_STORAGE_KEY]: '{not json' });
    expect(loadReminders(storage)).toEqual([]);
  });

  it('returns an empty list for a non-array payload', () => {
    const storage = fakeStorage({ [REMINDERS_STORAGE_KEY]: '{"noteId":"n1"}' });
    expect(loadReminders(storage)).toEqual([]);
  });

  it('skips entries that are not usable reminders', () => {
    const storage = fakeStorage({
      [REMINDERS_STORAGE_KEY]: JSON.stringify([
        reminder('good', '2026-11-19T12:00:00Z'),
        { noteId: '', remindAt: '2026-11-19T12:00:00Z' },
        { noteId: 'n', remindAt: 'not a date' },
        'a string',
        null,
      ]),
    });
    expect(loadReminders(storage)).toEqual([reminder('good', '2026-11-19T12:00:00Z')]);
  });

  it('returns an empty list when storage is absent', () => {
    expect(loadReminders(undefined)).toEqual([]);
  });

  it('survives a storage write failure', () => {
    const storage: ReminderStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(() => saveReminders(storage, [reminder('n', '2026-11-19T12:00:00Z')])).not.toThrow();
  });
});

describe('toLocalInputValue / fromLocalInputValue (feature 533)', () => {
  it('round-trips a local wall time through the input', () => {
    const iso = '2026-11-19T12:30:00.000Z';
    const local = toLocalInputValue(iso);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(fromLocalInputValue(local)).toBe(new Date(local).toISOString());
  });

  it('returns empty for an unparseable instant', () => {
    expect(toLocalInputValue('not a date')).toBe('');
  });

  it('returns null for an unparseable input value', () => {
    expect(fromLocalInputValue('garbage')).toBeNull();
    expect(fromLocalInputValue('')).toBeNull();
  });
});

describe('upsertReminder / removeReminder / reminderFor', () => {
  it('keeps one reminder per note', () => {
    const first = upsertReminder([], reminder('n1', '2026-11-19T12:00:00Z'));
    const second = upsertReminder(first, reminder('n1', '2026-12-01T12:00:00Z'));
    expect(second).toHaveLength(1);
    expect(second[0].remindAt).toBe('2026-12-01T12:00:00Z');
  });

  it('does not touch other notes when replacing', () => {
    const list = upsertReminder(
      [reminder('n1', '2026-11-19T12:00:00Z'), reminder('n2', '2026-11-20T12:00:00Z')],
      reminder('n1', '2026-12-01T12:00:00Z'),
    );
    expect(list).toHaveLength(2);
    expect(reminderFor(list, 'n2')?.remindAt).toBe('2026-11-20T12:00:00Z');
  });

  it('removes only the named note', () => {
    const list = removeReminder(
      [reminder('n1', '2026-11-19T12:00:00Z'), reminder('n2', '2026-11-20T12:00:00Z')],
      'n1',
    );
    expect(list).toEqual([reminder('n2', '2026-11-20T12:00:00Z')]);
  });

  it('reminderFor returns the reminder or undefined', () => {
    expect(reminderFor([reminder('n1', '2026-11-19T12:00:00Z')], 'n1')?.noteId).toBe('n1');
    expect(reminderFor([], 'n1')).toBeUndefined();
  });
});
