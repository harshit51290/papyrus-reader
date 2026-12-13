/**
 * The search surface's pure logic.
 *
 * The query builder, the ordering, the snippet splitting and the CSV are
 * plain functions over plain data, so they are tested here rather than
 * through a component: the assertions are on what a reader gets, not on
 * which helper produced it.
 */

import { describe, expect, it } from 'vitest';
import {
  buildQuery,
  DEFAULT_SEARCH_OPTIONS,
  formatSnippet,
  highlightTerms,
  isTextHit,
  resultOrder,
  toCsv,
  type SearchOptions,
  type SearchResultHit,
} from '@/lib/search';

function options(overrides: Partial<SearchOptions> = {}): SearchOptions {
  return { ...DEFAULT_SEARCH_OPTIONS, ...overrides };
}

/** A text hit, so a test only states the fields it cares about. */
function textHit(overrides: Partial<Extract<SearchResultHit, { kind: 'text' }>> = {}) {
  return {
    kind: 'text',
    document_id: 'doc-1',
    page_number: 1,
    snippet: 'a snippet',
    rank: -1,
    source: 'text',
    record_id: null,
    ...overrides,
  } as SearchResultHit;
}

/** A metadata hit. */
function metadataHit(overrides: Partial<Extract<SearchResultHit, { kind: 'metadata' }>> = {}) {
  return {
    kind: 'metadata',
    document_id: 'doc-1',
    field: 'title',
    snippet: 'a title',
    score: 0.5,
    ...overrides,
  } as SearchResultHit;
}

describe('buildQuery', () => {
  it('is empty for a blank query', () => {
    expect(buildQuery('   ', options())).toBe('');
  });

  it('leaves a plain query as it was typed', () => {
    expect(buildQuery('  dune  ', options())).toBe('dune');
  });

  it('leaves the operators and the parentheses alone', () => {
    expect(buildQuery('cat AND (dog OR bird)', options())).toBe('cat AND (dog OR bird)');
  });

  it('quotes each word of a whole-word search', () => {
    expect(buildQuery('cat dog', options({ wholeWord: true }))).toBe('"cat" "dog"');
  });

  it('does not quote a word that is already quoted', () => {
    expect(buildQuery('"quick brown"', options({ wholeWord: true }))).toBe('"quick brown"');
  });

  it('leaves a regular expression exactly as it was typed', () => {
    // Quoting a pattern would turn it into a search for the pattern.
    expect(buildQuery('c.t', options({ regex: true, wholeWord: true }))).toBe('c.t');
  });
});

describe('highlightTerms', () => {
  it('is empty for a blank query', () => {
    expect(highlightTerms('   ')).toEqual([]);
  });

  it('is the words of a plain query', () => {
    expect(highlightTerms('the desert planet')).toEqual(['the', 'desert', 'planet']);
  });

  it('leaves the operators out', () => {
    expect(highlightTerms('cat AND dog')).toEqual(['cat', 'dog']);
  });

  it('leaves the parentheses out', () => {
    expect(highlightTerms('cat AND (dog OR bird)')).toEqual(['cat', 'dog', 'bird']);
  });

  it('leaves the proximity markers out', () => {
    expect(highlightTerms('cat NEAR/5 dog')).toEqual(['cat', 'dog']);
  });

  it('leaves the field terms out', () => {
    expect(highlightTerms('author:smith dune')).toEqual(['dune']);
  });

  it('keeps a quoted run as one phrase', () => {
    expect(highlightTerms('"quick brown" fox')).toEqual(['quick brown', 'fox']);
  });
});

describe('resultOrder', () => {
  it('puts the best match first', () => {
    const worse = textHit({ rank: -1, page_number: 1 });
    const better = textHit({ rank: -5, page_number: 2 });
    expect(resultOrder([worse, better], 'relevance')).toEqual([better, worse]);
  });

  it('orders by page when the reader asks for it', () => {
    const late = textHit({ page_number: 9 });
    const early = textHit({ page_number: 2 });
    expect(resultOrder([late, early], 'page')).toEqual([early, late]);
  });

  it('orders by document when the reader asks for it', () => {
    const second = textHit({ document_id: 'doc-2' });
    const first = textHit({ document_id: 'doc-1' });
    expect(resultOrder([second, first], 'document')).toEqual([first, second]);
  });

  it('keeps the text hits ahead of the metadata hits', () => {
    // A bm25 rank and a fuzzy score are not the same unit, so they are never
    // compared with each other.
    const ordered = resultOrder([metadataHit({ score: 1 }), textHit({ rank: -9 })], 'relevance');
    expect(ordered.map((hit) => hit.kind)).toEqual(['text', 'metadata']);
  });

  it('does not change the list it was given', () => {
    const hits = [textHit({ page_number: 3 }), textHit({ page_number: 1 })];
    resultOrder(hits, 'page');
    expect(hits.map((hit) => (isTextHit(hit) ? hit.page_number : 0))).toEqual([3, 1]);
  });
});

describe('formatSnippet', () => {
  it('splits a snippet on its markers', () => {
    const parts = formatSnippet('the <mark>cat</mark> sat', 'cat');
    expect(parts).toEqual([
      { text: 'the ', marked: false },
      { text: 'cat', marked: true },
      { text: ' sat', marked: false },
    ]);
  });

  it('marks the query terms when the snippet has no markers of its own', () => {
    const parts = formatSnippet('the cat sat', 'cat');
    expect(parts).toEqual([
      { text: 'the ', marked: false },
      { text: 'cat', marked: true },
      { text: ' sat', marked: false },
    ]);
  });

  it('folds case when it marks the terms itself', () => {
    const parts = formatSnippet('The Cat sat', 'cat');
    expect(parts.filter((part) => part.marked).map((part) => part.text)).toEqual(['Cat']);
  });

  it('leaves a snippet alone when there is nothing to mark', () => {
    expect(formatSnippet('nothing here', '')).toEqual([{ text: 'nothing here', marked: false }]);
  });
});

describe('toCsv', () => {
  it('joins the cells with commas', () => {
    expect(
      toCsv([
        ['a', 'b'],
        ['c', 'd'],
      ]),
    ).toBe('a,b\nc,d');
  });

  it('quotes a cell with a comma in it', () => {
    expect(toCsv([['Entropy, and the Arrow', 'x']])).toBe('"Entropy, and the Arrow",x');
  });

  it('doubles a quote inside a quoted cell', () => {
    expect(toCsv([['say "hello"']])).toBe('"say ""hello"""');
  });

  it('quotes a cell with a newline in it', () => {
    expect(toCsv([['one\ntwo']])).toBe('"one\ntwo"');
  });

  it('leaves an ordinary cell alone', () => {
    expect(toCsv([['plain', 'also plain']])).toBe('plain,also plain');
  });
});
