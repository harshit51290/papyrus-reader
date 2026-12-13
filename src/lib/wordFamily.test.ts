/**
 * Word-family stripping and chips (feature 447).
 */
import { describe, expect, it } from 'vitest';
import { addEd, addIng, pluralize, stripSuffix, wordFamily } from '@/lib/wordFamily';

describe('stripSuffix', () => {
  it('strips -ing and dedoubles the CVC stem', () => {
    expect(stripSuffix('running')).toBe('run');
    expect(stripSuffix('stopping')).toBe('stop');
    expect(stripSuffix('planning')).toBe('plan');
  });

  it('strips -ed including -ied', () => {
    expect(stripSuffix('walked')).toBe('walk');
    expect(stripSuffix('stopped')).toBe('stop');
    expect(stripSuffix('studied')).toBe('study');
  });

  it('strips plurals with the y and sibilant rules', () => {
    expect(stripSuffix('dogs')).toBe('dog');
    expect(stripSuffix('studies')).toBe('study');
    expect(stripSuffix('buses')).toBe('bus');
  });

  it('strips -tion and -ment for root finding', () => {
    expect(stripSuffix('information')).toBe('informa');
    expect(stripSuffix('government')).toBe('govern');
  });

  it('refuses to strip below the minimum root length', () => {
    expect(stripSuffix('ings')).toBe('ing');
    expect(stripSuffix('ed')).toBe('ed');
    expect(stripSuffix('at')).toBe('at');
  });

  it('returns the input when no suffix applies', () => {
    expect(stripSuffix('mitochondrion')).toBe('mitochondrion');
  });
});

describe('inflection rules', () => {
  it('pluralize applies the y and sibilant rules', () => {
    expect(pluralize('dog')).toBe('dogs');
    expect(pluralize('study')).toBe('studies');
    expect(pluralize('bus')).toBe('buses');
    expect(pluralize('fox')).toBe('foxes');
  });

  it('addIng drops a silent e and doubles a CVC stem', () => {
    expect(addIng('make')).toBe('making');
    expect(addIng('see')).toBe('seeing');
    expect(addIng('run')).toBe('running');
    expect(addIng('stop')).toBe('stopping');
    expect(addIng('mean')).toBe('meaning');
  });

  it('addEd doubles CVC stems and converts -y', () => {
    expect(addEd('stop')).toBe('stopped');
    expect(addEd('walk')).toBe('walked');
    expect(addEd('study')).toBe('studied');
    expect(addEd('make')).toBe('maked');
    expect(addEd('rate')).toBe('rated');
  });
});

describe('wordFamily', () => {
  it('returns the word first, then the root and regular inflections', () => {
    expect(wordFamily('running')).toEqual(['running', 'run', 'runs', 'runned']);
    expect(wordFamily('walked')).toEqual(['walked', 'walk', 'walks', 'walking']);
  });

  it('deduplicates case-insensitively', () => {
    expect(wordFamily('run')).not.toContain('run,');
    expect(new Set(wordFamily('run').map((chip) => chip.toLowerCase())).size).toBe(
      wordFamily('run').length,
    );
  });

  it('omits inflections when the root ends in a bare vowel', () => {
    expect(wordFamily('information')).toEqual(['information', 'informa']);
  });

  it('returns an empty list for blank input', () => {
    expect(wordFamily('')).toEqual([]);
    expect(wordFamily('   ')).toEqual([]);
  });
});
