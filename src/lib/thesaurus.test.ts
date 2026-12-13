/**
 * Thesaurus synonym extraction (feature 446).
 */
import { describe, expect, it } from 'vitest';
import { synonymTerms } from '@/lib/thesaurus';
import type { Definition } from '@/lib/dictionary';

function definition(synonymsBySense: string[]): Definition {
  return {
    entry: {
      id: 'e',
      pack_id: 'p',
      headword: 'present',
      lemma: 'present',
      pos: '',
      ipa: '',
      phonetic: '',
      audio_key: '',
      syllables: 0,
      stress_index: 0,
      frequency_rank: 0,
      homograph: 0,
    },
    senses: synonymsBySense.map((synonyms, i) => ({
      id: `s${i}`,
      entry_id: 'e',
      sense_index: i + 1,
      pos: '',
      gloss: '',
      examples: '',
      synonyms,
      antonyms: '',
      hypernyms: '',
      hyponyms: '',
      labels: '',
      etymology: '',
    })),
  };
}

describe('synonymTerms', () => {
  it('collects and deduplicates across senses in first-seen order', () => {
    const defs = [definition(['gift\noffering']), definition(['gift\ndonation\npresent'])];
    expect(synonymTerms(defs, 'present')).toEqual(['gift', 'offering', 'donation']);
  });

  it('drops the queried word case-insensitively', () => {
    expect(synonymTerms([definition(['Present\nNOW'])], 'present')).toEqual(['NOW']);
  });

  it('returns an empty list when the pack ships no synonyms', () => {
    expect(synonymTerms([definition(['', ''])], 'present')).toEqual([]);
    expect(synonymTerms([], 'present')).toEqual([]);
  });
});
