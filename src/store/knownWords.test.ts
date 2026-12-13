/**
 * The known-words store (features 435, 436).
 *
 * In-memory by contract; tests pin the Set semantics and the threshold clamp
 * so a future persistence slice cannot quietly change what "my words" means.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useKnownWords } from '@/store/knownWords';

beforeEach(() => {
  useKnownWords.setState({
    myWords: new Set<string>(),
    knownEnabled: true,
    rareEnabled: false,
    rareThresholdRank: 10_000,
    rareTable: null,
  });
});

describe('useKnownWords', () => {
  it('adds and removes words normalised to their match key', () => {
    useKnownWords.getState().addMyWord('Mitochondrion');
    expect(useKnownWords.getState().myWords.has('mitochondrion')).toBe(true);
    useKnownWords.getState().removeMyWord('mitochondrion');
    expect(useKnownWords.getState().myWords.size).toBe(0);
  });

  it('toggleMyWord flips and reports', () => {
    expect(useKnownWords.getState().toggleMyWord('serendipity')).toBe(true);
    expect(useKnownWords.getState().myWords.has('serendipity')).toBe(true);
    expect(useKnownWords.getState().toggleMyWord('serendipity')).toBe(false);
    expect(useKnownWords.getState().myWords.size).toBe(0);
  });

  it('matches possessives against the base word', () => {
    useKnownWords.getState().addMyWord("dog's");
    expect(useKnownWords.getState().myWords.has('dog')).toBe(true);
  });

  it('clamps a nonsensical rare threshold to at least 1', () => {
    useKnownWords.getState().setRareThresholdRank(0);
    expect(useKnownWords.getState().rareThresholdRank).toBe(1);
    useKnownWords.getState().setRareThresholdRank(2500);
    expect(useKnownWords.getState().rareThresholdRank).toBe(2500);
  });

  it('clears the list', () => {
    useKnownWords.getState().addMyWord('alpha');
    useKnownWords.getState().addMyWord('beta');
    useKnownWords.getState().clearMyWords();
    expect(useKnownWords.getState().myWords.size).toBe(0);
  });

  it('starts with rare highlighting off and no table (feature 436)', () => {
    expect(useKnownWords.getState().rareEnabled).toBe(false);
    expect(useKnownWords.getState().rareTable).toBeNull();
  });
});
