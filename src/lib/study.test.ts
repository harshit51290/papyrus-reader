/**
 * The study suite's pure domain logic.
 *
 * Expected values are derived from the requirement, never from a run of the
 * code under test.
 */

import { describe, expect, it } from 'vitest';
import {
  formatDuration,
  goalMetricLabel,
  goalProgressFraction,
  heatmapCellLabel,
  heatmapGrid,
  heatmapLevel,
  heatmapMax,
  masteryProgress,
  sortWeakAreas,
  streakLabel,
  weakAreaSortKey,
  type GoalProgress,
  type MasteryEstimate,
  type WeakArea,
} from '@/lib/study';

function weakArea(overrides: Partial<WeakArea> = {}): WeakArea {
  return {
    card_id: 'card-1',
    deck_id: 'deck-1',
    deck_name: 'German',
    lapses: 0,
    ease: 2.5,
    front: 'Haus',
    ...overrides,
  };
}

function estimate(overrides: Partial<MasteryEstimate> = {}): MasteryEstimate {
  return {
    deck_id: 'deck-1',
    deck_name: 'German',
    total_cards: 10,
    mature_cards: 4,
    mean_interval_days: 3.5,
    mean_ease: 2.4,
    estimated_days_to_mastery: 18,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Goal progress
// ---------------------------------------------------------------------------

describe('goalProgressFraction', () => {
  it('is null when there is no goal, so no percentage is rendered', () => {
    expect(goalProgressFraction({ state: 'no_goal' })).toBeNull();
  });

  it('is zero for a goal that has not been started', () => {
    expect(goalProgressFraction({ state: 'not_started', target: 20, metric: 'cards' })).toBe(0);
  });

  it('is the fraction of the target that is done', () => {
    expect(
      goalProgressFraction({ state: 'in_progress', completed: 5, target: 20, metric: 'cards' }),
    ).toBe(0.25);
  });

  it('never exceeds one, even when the goal was overshot', () => {
    expect(
      goalProgressFraction({ state: 'in_progress', completed: 30, target: 20, metric: 'cards' }),
    ).toBe(1);
    expect(
      goalProgressFraction({ state: 'complete', completed: 30, target: 20, metric: 'cards' }),
    ).toBe(1);
  });

  it('keeps the raw counts so a panel can say "25 of 20"', () => {
    // The union is the point: the fraction is clamped for the ring, but the
    // counts themselves survive.
    const progress: GoalProgress = {
      state: 'complete',
      completed: 25,
      target: 20,
      metric: 'cards',
    };
    expect(progress.completed).toBe(25);
    expect(progress.target).toBe(20);
  });

  it('does not divide by a zero target', () => {
    expect(
      goalProgressFraction({ state: 'in_progress', completed: 3, target: 0, metric: 'minutes' }),
    ).toBe(0);
  });
});

describe('goalMetricLabel', () => {
  it('names the unit the numbers are counted in', () => {
    expect(goalMetricLabel('cards')).toBe('cards');
    expect(goalMetricLabel('minutes')).toBe('min');
  });
});

// ---------------------------------------------------------------------------
// Streak
// ---------------------------------------------------------------------------

describe('streakLabel', () => {
  it('reads as a sentence about the current run', () => {
    expect(streakLabel({ current: 3, longest: 9, days: [] })).toBe('3-day streak');
  });

  it('says so when there is no streak', () => {
    expect(streakLabel({ current: 0, longest: 9, days: [] })).toBe('No streak yet');
  });
});

// ---------------------------------------------------------------------------
// Heatmap
// ---------------------------------------------------------------------------

describe('heatmapGrid', () => {
  // 2026-10-21 is a Wednesday, so the week it falls in starts on Monday the
  // 19th.
  const today = '2026-10-21';

  it('covers exactly the weeks it was asked for, seven days each', () => {
    const grid = heatmapGrid({}, 2, today);
    expect(grid).toHaveLength(14);
    expect(grid[0].date).toBe('2026-10-12');
    expect(grid[13].date).toBe('2026-10-25');
  });

  it('puts the weekdays in Monday-first columns and the weeks in rows', () => {
    const grid = heatmapGrid({}, 2, today);
    expect(grid[0].weekday).toBe(0);
    expect(grid[6].weekday).toBe(6);
    expect(grid[0].week).toBe(0);
    expect(grid[7].week).toBe(1);
  });

  it('draws the days with no activity, because the gap is the point', () => {
    const grid = heatmapGrid({ '2026-10-14': 3 }, 2, today);
    const quiet = grid.find((cell) => cell.date === '2026-10-13');
    const busy = grid.find((cell) => cell.date === '2026-10-14');
    expect(quiet?.count).toBe(0);
    expect(busy?.count).toBe(3);
  });

  it('covers consecutive days with no gaps and no repeats', () => {
    const grid = heatmapGrid({}, 3, today);
    const dates = grid.map((cell) => cell.date);
    expect(new Set(dates).size).toBe(dates.length);
    for (let index = 1; index < dates.length; index += 1) {
      const previous = Date.parse(`${dates[index - 1]}T00:00:00Z`);
      const current = Date.parse(`${dates[index]}T00:00:00Z`);
      expect(current - previous).toBe(86_400_000);
    }
  });

  it('draws nothing for zero weeks', () => {
    expect(heatmapGrid({}, 0, today)).toHaveLength(0);
  });
});

describe('heatmapLevel', () => {
  it('is zero for a day with no reviews, even when the busiest day is zero too', () => {
    // An all-zero grid that came out all-dark would say the reader studied
    // every day of the window.
    expect(heatmapLevel(0, 0)).toBe(0);
    expect(heatmapLevel(0, 12)).toBe(0);
  });

  it('is darkest for the busiest day', () => {
    expect(heatmapLevel(12, 12)).toBe(4);
  });

  it('rises with the count', () => {
    expect(heatmapLevel(1, 12)).toBe(1);
    expect(heatmapLevel(3, 12)).toBe(1);
    expect(heatmapLevel(4, 12)).toBe(2);
    expect(heatmapLevel(6, 12)).toBe(2);
    expect(heatmapLevel(7, 12)).toBe(3);
    expect(heatmapLevel(9, 12)).toBe(3);
    expect(heatmapLevel(10, 12)).toBe(4);
  });

  it('treats a nonsense maximum as an empty grid', () => {
    expect(heatmapLevel(5, 0)).toBe(0);
    expect(heatmapLevel(5, Number.NaN)).toBe(0);
  });
});

describe('heatmapMax', () => {
  it('is the busiest day, and zero for an empty grid', () => {
    expect(heatmapMax({ '2026-01-01': 3, '2026-01-02': 9 })).toBe(9);
    expect(heatmapMax({})).toBe(0);
  });
});

describe('heatmapCellLabel', () => {
  it('names the date and the number of reviews', () => {
    expect(heatmapCellLabel({ date: '2026-01-02', count: 1, weekday: 4, week: 0 })).toBe(
      '2026-01-02: 1 review',
    );
    expect(heatmapCellLabel({ date: '2026-01-02', count: 4, weekday: 4, week: 0 })).toBe(
      '2026-01-02: 4 reviews',
    );
    expect(heatmapCellLabel({ date: '2026-01-02', count: 0, weekday: 4, week: 0 })).toBe(
      '2026-01-02: no reviews',
    );
  });
});

// ---------------------------------------------------------------------------
// Weak areas
// ---------------------------------------------------------------------------

describe('weakAreaSortKey', () => {
  it('puts the most lapses first, then the lowest ease, then the id', () => {
    expect(weakAreaSortKey(weakArea({ lapses: 3, ease: 2.1, card_id: 'b' }))).toEqual([
      -3,
      2.1,
      'b',
    ]);
  });
});

describe('sortWeakAreas', () => {
  it('orders the same way the key says', () => {
    const manyLapses = weakArea({ card_id: 'a', lapses: 3, ease: 2.2 });
    const fewLapsesLowEase = weakArea({ card_id: 'b', lapses: 1, ease: 1.8 });
    const fewLapsesHighEase = weakArea({ card_id: 'c', lapses: 1, ease: 2.4 });

    const sorted = sortWeakAreas([fewLapsesHighEase, manyLapses, fewLapsesLowEase]);
    expect(sorted.map((area) => area.card_id)).toEqual(['a', 'b', 'c']);
  });

  it('breaks a tie on the card id, so the order never wobbles', () => {
    const first = weakArea({ card_id: 'aaa', lapses: 2, ease: 2.0 });
    const second = weakArea({ card_id: 'bbb', lapses: 2, ease: 2.0 });
    expect(sortWeakAreas([second, first]).map((area) => area.card_id)).toEqual(['aaa', 'bbb']);
  });

  it('does not change the array it was given', () => {
    const areas = [weakArea({ card_id: 'b', lapses: 1 }), weakArea({ card_id: 'a', lapses: 5 })];
    sortWeakAreas(areas);
    expect(areas.map((area) => area.card_id)).toEqual(['b', 'a']);
  });
});

// ---------------------------------------------------------------------------
// Mastery
// ---------------------------------------------------------------------------

describe('masteryProgress', () => {
  it('is the fraction of the deck that is mature', () => {
    expect(masteryProgress(estimate({ total_cards: 10, mature_cards: 4 }))).toBe(0.4);
  });

  it('is zero for a deck with no cards, rather than a NaN', () => {
    expect(masteryProgress(estimate({ total_cards: 0, mature_cards: 0 }))).toBe(0);
  });

  it('never exceeds one', () => {
    expect(masteryProgress(estimate({ total_cards: 4, mature_cards: 9 }))).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

describe('formatDuration', () => {
  it('reads seconds, minutes and hours the way a reader expects', () => {
    expect(formatDuration(45)).toBe('45 s');
    expect(formatDuration(12 * 60)).toBe('12 min');
    expect(formatDuration(3600 + 5 * 60)).toBe('1 h 05 min');
  });

  it('rounds a half minute down to seconds', () => {
    expect(formatDuration(59)).toBe('59 s');
    expect(formatDuration(60)).toBe('1 min');
  });

  it('treats a nonsense duration as no time at all', () => {
    expect(formatDuration(-10)).toBe('0 s');
    expect(formatDuration(Number.NaN)).toBe('0 s');
  });
});
