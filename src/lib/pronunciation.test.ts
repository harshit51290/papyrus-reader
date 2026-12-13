import { describe, expect, it } from 'vitest';
import {
  accentIpa,
  areHomophones,
  hasStressMarkers,
  homophoneGroups,
  homophoneKey,
  ipaAtoms,
  syllabify,
  syllableDots,
  stressIndex,
} from '@/lib/pronunciation';
import type { Definition } from '@/lib/dictionary';

describe('ipaAtoms', () => {
  it('keeps combining marks attached to their base', () => {
    const atoms = ipaAtoms('n̩'); // syllabic n
    expect(atoms).toHaveLength(1);
    expect(atoms[0].kind).toBe('syllabic-consonant');
  });

  it('marks stress and syllable dots as their own kinds', () => {
    const atoms = ipaAtoms('ˈæ.ɪ');
    expect(atoms.map((a) => a.kind)).toEqual(['primary', 'vowel', 'dot', 'vowel']);
  });
});

describe('syllabify', () => {
  it('splits V.CV before the single consonant (maximal onset)', () => {
    // ɛ | l ɪ | f ə n t   →   ɛ·lɪ·fənt
    expect(syllabify('ˈɛlɪfənt').map((s) => s.text)).toEqual(['ˈɛ', 'lɪ', 'fənt']);
  });

  it('keeps a valid two-consonant onset with the following vowel', () => {
    // 'street' /stɹiːt/: 'str' is the valid onset
    expect(syllabify('ˈstɹiːt').map((s) => s.text)).toEqual(['ˈstɹiːt']);
  });

  it('splits an invalid two-consonant run between the consonants', () => {
    // 'public' style: /pʌb.lɪk/ → run 'bl'? 'bl' is a valid onset, so /pʌ.blɪk/
    // Use an invalid pair instead: /sɪg.nɪ/ → 'gn' is not a valid onset → sɪg·nɪ
    expect(syllabify('ˈsɪgnɪ').map((s) => s.text)).toEqual(['ˈsɪg', 'nɪ']);
  });

  it('carries the stress mark onto its syllable', () => {
    const syllables = syllabify('ˌkɒnsɛpˈtɪʃən');
    expect(syllables[0]).toEqual({ text: 'ˌkɒn', stress: 'secondary' });
    expect(syllables[1]).toEqual({ text: 'sɛp', stress: null });
    const primary = syllables.find((s) => s.stress === 'primary');
    expect(primary?.text).toBe('ˈtɪ');
  });

  it('treats a diphthong sequence as one nucleus', () => {
    // A vowel run with no consonant between its atoms is one nucleus.
    expect(syllabify('feɪs').map((s) => s.text)).toEqual(['feɪs']);
    // 'present' is two syllables: pre-SENT, split before the onset z.
    expect(syllabify('pɹɪˈzɛnt').map((s) => s.text)).toEqual(['pɹɪ', 'ˈzɛnt']);
  });

  it('returns the trimmed input when there are no nuclei', () => {
    expect(syllabify('-').map((s) => s.text)).toEqual(['-']);
    expect(syllabify('   ')).toEqual([]);
  });

  it('syllabic consonants count as nuclei', () => {
    // 'bottle' /ˈbɒtl̩/: maximal onset puts the t with the syllabic l
    expect(syllabify('ˈbɒtl̩').map((s) => s.text)).toEqual(['ˈbɒ', 'tl̩']);
  });
});

describe('syllableDots', () => {
  it('joins syllables with a middle dot', () => {
    expect(syllableDots('ˈɛlɪfənt')).toBe('ˈɛ·lɪ·fənt');
  });

  it('returns unsplittable input unchanged', () => {
    expect(syllableDots('ˈbɒtl̩')).toBe('ˈbɒ·tl̩');
    expect(syllableDots('-')).toBe('-');
    expect(syllableDots('')).toBe('');
  });
});

describe('stressIndex', () => {
  it('reports the 1-based index of the primary-stressed syllable', () => {
    expect(stressIndex('ˈɛlɪfənt')).toBe(1);
    expect(stressIndex('pɹɪˈzɛnt')).toBe(2);
    expect(stressIndex('kənˈsɛpt')).toBe(2);
  });

  it('reports 0 when the pack ships no primary marker', () => {
    expect(stressIndex('ɛlɪfənt')).toBe(0);
    expect(stressIndex('')).toBe(0);
  });

  it('tracks secondary-only words as unstressed-for-primary purposes', () => {
    expect(stressIndex('ˌsʌmbɒdi')).toBe(0);
  });

  it('hasStressMarkers tells markers apart from silence', () => {
    expect(hasStressMarkers('ˌaˈb')).toBe(true);
    expect(hasStressMarkers('abc')).toBe(false);
  });
});

describe('accentIpa', () => {
  it('renders the GB goat and lot vowels for en-us', () => {
    expect(accentIpa('ˈɡəʊt', 'en-us')).toBe('ˈɡoʊt');
    expect(accentIpa('ˈlɒt', 'en-us')).toBe('ˈlɑt');
    expect(accentIpa('ˈfɑːðə', 'en-us')).toBe('ˈfɑðə');
  });

  it('renders the US goat vowel for en-gb', () => {
    expect(accentIpa('ˈɡoʊt', 'en-gb')).toBe('ˈɡəʊt');
  });

  it('leaves everything else byte-identical', () => {
    expect(accentIpa('ˈsiː', 'en-us')).toBe('ˈsiː');
    expect(accentIpa('ˈθɪŋ', 'en-gb')).toBe('ˈθɪŋ');
  });
});

describe('homophoneKey', () => {
  it('ignores stress, dots, brackets and tie bars', () => {
    expect(homophoneKey('siː')).toBe('siː');
    expect(homophoneKey('ˈsiː')).toBe('siː');
    expect(homophoneKey('/ˈsiː/')).toBe('siː');
    expect(homophoneKey('/ˈsɛəɹə/')).toBe('sɛəɹə');
    expect(homophoneKey('t͡ʃeɪn')).toBe('tʃeɪn');
  });

  it('separates words that genuinely differ', () => {
    expect(homophoneKey('siː')).not.toBe(homophoneKey('sɪt'));
  });

  it('rejects empty keys for homophone equality', () => {
    expect(areHomophones('', '')).toBe(false);
    expect(areHomophones('ˈsiː', 'siː')).toBe(true);
  });
});

function definition(ipa: string): Definition {
  return {
    entry: {
      id: 'e',
      pack_id: 'p',
      headword: 'w',
      lemma: 'w',
      pos: '',
      ipa,
      phonetic: '',
      audio_key: '',
      syllables: 0,
      stress_index: 0,
      frequency_rank: 0,
      homograph: 0,
    },
    senses: [],
  };
}

describe('homophoneGroups', () => {
  it('groups entries that share a pronunciation key', () => {
    const groups = homophoneGroups([definition('siː'), definition('ˈsiː'), definition('sɪt')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].definitions).toHaveLength(2);
  });

  it('skips entries with empty IPA and returns none when nothing matches', () => {
    expect(homophoneGroups([definition(''), definition('sɪt')])).toHaveLength(0);
  });
});
