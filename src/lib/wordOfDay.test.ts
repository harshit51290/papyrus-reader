/**
 * Word of the day pick (feature 440).
 */
import { describe, expect, it } from 'vitest';
import { WORD_OF_THE_DAY_LIST, utcDayNumber, wordOfTheDay } from '@/lib/wordOfDay';

describe('wordOfTheDay', () => {
  it('is stable for a calendar date', () => {
    const date = new Date('2026-11-19T08:30:00Z');
    expect(wordOfTheDay(date)).toEqual(wordOfTheDay(date));
  });

  it('does not depend on the time of day', () => {
    const morning = new Date('2026-11-19T01:00:00Z');
    const evening = new Date('2026-11-19T23:59:59Z');
    expect(wordOfTheDay(morning)).toEqual(wordOfTheDay(evening));
  });

  it('advances by one entry per UTC day and wraps at the end', () => {
    const first = utcDayNumber(new Date('2026-01-01T00:00:00Z'));
    const list = WORD_OF_THE_DAY_LIST;
    for (let offset = 0; offset < list.length + 3; offset += 1) {
      const date = new Date(Date.UTC(2026, 0, 1) + offset * 86_400_000);
      expect(wordOfTheDay(date)).toEqual(list[(first + offset) % list.length]);
    }
  });

  it('the list is non-trivial and every entry is well-formed', () => {
    expect(WORD_OF_THE_DAY_LIST.length).toBeGreaterThanOrEqual(30);
    for (const entry of WORD_OF_THE_DAY_LIST) {
      expect(entry.word.trim().length).toBeGreaterThan(0);
      expect(entry.gloss.trim().length).toBeGreaterThan(0);
      expect(entry.pos.trim().length).toBeGreaterThan(0);
    }
  });

  it('rejects an empty custom list', () => {
    expect(() => wordOfTheDay(new Date(), [])).toThrow(/empty/);
  });
});
