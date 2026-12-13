import { describe, expect, it } from 'vitest';
import {
  ANKI_TSV_HEADER,
  CARD_KINDS,
  FREQUENCY_COMMON_MAX_RANK,
  FREQUENCY_UNCOMMON_MAX_RANK,
  MATURE_INTERVAL_DAYS,
  SAVED_WORD_FILTERS,
  crosswordMatch,
  dueCardsNow,
  frequencyBucket,
  fromAnkiTsv,
  groupSavedWordsByDocument,
  isCardKind,
  isSavedWordFilter,
  makeCloze,
  masteryLabel,
  normaliseHeadword,
  parseRelationList,
  relationPreview,
  renderCloze,
  senseNumbers,
  toAnkiTsv,
  wildcardMatch,
  type Card,
  type Definition,
  type DictionaryEntry,
  type DictionarySense,
  type SavedWord,
} from '@/lib/dictionary';

/** The dictionary domain: wire shapes, transformations, and the IPC guards. */

// ---------------------------------------------------------------------------
// Factories — every field filled so a test only states what it cares about.
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<DictionaryEntry> = {}): DictionaryEntry {
  return {
    id: 'entry-1',
    pack_id: 'pack-1',
    headword: 'present',
    lemma: 'present',
    pos: 'noun',
    ipa: '',
    phonetic: '',
    audio_key: '',
    syllables: 0,
    stress_index: 0,
    frequency_rank: 0,
    homograph: 0,
    ...overrides,
  };
}

function makeSense(overrides: Partial<DictionarySense> = {}): DictionarySense {
  return {
    id: 'sense-1',
    entry_id: 'entry-1',
    sense_index: 1,
    pos: '',
    gloss: '',
    examples: '',
    synonyms: '',
    antonyms: '',
    hypernyms: '',
    hyponyms: '',
    labels: '',
    etymology: '',
    ...overrides,
  };
}

function makeDefinition(entry: DictionaryEntry, senses: DictionarySense[]): Definition {
  return { entry, senses };
}

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    deck_id: 'deck-1',
    saved_word_id: '',
    front: 'front',
    back: 'back',
    kind: 'basic',
    audio_key: '',
    image_ref: '',
    tags: '',
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    lapses: 0,
    due_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    suspended: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeWord(overrides: Partial<SavedWord> = {}): SavedWord {
  return {
    id: 'word-1',
    headword: 'word',
    lemma: 'word',
    language: 'en',
    context: '',
    document_id: '',
    page_number: 0,
    note: '',
    starred: false,
    created_at: '2026-01-01T00:00:00',
    last_reviewed_at: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

describe('isCardKind', () => {
  it('accepts the three kinds the scheduler branches on', () => {
    expect(isCardKind('basic')).toBe(true);
    expect(isCardKind('cloze')).toBe(true);
    expect(isCardKind('image_occlusion')).toBe(true);
  });

  it('rejects a near-miss string rather than coercing it', () => {
    // Serde writes these snake_case; anything else reached us malformed, and
    // defaulting to 'basic' would render a cloze card with the answer showing.
    expect(isCardKind('Basic')).toBe(false);
    expect(isCardKind('image-occlusion')).toBe(false);
    expect(isCardKind('image_occlusion ')).toBe(false);
    expect(isCardKind('')).toBe(false);
  });

  it('rejects a non-string', () => {
    expect(isCardKind(null)).toBe(false);
    expect(isCardKind(undefined)).toBe(false);
    expect(isCardKind(0)).toBe(false);
    expect(isCardKind({})).toBe(false);
    expect(isCardKind(['basic'])).toBe(false);
  });

  it('lists exactly the kinds the Rust enum serialises', () => {
    expect(CARD_KINDS).toEqual(['basic', 'cloze', 'image_occlusion']);
  });
});

describe('isSavedWordFilter', () => {
  it('accepts the four filters', () => {
    expect(isSavedWordFilter('all')).toBe(true);
    expect(isSavedWordFilter('starred')).toBe(true);
    expect(isSavedWordFilter('document')).toBe(true);
    expect(isSavedWordFilter('unreviewed')).toBe(true);
  });

  it('rejects a near-miss string rather than falling back to all', () => {
    // A filter silently replaced by 'all' shows the reader a list they did
    // not ask for.
    expect(isSavedWordFilter('All')).toBe(false);
    expect(isSavedWordFilter('un-reviewed')).toBe(false);
    expect(isSavedWordFilter('')).toBe(false);
  });

  it('rejects a non-string', () => {
    expect(isSavedWordFilter(null)).toBe(false);
    expect(isSavedWordFilter(1)).toBe(false);
    expect(isSavedWordFilter({})).toBe(false);
  });

  it('lists exactly the four variants', () => {
    expect(SAVED_WORD_FILTERS).toEqual(['all', 'starred', 'document', 'unreviewed']);
  });
});

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

describe('normaliseHeadword', () => {
  it('trims surrounding whitespace', () => {
    expect(normaliseHeadword('  word  ')).toBe('word');
  });

  it('strips wrapping quotes', () => {
    expect(normaliseHeadword('"word"')).toBe('word');
    expect(normaliseHeadword('\u201cword\u201d')).toBe('word');
    expect(normaliseHeadword('«word»')).toBe('word');
    expect(normaliseHeadword('\'"word"\'')).toBe('word');
  });

  it('strips wrapping brackets and sentence punctuation', () => {
    expect(normaliseHeadword('(word)')).toBe('word');
    expect(normaliseHeadword('[word]')).toBe('word');
    expect(normaliseHeadword('word.')).toBe('word');
    expect(normaliseHeadword('word?!')).toBe('word');
  });

  it('strips a trailing English possessive', () => {
    expect(normaliseHeadword('dog\u2019s')).toBe('dog');
    expect(normaliseHeadword("dog's")).toBe('dog');
    expect(normaliseHeadword('"dog\u2019s"')).toBe('dog');
    // The apostrophe-only possessive unwraps too, since the apostrophe is a
    // wrapping character at the end.
    expect(normaliseHeadword("dogs'")).toBe('dogs');
  });

  it('leaves inner apostrophes alone', () => {
    expect(normaliseHeadword("don't")).toBe("don't");
    expect(normaliseHeadword("o'clock")).toBe("o'clock");
  });

  it('is a no-op on an empty or whitespace-only input', () => {
    expect(normaliseHeadword('')).toBe('');
    expect(normaliseHeadword('   ')).toBe('');
    expect(normaliseHeadword('""')).toBe('');
  });

  it('leaves CJK headwords intact', () => {
    // No CJK character is a wrapping character; only the punctuation around
    // one is stripped.
    expect(normaliseHeadword('\u8bcd\u6c47')).toBe('\u8bcd\u6c47');
    expect(normaliseHeadword('\u300c\u8bcd\u6c47\u300d')).toBe('\u8bcd\u6c47');
    expect(normaliseHeadword('\u8bcd\u6c47\u3002')).toBe('\u8bcd\u6c47');
  });

  it('preserves the case the reader selected', () => {
    expect(normaliseHeadword('Word')).toBe('Word');
  });
});

// ---------------------------------------------------------------------------
// Sense numbering
// ---------------------------------------------------------------------------

describe('senseNumbers', () => {
  it('numbers a homograph per part of speech, each starting at 1', () => {
    // "present" comes back as a noun and a participle. The reader must see
    // 1-2-3 under "noun" and 1-2 under "participle" — not one run of five,
    // and not two runs that each restart from the wrong place.
    const noun = makeEntry({ id: 'e1', pos: 'noun' });
    const participle = makeEntry({ id: 'e2', pos: 'participle' });
    const groups = senseNumbers([
      makeDefinition(noun, [
        makeSense({ id: 's1', pos: 'noun', gloss: 'the present time' }),
        makeSense({ id: 's2', pos: 'noun', gloss: 'a gift' }),
        makeSense({ id: 's3', pos: 'noun', gloss: 'the grammatical tense' }),
      ]),
      makeDefinition(participle, [
        makeSense({ id: 's4', pos: 'participle', gloss: 'to be here' }),
        makeSense({ id: 's5', pos: 'participle', gloss: 'to offer' }),
      ]),
    ]);

    expect(groups).toEqual([
      {
        pos: 'noun',
        senses: [
          { index: 1, gloss: 'the present time' },
          { index: 2, gloss: 'a gift' },
          { index: 3, gloss: 'the grammatical tense' },
        ],
      },
      {
        pos: 'participle',
        senses: [
          { index: 1, gloss: 'to be here' },
          { index: 2, gloss: 'to offer' },
        ],
      },
    ]);
  });

  it('continues one run when two entries share a part of speech', () => {
    // WordNet splits "bank" into a finance sense and a river sense, both
    // nouns. Their numbering is continuous per part of speech, not per entry.
    const bank1 = makeEntry({ id: 'e1', pos: 'noun' });
    const bank2 = makeEntry({ id: 'e2', pos: 'noun' });
    const groups = senseNumbers([
      makeDefinition(bank1, [
        makeSense({ id: 's1', pos: 'noun', gloss: 'a financial institution' }),
        makeSense({ id: 's2', pos: 'noun', gloss: 'the sloping land beside water' }),
      ]),
      makeDefinition(bank2, [makeSense({ id: 's3', pos: 'noun', gloss: 'a flight maneuver' })]),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].senses.map((s) => s.index)).toEqual([1, 2, 3]);
  });

  it('keeps display order when a part of speech returns in a later entry', () => {
    const noun = makeEntry({ id: 'e1', pos: 'noun' });
    const verb = makeEntry({ id: 'e2', pos: 'verb' });
    const nounAgain = makeEntry({ id: 'e3', pos: 'noun' });
    const groups = senseNumbers([
      makeDefinition(noun, [makeSense({ id: 's1', pos: 'noun', gloss: 'first noun' })]),
      makeDefinition(verb, [makeSense({ id: 's2', pos: 'verb', gloss: 'the verb' })]),
      makeDefinition(nounAgain, [makeSense({ id: 's3', pos: 'noun', gloss: 'second noun' })]),
    ]);

    expect(groups.map((g) => g.pos)).toEqual(['noun', 'verb', 'noun']);
    // The third group's numbering continues the part of speech's run rather
    // than restarting, because the run is per part of speech, not per group.
    expect(groups[2].senses).toEqual([{ index: 2, gloss: 'second noun' }]);
  });

  it('falls back to the entry part of speech when the sense has none', () => {
    // A merged pack leaves entry.pos empty OR sense.pos empty; a pack that
    // labels only one of the two still gets a heading.
    const groups = senseNumbers([
      makeDefinition(makeEntry({ pos: 'adjective' }), [makeSense({ gloss: 'clear' })]),
    ]);

    expect(groups).toEqual([{ pos: 'adjective', senses: [{ index: 1, gloss: 'clear' }] }]);
  });

  it('returns nothing for an empty lookup', () => {
    expect(senseNumbers([])).toEqual([]);
    expect(senseNumbers([makeDefinition(makeEntry(), [])])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Frequency
// ---------------------------------------------------------------------------

describe('frequencyBucket', () => {
  it('reports rank 0 as unknown, not rare', () => {
    // "Unknown" means the pack ships no frequency data. Calling it "rare"
    // would warn the reader off an ordinary word.
    expect(frequencyBucket(0)).toBe('unknown');
  });

  it('treats a negative rank as unknown too', () => {
    // The Rust column is an i64; a negative rank is broken data, not a
    // frequency statement.
    expect(frequencyBucket(-1)).toBe('unknown');
  });

  it('bands the ranks at the named thresholds', () => {
    expect(frequencyBucket(1)).toBe('common');
    expect(frequencyBucket(FREQUENCY_COMMON_MAX_RANK)).toBe('common');
    expect(frequencyBucket(FREQUENCY_COMMON_MAX_RANK + 1)).toBe('uncommon');
    expect(frequencyBucket(FREQUENCY_UNCOMMON_MAX_RANK)).toBe('uncommon');
    expect(frequencyBucket(FREQUENCY_UNCOMMON_MAX_RANK + 1)).toBe('rare');
  });
});

// ---------------------------------------------------------------------------
// Relation lists
// ---------------------------------------------------------------------------

describe('parseRelationList', () => {
  it('returns an empty list for blank input', () => {
    expect(parseRelationList('')).toEqual([]);
    expect(parseRelationList('   ')).toEqual([]);
    expect(parseRelationList('\n\n  \n')).toEqual([]);
  });

  it('splits on newlines and trims each term', () => {
    expect(parseRelationList('apple\npear')).toEqual(['apple', 'pear']);
    expect(parseRelationList('  apple  \n  pear  ')).toEqual(['apple', 'pear']);
    expect(parseRelationList('apple\r\npear')).toEqual(['apple', 'pear']);
  });

  it('collapses case-insensitive duplicates, keeping first-seen order', () => {
    expect(parseRelationList('apple\nApple\nAPPLE\npear\napple')).toEqual(['apple', 'pear']);
  });

  it('keeps the first-seen spelling of a duplicate', () => {
    expect(parseRelationList('Apple\napple')).toEqual(['Apple']);
  });
});

describe('relationPreview', () => {
  it('shows the first N and counts the rest', () => {
    expect(relationPreview(['a', 'b', 'c'], 2)).toEqual({ shown: ['a', 'b'], hiddenCount: 1 });
  });

  it('hides nothing when the limit covers the list', () => {
    expect(relationPreview(['a', 'b'], 5)).toEqual({ shown: ['a', 'b'], hiddenCount: 0 });
    expect(relationPreview([], 5)).toEqual({ shown: [], hiddenCount: 0 });
  });

  it('hides everything for a non-positive limit', () => {
    expect(relationPreview(['a', 'b'], 0)).toEqual({ shown: [], hiddenCount: 2 });
  });
});

// ---------------------------------------------------------------------------
// Cloze
// ---------------------------------------------------------------------------

describe('renderCloze', () => {
  it('returns one text segment for a prompt with no markers', () => {
    expect(renderCloze('the cat sat')).toEqual([{ kind: 'text', value: 'the cat sat' }]);
  });

  it('splits a single marker into text, blank, text', () => {
    expect(renderCloze('the {{c1::cat}} sat')).toEqual([
      { kind: 'text', value: 'the ' },
      { kind: 'blank', value: 'cat' },
      { kind: 'text', value: ' sat' },
    ]);
  });

  it('splits two markers into two blanks with the joiner between them', () => {
    expect(renderCloze('{{c1::a}} and {{c2::b}}')).toEqual([
      { kind: 'blank', value: 'a' },
      { kind: 'text', value: ' and ' },
      { kind: 'blank', value: 'b' },
    ]);
  });

  it('reads a marker numbered 9', () => {
    expect(renderCloze('the {{c9::ninth}} word')).toEqual([
      { kind: 'text', value: 'the ' },
      { kind: 'blank', value: 'ninth' },
      { kind: 'text', value: ' word' },
    ]);
  });

  it('treats nested markers as ONE blank, not two', () => {
    // The outer blank spans the inner marker; splitting at the inner close
    // would leave ` c}}` as stray text and invent a second blank.
    expect(renderCloze('{{c1::a {{c2::b}} c}}')).toEqual([
      { kind: 'blank', value: 'a {{c2::b}} c' },
    ]);
  });

  it('emits no empty text segments between adjacent markers', () => {
    expect(renderCloze('{{c1::a}}{{c2::b}}')).toEqual([
      { kind: 'blank', value: 'a' },
      { kind: 'blank', value: 'b' },
    ]);
  });

  it('keeps an unterminated marker verbatim as text', () => {
    expect(renderCloze('{{c1::oops')).toEqual([{ kind: 'text', value: '{{c1::oops' }]);
  });
});

describe('makeCloze', () => {
  it('blanks the word at each index, numbered by its position', () => {
    expect(makeCloze('a b c', [2])).toBe('a {{c2::b}} c');
    expect(makeCloze('a b c', [1, 3])).toBe('{{c1::a}} b {{c3::c}}');
  });

  it('skips an out-of-range index and keeps the prompt valid', () => {
    // Position 9 does not exist in a three-word sentence; the word stays
    // plain and exactly one well-formed marker remains.
    expect(makeCloze('a b c', [1, 9])).toBe('{{c1::a}} b c');
  });

  it('skips zero, negative and fractional indices', () => {
    expect(makeCloze('a b c', [0])).toBe('a b c');
    expect(makeCloze('a b c', [-2])).toBe('a b c');
    expect(makeCloze('a b c', [1.5])).toBe('a b c');
  });

  it('counts words over whitespace runs, not raw characters', () => {
    expect(makeCloze('  the   cat  sat ', [2])).toBe('the {{c2::cat}} sat');
  });

  it('returns an empty prompt for empty text', () => {
    expect(makeCloze('', [1])).toBe('');
    expect(makeCloze('   ', [1])).toBe('');
  });
});

// ---------------------------------------------------------------------------
// Anki interchange
// ---------------------------------------------------------------------------

describe('toAnkiTsv / fromAnkiTsv', () => {
  it('starts the export with the column header', () => {
    const { tsv } = toAnkiTsv([makeCard()]);
    expect(tsv.split('\n')[0]).toBe(ANKI_TSV_HEADER);
    expect(ANKI_TSV_HEADER).toBe('front\tback\ttags');
  });

  it('round-trips a card whose back contains a newline AND a tab', () => {
    // The Anki rule: a newline or tab inside a field is escaped, or it would
    // split the row. The export must keep this card on ONE physical line.
    const card = makeCard({
      id: 'c1',
      front: 'ubiquitous',
      back: 'present everywhere\tincluding here\nand on a second line',
      tags: 'vocab en',
    });

    const exported = toAnkiTsv([card]);
    expect(exported.skipped).toBe(0);
    expect(exported.tsv.split('\n')).toHaveLength(2);

    const imported = fromAnkiTsv(exported.tsv);
    expect(imported.skipped).toBe(0);
    expect(imported.cards).toEqual([
      {
        front: 'ubiquitous',
        back: 'present everywhere\tincluding here\nand on a second line',
        tags: 'vocab en',
      },
    ]);
  });

  it('round-trips a backslash in a field', () => {
    const card = makeCard({ front: 'path', back: 'C:\\new\\notes' });
    const { tsv } = toAnkiTsv([card]);
    const imported = fromAnkiTsv(tsv);
    expect(imported.cards).toEqual([{ front: 'path', back: 'C:\\new\\notes', tags: '' }]);
  });

  it('skips and counts a card with an empty back or front', () => {
    const exported = toAnkiTsv([
      makeCard({ id: 'c1', back: '' }),
      makeCard({ id: 'c2', front: '   ' }),
      makeCard({ id: 'c3', front: 'kept', back: 'kept' }),
    ]);

    expect(exported.skipped).toBe(2);
    expect(exported.tsv.split('\n')).toHaveLength(2);
    expect(fromAnkiTsv(exported.tsv).cards.map((c) => c.front)).toEqual(['kept']);
  });

  it('skips and counts malformed rows on import instead of throwing', () => {
    const tsv = [
      ANKI_TSV_HEADER,
      'one\tfield\twith\ttoo\tmany\tcolumns',
      'no-tabs-here',
      '\ttab in front',
      'good\tcard',
    ].join('\n');

    const imported = fromAnkiTsv(tsv);
    expect(imported.cards).toEqual([{ front: 'good', back: 'card', tags: '' }]);
    expect(imported.skipped).toBe(3);
  });

  it('ignores blank lines without counting them as skips', () => {
    const tsv = [ANKI_TSV_HEADER, '', 'front\tback', '', ''].join('\n');
    const imported = fromAnkiTsv(tsv);
    expect(imported.cards).toEqual([{ front: 'front', back: 'back', tags: '' }]);
    expect(imported.skipped).toBe(0);
  });

  it('accepts a two-column row without inventing tags', () => {
    const imported = fromAnkiTsv('front\tback');
    expect(imported.cards).toEqual([{ front: 'front', back: 'back', tags: '' }]);
  });
});

// ---------------------------------------------------------------------------
// Wildcards
// ---------------------------------------------------------------------------

describe('wildcardMatch', () => {
  it('matches ? against exactly one character', () => {
    expect(wildcardMatch('d?ck', 'duck')).toBe(true);
    expect(wildcardMatch('d?ck', 'dock')).toBe(true);
    expect(wildcardMatch('??', 'ab')).toBe(true);
    expect(wildcardMatch('??', 'a')).toBe(false);
    expect(wildcardMatch('d?ck', 'dk')).toBe(false);
  });

  it('matches * against any run, including none', () => {
    expect(wildcardMatch('ca*', 'cat')).toBe(true);
    expect(wildcardMatch('ca*', 'carrot')).toBe(true);
    expect(wildcardMatch('*ack', 'black')).toBe(true);
    expect(wildcardMatch('*', '')).toBe(true);
    expect(wildcardMatch('*', 'anything')).toBe(true);
    expect(wildcardMatch('ca*', 'dog')).toBe(false);
    expect(wildcardMatch('cat', 'cats')).toBe(false);
  });

  it('matches case-insensitively', () => {
    expect(wildcardMatch('D?CK', 'duck')).toBe(true);
    expect(wildcardMatch('d?ck', 'DUCK')).toBe(true);
  });

  it('treats regex metacharacters in the pattern as literals, without throwing', () => {
    // A reader pastes `d?ck (` from a parenthetical, or `2+2=` from an
    // exercise. `new RegExp` would throw on the first and silently
    // reinterpret the second.
    expect(wildcardMatch('d?ck (', 'dock (')).toBe(true);
    expect(wildcardMatch('d?ck (', 'dck (')).toBe(false);
    expect(wildcardMatch('(a)', '(a)')).toBe(true);
    expect(wildcardMatch('a(b', 'a(b')).toBe(true);
    expect(wildcardMatch('[a]', '[a]')).toBe(true);
    expect(wildcardMatch('2+2=', '2+2=')).toBe(true);
    expect(wildcardMatch('a{2}', 'a{2}')).toBe(true);
    // `.` is a literal here and `*` still runs — proving the pattern never
    // reached a regex engine.
    expect(wildcardMatch('.*', '.xyz')).toBe(true);
    expect(wildcardMatch('.*', 'xyz')).toBe(false);
  });
});

describe('crosswordMatch', () => {
  it('consumes exactly one character per ?', () => {
    expect(crosswordMatch('d?ck', 'duck')).toBe(true);
    expect(crosswordMatch('d?ck', 'dock')).toBe(true);
    expect(crosswordMatch('??ck', 'duck')).toBe(true);
  });

  it('fails on a length mismatch', () => {
    expect(crosswordMatch('d?ck', 'dk')).toBe(false);
    expect(crosswordMatch('d?ck', 'docks')).toBe(false);
    expect(crosswordMatch('?', '')).toBe(false);
  });

  it('differs from wildcardMatch only where * would run past one cell', () => {
    // The free-form search treats * as a run; the grid solver's length rule
    // pins every cell, so "coming" is five cells and does not fit *ing.
    expect(wildcardMatch('*ing', 'coming')).toBe(true);
    expect(crosswordMatch('*ing', 'coming')).toBe(false);
    // But a single cell under the * still matches.
    expect(crosswordMatch('d*ck', 'duck')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

describe('groupSavedWordsByDocument', () => {
  it('groups words under their document id, preserving input order', () => {
    const a1 = makeWord({ id: 'w1', document_id: 'doc-a' });
    const a2 = makeWord({ id: 'w2', document_id: 'doc-a' });
    const b1 = makeWord({ id: 'w3', document_id: 'doc-b' });

    const groups = groupSavedWordsByDocument([a1, b1, a2]);
    expect(groups).toHaveLength(2);
    expect(groups[0].documentId).toBe('doc-a');
    expect(groups[0].words.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(groups[1].documentId).toBe('doc-b');
  });

  it('sorts the unfiled group LAST, not first', () => {
    // The empty string precedes every id in a plain sort, which would bury
    // memory-saved words at the top under a blank heading.
    const unfiled = makeWord({ id: 'w0', document_id: '' });
    const b = makeWord({ id: 'w1', document_id: 'doc-b' });
    const a = makeWord({ id: 'w2', document_id: 'doc-a' });

    const groups = groupSavedWordsByDocument([unfiled, b, a]);
    expect(groups.map((g) => g.documentId)).toEqual(['doc-a', 'doc-b', '']);
  });

  it('carries the document id as the title and nothing for unfiled words', () => {
    // SavedWord rows carry no title (losing a document must not delete the
    // word), so the id doubles as the heading until the panel joins the
    // library's real title.
    const groups = groupSavedWordsByDocument([
      makeWord({ id: 'w1', document_id: 'doc-a' }),
      makeWord({ id: 'w2', document_id: '' }),
    ]);
    expect(groups.map((g) => g.title)).toEqual(['doc-a', '']);
  });
});

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

describe('dueCardsNow', () => {
  const now = new Date('2026-06-15T12:00:00Z');

  it('includes a card due now and one due in the past', () => {
    const past = makeCard({ id: 'a', due_at: '2026-06-15T11:59:59Z' });
    const dueNow = makeCard({ id: 'b', due_at: '2026-06-15T12:00:00Z' });
    const future = makeCard({ id: 'c', due_at: '2026-06-15T12:00:01Z' });

    const due = dueCardsNow([future, dueNow, past], now);
    expect(due.map((card) => card.id)).toEqual(['a', 'b']);
  });

  it('excludes a suspended card even when it is overdue', () => {
    const suspended = makeCard({ id: 'a', due_at: '2026-06-14T00:00:00Z', suspended: true });
    expect(dueCardsNow([suspended], now)).toEqual([]);
  });

  it('orders by due_at, breaking ties by id for a total order', () => {
    // Same-second dues must not reshuffle between renders.
    const later = makeCard({ id: 'z', due_at: '2026-06-15T09:00:00Z' });
    const tieA = makeCard({ id: 'a', due_at: '2026-06-15T08:00:00Z' });
    const tieB = makeCard({ id: 'b', due_at: '2026-06-15T08:00:00Z' });

    const due = dueCardsNow([later, tieB, tieA], now);
    expect(due.map((card) => card.id)).toEqual(['a', 'b', 'z']);
  });
});

describe('masteryLabel', () => {
  it('calls a never-reviewed card new, whatever its interval says', () => {
    // last_reviewed_at === null is the "never reviewed" signal; a lapsed
    // card with a reset interval must not be misfiled as new the other way.
    expect(masteryLabel(makeCard({ last_reviewed_at: null, interval_days: 30 }))).toBe('new');
  });

  it('calls a reviewed card under 21 days learning', () => {
    expect(
      masteryLabel(makeCard({ last_reviewed_at: '2026-06-01T00:00:00Z', interval_days: 20.9 })),
    ).toBe('learning');
  });

  it('calls a reviewed card at 21 days mature', () => {
    expect(
      masteryLabel(makeCard({ last_reviewed_at: '2026-06-01T00:00:00Z', interval_days: 21 })),
    ).toBe('mature');
    expect(
      masteryLabel(makeCard({ last_reviewed_at: '2026-06-01T00:00:00Z', interval_days: 120 })),
    ).toBe('mature');
    expect(MATURE_INTERVAL_DAYS).toBe(21);
  });
});
