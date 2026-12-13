import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHORTCUTS,
  PROFILE_SHORTCUTS,
  REMINDER_DEFAULTS,
  SHORTCUT_COMMANDS,
  USAGE_WINDOW_DAYS,
  applyProfile,
  blueLightShift,
  chordConflict,
  chordConflicts,
  chordMatches,
  chordSequence,
  darkRoomWarning,
  detectPlatform,
  formatChord,
  isChordSequence,
  matchesChordSequence,
  nextReminderAt,
  normaliseChord,
  parseChord,
  pruneUsage,
  readableTextLength,
  readingLineHeight,
  readingMinutes,
  recordUsage,
  reminderDue,
  sessionLimitReached,
  themeContrast,
  usageDate,
  usageRows,
  type ChordEvent,
} from '@/lib/accessibility';

/**
 * The chord rules are the fiddliest part of this slice: a shortcut that
 * normalises wrongly is a shortcut that silently stops working on a
 * different browser, on a different platform, or after a reload.
 *
 * So the tests here are about *what a reader would have to press*, and the
 * expected values come from the physical gesture rather than from a run of
 * the code under test.
 */

/** A key event with no modifiers. */
function key(k: string): ChordEvent {
  return { key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
}

describe('normaliseChord', () => {
  it('turns the space bar into one name whatever the browser calls it', () => {
    // The space bar is " " on every modern browser and "Spacebar" on the
    // ones that predate it. A reader who binds it once must not have to
    // bind it again.
    expect(normaliseChord(key(' '), 'other')).toBe('Space');
    expect(normaliseChord(key('Spacebar'), 'other')).toBe('Space');
    expect(normaliseChord(key('Space'), 'other')).toBe('Space');
  });

  it('turns the arrow keys into one name whatever the browser calls them', () => {
    expect(normaliseChord(key('ArrowUp'), 'other')).toBe('ArrowUp');
    expect(normaliseChord(key('Up'), 'other')).toBe('ArrowUp');
    expect(normaliseChord(key('Down'), 'other')).toBe('ArrowDown');
    expect(normaliseChord(key('Left'), 'other')).toBe('ArrowLeft');
    expect(normaliseChord(key('Right'), 'other')).toBe('ArrowRight');
  });

  it('uses the platform primary modifier', () => {
    // Command on a Mac, Control everywhere else - the same gesture to the
    // reader, so the same stored chord.
    expect(normaliseChord({ ...key('k'), metaKey: true }, 'mac')).toBe('Mod+K');
    expect(normaliseChord({ ...key('k'), ctrlKey: true }, 'other')).toBe('Mod+K');
  });

  it('keeps the other modifier under its own name', () => {
    // On a Mac, Control is a key of its own and a reader may want it.
    expect(normaliseChord({ ...key('k'), ctrlKey: true }, 'mac')).toBe('Ctrl+K');
    // Off a Mac, the Windows key is not the primary modifier.
    expect(normaliseChord({ ...key('k'), metaKey: true }, 'other')).toBe('Meta+K');
  });

  it('refuses a modifier pressed on its own', () => {
    // A reader who taps Control alone did not mean to rebind anything, and
    // recording it would bind every Control press in the app.
    expect(normaliseChord(key('Control'), 'other')).toBeNull();
    expect(normaliseChord(key('Shift'), 'other')).toBeNull();
    expect(normaliseChord(key('Alt'), 'other')).toBeNull();
    expect(normaliseChord(key('Meta'), 'other')).toBeNull();
  });

  it('refuses a dead or unidentified key', () => {
    expect(normaliseChord(key('Dead'), 'other')).toBeNull();
    expect(normaliseChord(key('Unidentified'), 'other')).toBeNull();
    expect(normaliseChord(key(''), 'other')).toBeNull();
  });

  it('keeps the shift when another modifier is involved', () => {
    // Ctrl+F and Ctrl+Shift+F are different gestures and the reader pressed
    // one of them in particular.
    expect(normaliseChord({ ...key('f'), ctrlKey: true }, 'other')).toBe('Mod+F');
    expect(normaliseChord({ ...key('F'), ctrlKey: true, shiftKey: true }, 'other')).toBe(
      'Mod+Shift+F',
    );
  });

  it('writes a lone shifted letter as the letter', () => {
    // `G` is Shift+g, and that is how Vim and Sublime name their keys.
    expect(normaliseChord({ ...key('G'), shiftKey: true }, 'other')).toBe('G');
    expect(normaliseChord({ ...key('g'), shiftKey: true }, 'other')).toBe('G');
  });

  it('keeps the shift on a named key', () => {
    // ArrowUp does not change when you hold shift, so the shift has to be
    // recorded separately or the two would be the same chord.
    expect(normaliseChord({ ...key('ArrowUp'), shiftKey: true }, 'other')).toBe('Shift+ArrowUp');
    expect(normaliseChord({ ...key('Tab'), shiftKey: true }, 'other')).toBe('Shift+Tab');
  });

  it('never returns two different presses as the same chord', () => {
    const presses: ChordEvent[] = [
      key('f'),
      { ...key('F'), shiftKey: true },
      { ...key('f'), ctrlKey: true },
      { ...key('F'), ctrlKey: true, shiftKey: true },
      { ...key('f'), altKey: true },
      { ...key('f'), ctrlKey: true, altKey: true },
    ];
    const chords = presses.map((press) => normaliseChord(press, 'other'));
    expect(new Set(chords).size).toBe(presses.length);
  });
});

describe('formatChord', () => {
  it('shows the platform symbol for the primary modifier', () => {
    expect(formatChord('Mod+K', 'mac')).toBe('\u2318+K');
    expect(formatChord('Mod+K', 'other')).toBe('Ctrl+K');
  });

  it('shows the modifiers in a readable order', () => {
    expect(formatChord('Mod+Shift+F', 'other')).toBe('Ctrl+Shift+F');
    expect(formatChord('Ctrl+Shift+F', 'mac')).toBe('Ctrl+Shift+F');
  });

  it('shows a key sequence as separate keys', () => {
    expect(formatChord('gg', 'other')).toBe('g g');
    expect(formatChord('ArrowUp', 'other')).toBe('ArrowUp');
  });
});

describe('parseChord', () => {
  it('reads back what formatChord wrote', () => {
    // Only the canonical chords: `Shift+G` is the same chord as `G`, and the
    // canonical form of it is `G`.
    const chords = ['Mod+K', 'Mod+Shift+F', 'ArrowUp', 'Space', 'gg', 'G'];
    for (const chord of chords) {
      for (const platform of ['mac', 'other'] as const) {
        expect(parseChord(formatChord(chord, platform), platform), chord).toBe(chord);
      }
    }
  });

  it('reads the platform symbol back', () => {
    expect(parseChord('\u2318+K', 'mac')).toBe('Mod+K');
  });

  it('treats Control as the platform modifier off a Mac', () => {
    // On Windows and Linux, Ctrl *is* the primary modifier, so "Ctrl+K" and
    // "Mod+K" are one chord and must not become two bindings.
    expect(parseChord('Ctrl+K', 'other')).toBe('Mod+K');
    expect(parseChord('Ctrl+K', 'mac')).toBe('Ctrl+K');
  });

  it('reads a lone shift as the character it shifted', () => {
    // `Shift+G` and `G` are one chord, not two: the capital letter already
    // says the shift was held.
    expect(parseChord('Shift+G', 'other')).toBe('G');
    expect(parseChord('G', 'other')).toBe('G');
  });

  it('reads a key sequence', () => {
    expect(parseChord('g g', 'other')).toBe('gg');
    expect(parseChord('gg', 'other')).toBe('gg');
  });

  it('refuses a modifier with no key', () => {
    expect(parseChord('Shift', 'other')).toBeNull();
    expect(parseChord('Mod+Shift', 'other')).toBeNull();
  });

  it('refuses text that is not a chord', () => {
    expect(parseChord('', 'other')).toBeNull();
    expect(parseChord('   ', 'other')).toBeNull();
    expect(parseChord('Bogus+K', 'other')).toBeNull();
  });
});

describe('chordMatches', () => {
  it('matches the press it was recorded from', () => {
    const press: ChordEvent = { ...key('k'), ctrlKey: true };
    expect(chordMatches('Mod+K', press, 'other')).toBe(true);
    expect(chordMatches('Mod+K', press, 'mac')).toBe(false);
  });

  it('does not match a different key', () => {
    expect(chordMatches('Mod+K', { ...key('j'), ctrlKey: true }, 'other')).toBe(false);
  });

  it('does not match a sequence', () => {
    // A sequence needs the keys pressed so far, which is a different
    // question from "did this one press match".
    expect(chordMatches('gg', { ...key('g') }, 'other')).toBe(false);
  });
});

describe('matchesChordSequence', () => {
  it('matches a single key as soon as it is pressed', () => {
    expect(matchesChordSequence('G', ['G'])).toBe(true);
    expect(matchesChordSequence('G', ['g'])).toBe(false);
  });

  it('matches a two-key sequence only when both keys have been pressed', () => {
    expect(matchesChordSequence('gg', ['g'])).toBe(false);
    expect(matchesChordSequence('gg', ['g', 'g'])).toBe(true);
  });

  it('ignores the keys before the sequence started', () => {
    expect(matchesChordSequence('gg', ['x', 'g', 'g'])).toBe(true);
    expect(matchesChordSequence('gg', ['g', 'x', 'g'])).toBe(false);
  });

  it('tells a sequence from a named key', () => {
    expect(isChordSequence('gg')).toBe(true);
    expect(isChordSequence('ArrowUp')).toBe(false);
    expect(isChordSequence('G')).toBe(false);
    expect(chordSequence('gg')).toEqual(['g', 'g']);
  });
});

describe('chordConflicts', () => {
  it('reports the commands that share a chord', () => {
    const conflicts = chordConflicts({
      'nav.next-page': 'Mod+K',
      'view.find': 'Mod+K',
      'view.zoom-in': 'Mod+=',
    });
    expect(conflicts).toEqual([['nav.next-page', 'view.find']]);
  });

  it('reports three commands on one chord as one group', () => {
    const conflicts = chordConflicts({
      a: 'Mod+K',
      b: 'Mod+K',
      c: 'Mod+K',
    });
    expect(conflicts).toEqual([['a', 'b', 'c']]);
  });

  it('reports nothing when every chord is its own', () => {
    expect(chordConflicts({ a: 'Mod+K', b: 'Mod+F' })).toEqual([]);
  });

  it('ignores a command with no chord', () => {
    expect(chordConflicts({ a: '', b: '' })).toEqual([]);
  });

  it('names the command a new chord would collide with', () => {
    const chords = { 'nav.next-page': 'Mod+K', 'view.find': 'Mod+F' };
    expect(chordConflict(chords, 'view.find', 'Mod+K')).toBe('nav.next-page');
    expect(chordConflict(chords, 'view.find', 'Mod+F')).toBeNull();
  });
});

describe('applyProfile', () => {
  it('binds the Vim keys', () => {
    const applied = applyProfile('vim', DEFAULT_SHORTCUTS);
    expect(applied['nav.next-page']).toBe('j');
    expect(applied['nav.previous-page']).toBe('k');
    expect(applied['nav.first-page']).toBe('gg');
    expect(applied['nav.last-page']).toBe('G');
  });

  it('binds the Acrobat keys', () => {
    const applied = applyProfile('acrobat', DEFAULT_SHORTCUTS);
    expect(applied['nav.next-page']).toBe('Ctrl+ArrowRight');
    expect(applied['nav.previous-page']).toBe('Ctrl+ArrowLeft');
  });

  it('leaves the commands the profile does not mention alone', () => {
    const base = { ...DEFAULT_SHORTCUTS, 'view.find': 'Mod+G' };
    const applied = applyProfile('vim', base);
    expect(applied['view.find']).toBe('Mod+G');
  });

  it('resets everything to the shipped bindings under the default profile', () => {
    const applied = applyProfile('default', { ...DEFAULT_SHORTCUTS, 'view.find': 'Mod+G' });
    expect(applied['view.find']).toBe(DEFAULT_SHORTCUTS['view.find']);
  });

  it('does not change the base it was given', () => {
    const base = { ...DEFAULT_SHORTCUTS };
    applyProfile('vim', base);
    expect(base['nav.next-page']).toBe(DEFAULT_SHORTCUTS['nav.next-page']);
  });

  it('gives every command a default binding', () => {
    for (const command of SHORTCUT_COMMANDS) {
      expect(DEFAULT_SHORTCUTS[command.id], command.id).toBeTruthy();
    }
  });

  it('only rebinds commands that exist', () => {
    const known = new Set(SHORTCUT_COMMANDS.map((command) => command.id));
    for (const [profile, overrides] of Object.entries(PROFILE_SHORTCUTS)) {
      for (const id of Object.keys(overrides)) {
        expect(known.has(id as never), `${profile} binds unknown command ${id}`).toBe(true);
      }
    }
  });
});

describe('reading', () => {
  it('counts the words in a passage', () => {
    expect(readableTextLength('one two three')).toBe(3);
    expect(readableTextLength('')).toBe(0);
  });

  it('turns words and a speed into minutes', () => {
    expect(readingMinutes(500, 250)).toBe(2);
    expect(readingMinutes(300, 250)).toBeCloseTo(1.2, 10);
  });

  it('never reports zero minutes for a passage that has words', () => {
    // "0 minutes" for a passage with words in it reads as a bug.
    expect(readingMinutes(3, 250)).toBe(1);
  });

  it('reports no estimate rather than a fabricated one', () => {
    expect(readingMinutes(0, 250)).toBe(0);
    expect(readingMinutes(100, 0)).toBe(0);
  });

  it('gives a slower reader more leading', () => {
    expect(readingLineHeight(120)).toBeGreaterThan(readingLineHeight(500));
  });
});

describe('reminderDue', () => {
  const schedule = { kind: 'eye', intervalMinutes: 20, enabled: true } as const;
  const now = new Date('2026-03-01T12:00:00.000Z');

  it('is never due when it is off', () => {
    expect(reminderDue({ ...schedule, enabled: false }, null, now)).toBe(false);
  });

  it('is due the moment it is turned on', () => {
    // The reader has just enabled it; making them wait out a whole interval
    // before the first break would look like the switch did nothing.
    expect(reminderDue(schedule, null, now)).toBe(true);
  });

  it('is not due before the interval has passed', () => {
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60_000).toISOString();
    expect(reminderDue(schedule, fiveMinutesAgo, now)).toBe(false);
  });

  it('is due once the interval has passed', () => {
    const twentyFiveMinutesAgo = new Date(now.getTime() - 25 * 60_000).toISOString();
    expect(reminderDue(schedule, twentyFiveMinutesAgo, now)).toBe(true);
  });

  it('is due when the last firing cannot be read', () => {
    expect(reminderDue(schedule, 'not-a-date', now)).toBe(true);
  });

  it('ships with every reminder off', () => {
    for (const reminder of Object.values(REMINDER_DEFAULTS)) {
      expect(reminder.enabled).toBe(false);
    }
  });
});

describe('nextReminderAt', () => {
  const schedule = { kind: 'eye', intervalMinutes: 20, enabled: true } as const;
  const now = new Date('2026-03-01T12:00:00.000Z');

  it('has no next time when the reminder is off', () => {
    expect(nextReminderAt({ ...schedule, enabled: false }, null, now)).toBeNull();
  });

  it('is now when the reminder has never fired', () => {
    expect(nextReminderAt(schedule, null, now)).toBe(now.toISOString());
  });

  it('is the last firing plus the interval', () => {
    const tenMinutesAgo = new Date(now.getTime() - 10 * 60_000).toISOString();
    expect(nextReminderAt(schedule, tenMinutesAgo, now)).toBe(
      new Date(now.getTime() + 10 * 60_000).toISOString(),
    );
  });
});

describe('sessionLimitReached', () => {
  it('is not reached when there is no limit', () => {
    expect(sessionLimitReached(0, 600)).toBe(false);
  });

  it('is reached at the limit', () => {
    expect(sessionLimitReached(30, 30)).toBe(true);
    expect(sessionLimitReached(30, 29.9)).toBe(false);
  });
});

describe('darkRoomWarning', () => {
  it('warns at night on a dark theme', () => {
    expect(darkRoomWarning(true, 23, false)).toContain('reading in the dark');
  });

  it('says nothing in the daytime', () => {
    expect(darkRoomWarning(true, 12, false)).toBeNull();
  });

  it('says nothing on a light theme', () => {
    expect(darkRoomWarning(false, 23, false)).toBeNull();
  });

  it('says nothing when the platform knows the room is lit', () => {
    // If the app can read the ambient light, it knows better than a clock.
    expect(darkRoomWarning(true, 23, true)).toBeNull();
  });

  it('covers the hours between ten at night and six in the morning', () => {
    expect(darkRoomWarning(true, 22, false)).not.toBeNull();
    expect(darkRoomWarning(true, 5, false)).not.toBeNull();
    expect(darkRoomWarning(true, 6, false)).toBeNull();
    expect(darkRoomWarning(true, 21, false)).toBeNull();
  });
});

describe('blueLightShift', () => {
  it('is nothing when the filter is off', () => {
    expect(blueLightShift(23, false)).toBe(0);
  });

  it('is full overnight and nothing in the daytime', () => {
    expect(blueLightShift(23, true)).toBe(1);
    expect(blueLightShift(12, true)).toBe(0);
  });

  it('is half through the shoulder hours', () => {
    expect(blueLightShift(20, true)).toBe(0.5);
  });
});

describe('usage', () => {
  it('names a day in the local calendar', () => {
    expect(usageDate(new Date(2026, 2, 1))).toBe('2026-03-01');
    expect(usageDate(new Date(2026, 11, 31))).toBe('2026-12-31');
  });

  it('adds to the day it is given', () => {
    const usage = recordUsage({}, '2026-03-01', 10, 3, '2026-03-01');
    expect(usage['2026-03-01']).toEqual({ date: '2026-03-01', minutesRead: 10, pagesRead: 3 });
  });

  it('adds up rather than replacing', () => {
    const first = recordUsage({}, '2026-03-01', 10, 3, '2026-03-01');
    const second = recordUsage(first, '2026-03-01', 5, 2, '2026-03-01');
    expect(second['2026-03-01'].minutesRead).toBe(15);
    expect(second['2026-03-01'].pagesRead).toBe(5);
  });

  it('drops the days outside the window', () => {
    const old = recordUsage({}, '2025-01-01', 10, 3, '2026-03-01');
    const kept = pruneUsage(old, '2026-03-01');
    expect(kept['2025-01-01']).toBeUndefined();
  });

  it('keeps a window of days', () => {
    expect(USAGE_WINDOW_DAYS).toBe(90);
    const usage = { '2026-03-01': { date: '2026-03-01', minutesRead: 1, pagesRead: 1 } };
    // A day inside the window survives.
    expect(pruneUsage(usage, '2026-03-01')['2026-03-01']).toBeDefined();
  });

  it('lists the rows oldest first', () => {
    const usage = {
      '2026-03-02': { date: '2026-03-02', minutesRead: 1, pagesRead: 1 },
      '2026-03-01': { date: '2026-03-01', minutesRead: 1, pagesRead: 1 },
    };
    expect(usageRows(usage).map((row) => row.date)).toEqual(['2026-03-01', '2026-03-02']);
  });
});

describe('themeContrast', () => {
  it('reports on a shipped theme', () => {
    const report = themeContrast('paper');
    expect(report).not.toBeNull();
    expect(report?.theme).toBe('paper');
    // Body text on the page has to clear AA, or the theme is not readable.
    expect(report?.bodyRatio).toBeGreaterThanOrEqual(4.5);
  });

  it('reports nothing for a theme that does not exist', () => {
    expect(themeContrast('no-such-theme')).toBeNull();
  });
});

describe('detectPlatform', () => {
  it('spots an Apple platform', () => {
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('mac');
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('mac');
  });

  it('treats everything else as the other platform', () => {
    expect(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('other');
    expect(detectPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
    expect(detectPlatform(undefined)).toBe('other');
  });
});
