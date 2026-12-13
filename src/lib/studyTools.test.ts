/**
 * The study tools' domain logic.
 *
 * These tests are about behaviour the reader can observe: the order a shuffled
 * paper comes out in, the text a calendar file contains, the days a study
 * plan covers, the lines an import skipped and why. Expected values are
 * derived from the requirement, never from a run of the code under test.
 */

import { describe, expect, it } from 'vitest';
import {
  buildCalendarIcs,
  buildMnemonic,
  buildStudyPlan,
  conceptMapFromHeadings,
  escapeIcsText,
  expectedBlank,
  formatFocusDuration,
  generateExercisesFromText,
  matchingPairs,
  memoryPalaceHooks,
  mergeNoteBodies,
  noteTableOfContents,
  readQuizletCsv,
  shuffleExercises,
  splitNoteAtHeading,
  templateSkeleton,
  type CalendarEvent,
  type Exercise,
  type ExerciseSource,
  type StudyTemplate,
} from '@/lib/studyTools';

const NOTE_SOURCE: ExerciseSource = {
  scope: 'note',
  note_id: 'n1',
  label: 'Biology',
};

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    uid: 'study-1',
    start: '2026-10-21T09:00:00Z',
    duration_minutes: 25,
    summary: 'Study session',
    description: 'Biology',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// The shuffle
// ---------------------------------------------------------------------------

describe('the seeded shuffle', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  it('gives the same order for the same seed', () => {
    expect(shuffleExercises(items, 42)).toEqual(shuffleExercises(items, 42));
  });

  it('gives a different order for a different seed', () => {
    const base = shuffleExercises(items, 1);
    const differs = Array.from({ length: 12 }, (_, index) => index + 2).some(
      (seed) => shuffleExercises(items, seed).join(',') !== base.join(','),
    );
    expect(differs, 'a different seed must give a different paper').toBe(true);
  });

  it('is not the identity permutation', () => {
    expect(shuffleExercises(items, 7)).not.toEqual(items);
  });

  it('keeps every item exactly once', () => {
    const shuffled = shuffleExercises(items, 3);
    expect([...shuffled].sort()).toEqual([...items].sort());
  });

  it('leaves a list of one alone', () => {
    expect(shuffleExercises(['only'], 5)).toEqual(['only']);
  });

  it('does not change the list it was given', () => {
    const original = [...items];
    shuffleExercises(items, 11);
    expect(items).toEqual(original);
  });
});

// ---------------------------------------------------------------------------
// The calendar export
// ---------------------------------------------------------------------------

describe('the calendar writer', () => {
  it('writes one event per calendar event', () => {
    const ics = buildCalendarIcs([
      event(),
      event({ uid: 'study-2', start: '2026-10-22T09:00:00Z' }),
    ]);

    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR')).toBe(true);
    expect(ics.split('BEGIN:VEVENT').length - 1).toBe(2);
  });

  it('writes the start and the end of the event', () => {
    const ics = buildCalendarIcs([event({ duration_minutes: 25 })]);
    expect(ics).toContain('DTSTART:20261021T090000Z');
    expect(ics).toContain('DTEND:20261021T092500Z');
  });

  it('escapes a title with a comma and a newline', () => {
    const ics = buildCalendarIcs([event({ summary: 'Biology, part 1\nand part 2' })]);

    expect(ics).toContain('SUMMARY:Biology\\, part 1\\nand part 2');
    expect(ics).not.toContain('SUMMARY:Biology, part 1');
  });

  it('keeps the line count when the title has a newline in it', () => {
    const ics = buildCalendarIcs([event({ summary: 'Biology, part 1\nand part 2' })]);

    // The envelope and its three properties, the event and its seven, and
    // the closing envelope: thirteen lines, whatever the title says.
    expect(ics.split('\r\n')).toHaveLength(13);
  });

  it('escapes the separator and the backslash', () => {
    expect(escapeIcsText('a,b;c\\d')).toBe('a\\,b\\;c\\\\d');
  });

  it('refuses a start it cannot read', () => {
    expect(() => buildCalendarIcs([event({ start: '2026-10-21 09:00' })])).toThrow();
  });

  it('writes an empty calendar as a calendar', () => {
    expect(buildCalendarIcs([]).split('\r\n')).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// The study plan
// ---------------------------------------------------------------------------

describe('the study plan', () => {
  it('spreads the sessions over the days that are left', () => {
    const plan = buildStudyPlan({
      examDate: '2026-10-25',
      sessionsAvailable: 8,
      minutesPerSession: 25,
      today: '2026-10-21',
    });

    expect(plan.days_remaining).toBe(4);
    expect(plan.days).toHaveLength(4);
    expect(plan.sessions_per_day).toBe(2);
    expect(plan.total_minutes).toBe(200);
    expect(plan.days.reduce((sum, day) => sum + day.sessions, 0)).toBe(8);
    expect(plan.days[0].date).toBe('2026-10-21');
  });

  it('says so when the sessions do not fit', () => {
    const plan = buildStudyPlan({
      examDate: '2026-10-21',
      sessionsAvailable: 10,
      minutesPerSession: 25,
      today: '2026-10-21',
    });

    expect(plan.days_remaining).toBe(0);
    expect(plan.feasible).toBe(false);
    expect(plan.days).toHaveLength(0);
  });

  it('refuses an exam date in the past', () => {
    expect(() =>
      buildStudyPlan({
        examDate: '2026-10-01',
        sessionsAvailable: 5,
        minutesPerSession: 25,
        today: '2026-10-21',
      }),
    ).toThrow(/past/);
  });

  it('refuses a date it cannot read', () => {
    expect(() =>
      buildStudyPlan({
        examDate: 'next tuesday',
        sessionsAvailable: 5,
        minutesPerSession: 25,
        today: '2026-10-21',
      }),
    ).toThrow(/YYYY-MM-DD/);
  });
});

// ---------------------------------------------------------------------------
// The Quizlet import
// ---------------------------------------------------------------------------

describe('the Quizlet reader', () => {
  it('reads a card per line', () => {
    const report = readQuizletCsv('mitochondrion,the powerhouse of the cell\n');

    expect(report.imported).toBe(1);
    expect(report.skipped).toBe(0);
    expect(report.cards[0].front).toBe('mitochondrion');
    expect(report.cards[0].back).toBe('the powerhouse of the cell');
  });

  it('skips a line without a comma and says why', () => {
    const report = readQuizletCsv('mitochondrion\nribosome,the protein factory\n');

    expect(report.imported).toBe(1);
    expect(report.skipped).toBe(1);
    expect(report.skips[0].line).toBe(1);
    expect(report.skips[0].reason).toContain('comma');
  });

  it('accounts for every line', () => {
    const csv = 'Term,Definition\nreal,data\nno comma here\n';
    const report = readQuizletCsv(csv);

    expect(report.imported + report.skipped).toBe(csv.split('\n').filter((l) => l !== '').length);
  });

  it('keeps a comma inside a quoted field', () => {
    const report = readQuizletCsv('"mitochondrion, the organelle",the powerhouse\n');

    expect(report.imported).toBe(1);
    expect(report.cards[0].front).toBe('mitochondrion, the organelle');
  });

  it('skips a row with three columns', () => {
    const report = readQuizletCsv('a,b,c\n');

    expect(report.imported).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.skips[0].reason).toContain('two columns');
  });
});

// ---------------------------------------------------------------------------
// The exercises
// ---------------------------------------------------------------------------

describe('the exercise generator', () => {
  const text = [
    'The mitochondria is the powerhouse of the cell and it makes ATP.',
    'Ribosomes assemble proteins inside the cytoplasm of every cell.',
  ].join(' ');

  it('gives the same questions for the same text and the same seed', () => {
    const first = generateExercisesFromText({
      text,
      kind: 'fill_blank',
      count: 3,
      seed: 9,
      source: NOTE_SOURCE,
    });
    const second = generateExercisesFromText({
      text,
      kind: 'fill_blank',
      count: 3,
      seed: 9,
      source: NOTE_SOURCE,
    });

    expect(first).toEqual(second);
  });

  it('puts the gap in the prompt and the word in the answer', () => {
    const exercises = generateExercisesFromText({
      text,
      kind: 'fill_blank',
      count: 1,
      seed: 2,
      source: NOTE_SOURCE,
    });

    const exercise = exercises[0];
    expect(exercise.prompt).toContain('____');
    expect(exercise.answer).not.toContain('____');
    expect(exercise.blank_index).not.toBeNull();

    const expected = expectedBlank(exercise);
    expect(expected).not.toBeNull();
    expect(exercise.answer.split(/\s+/)[exercise.blank_index ?? 0]).toContain(expected);
  });

  it('makes no questions when it is asked for none', () => {
    expect(
      generateExercisesFromText({
        text,
        kind: 'recall',
        count: 0,
        seed: 1,
        source: NOTE_SOURCE,
      }),
    ).toEqual([]);
  });

  it('makes a matching exercise out of the headings', () => {
    const exercises = generateExercisesFromText({
      text: '## Mitochondria\nThe powerhouse of the cell.\n\n## Ribosomes\nWhere proteins are made.',
      kind: 'matching',
      count: 2,
      seed: 1,
      source: NOTE_SOURCE,
    });

    const pairs = matchingPairs(exercises[0]);
    expect(pairs.length).toBeGreaterThan(0);
    // The pairs are shuffled into the paper, so the set is what matters.
    expect(pairs.map((pair) => pair.left)).toEqual(
      expect.arrayContaining(['Mitochondria', 'Ribosomes']),
    );
    expect(pairs.find((pair) => pair.left === 'Mitochondria')?.right).toBe(
      'The powerhouse of the cell.',
    );
  });

  it('reads the pairs of a matching exercise back', () => {
    const exercise: Exercise = {
      id: 'mt-1',
      kind: 'matching',
      prompt: 'Match each term to its definition.',
      answer: 'a\tone\nb\ttwo',
      source: NOTE_SOURCE,
      blank_index: null,
      accepted: [],
    };

    expect(matchingPairs(exercise)).toEqual([
      { left: 'a', right: 'one' },
      { left: 'b', right: 'two' },
    ]);
  });

  it('has no pairs for an exercise that is not a matching one', () => {
    const exercise: Exercise = {
      id: 'rc-1',
      kind: 'recall',
      prompt: 'What does this say?',
      answer: 'Something.',
      source: NOTE_SOURCE,
      blank_index: null,
      accepted: [],
    };

    expect(matchingPairs(exercise)).toEqual([]);
    expect(expectedBlank(exercise)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The note's structure
// ---------------------------------------------------------------------------

describe("the note's structure", () => {
  const body =
    '# Energy\n\nMitochondria make ATP.\n\n## Respiration\n\nOxygen in, carbon dioxide out.\n';

  it('lists the headings in order', () => {
    const outline = noteTableOfContents(body);

    expect(outline).toHaveLength(2);
    expect(outline[0].title).toBe('Energy');
    expect(outline[0].level).toBe(1);
    expect(outline[1].title).toBe('Respiration');
    expect(outline[1].level).toBe(2);
  });

  it('has no table of contents for a note with no headings', () => {
    expect(noteTableOfContents('Just a paragraph.')).toEqual([]);
  });

  it('builds a concept map whose edges name their endpoints', () => {
    const map = conceptMapFromHeadings(body, 'map-1');

    expect(map.nodes).toHaveLength(2);
    expect(map.edges).toHaveLength(1);
    const edge = map.edges[0];
    expect(map.nodes.some((node) => node.id === edge.from)).toBe(true);
    expect(map.nodes.some((node) => node.id === edge.to)).toBe(true);
  });

  it('splits a note at a heading and keeps the heading with the second half', () => {
    const parts = splitNoteAtHeading(body, 'Respiration');

    expect(parts).not.toBeNull();
    expect(parts?.before).toContain('Mitochondria make ATP.');
    expect(parts?.before).not.toContain('## Respiration');
    expect(parts?.after).toContain('## Respiration');
  });

  it('does not split a note at a heading it does not have', () => {
    expect(splitNoteAtHeading(body, 'Photosynthesis')).toBeNull();
  });

  it('merges two notes without losing the headings of the second one', () => {
    const merged = mergeNoteBodies('# One\n\nText.', '# Two\n\nMore text.');

    expect(merged).toContain('# One');
    expect(merged).toContain('# Two');
  });
});

// ---------------------------------------------------------------------------
// The mnemonics and the palace
// ---------------------------------------------------------------------------

describe('the mnemonics and the memory palace', () => {
  it('builds the same mnemonic for the same term every time', () => {
    expect(buildMnemonic('mitochondrion')).toEqual(buildMnemonic('mitochondrion'));
  });

  it('reads the acronym out one letter at a time', () => {
    const mnemonic = buildMnemonic('mitochondrion');

    expect(mnemonic.acronym.length).toBeGreaterThan(1);
    expect(mnemonic.reading).toContain('—');
  });

  it('gives one hook per place', () => {
    const hooks = memoryPalaceHooks(['Hallway', 'Kitchen', 'Garden']);

    expect(hooks).toHaveLength(3);
    expect(hooks[0].place).toBe('Hallway');
    expect(hooks[0].hook).toContain('Hallway');
    expect(hooks[1].hook).not.toBe(hooks[0].hook);
  });
});

// ---------------------------------------------------------------------------
// The templates
// ---------------------------------------------------------------------------

describe('the template skeleton', () => {
  it('writes a heading and a hint for every section', () => {
    const template: StudyTemplate = {
      id: 'cornell',
      name: 'Cornell notes',
      sections: [
        { id: 'cue', title: 'Cues', hint: 'The questions the notes answer.' },
        { id: 'notes', title: 'Note-taking area', hint: 'The notes themselves.' },
      ],
    };

    const skeleton = templateSkeleton(template);

    expect(skeleton).toContain('## Cues');
    expect(skeleton).toContain('The questions the notes answer.');
    expect(skeleton).toContain('## Note-taking area');
  });
});

// ---------------------------------------------------------------------------
// The durations
// ---------------------------------------------------------------------------

describe('the focus duration', () => {
  it('carries its unit', () => {
    expect(formatFocusDuration(45)).toBe('45 s');
    expect(formatFocusDuration(600)).toBe('10 min');
    expect(formatFocusDuration(3900)).toBe('1 h 05 min');
  });
});
