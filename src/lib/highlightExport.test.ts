import { describe, expect, it } from 'vitest';
import {
  CITATION_STYLES,
  extractMarginReview,
  formatCitation,
  highlightsDocument,
  liveHighlights,
  quotesFromHighlights,
  surnameOf,
} from '@/lib/highlightExport';
import type { Annotation } from '@/lib/annotations';

/** A fixture highlight with sensible defaults. */
function hl(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: 'a1',
    document_id: 'doc-1',
    page_number: 1,
    annotation_type: 'highlight',
    content: '',
    color: '#facc15',
    selected_text: 'a highlighted passage',
    rects: [{ x: 0, y: 0, w: 0.4, h: 0.02 }],
    tags: [],
    rotation: 0,
    layer: '',
    geometry: { kind: 'none' },
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    deleted_at: null,
    ...overrides,
  };
}

describe('liveHighlights', () => {
  it('keeps only live highlights and highlighters', () => {
    const list = [
      hl({ id: 'keep' }),
      hl({ id: 'gone', deleted_at: '2026-01-01 01:00:00' }),
      hl({ id: 'underline', annotation_type: 'underline' }),
      hl({ id: 'band', annotation_type: 'highlighter' }),
    ];
    expect(liveHighlights(list).map((a) => a.id)).toEqual(['keep', 'band']);
  });
});

describe('extractMarginReview (feature 503)', () => {
  it('groups highlights by page, in page order', () => {
    const review = extractMarginReview([
      hl({ id: 'late', page_number: 9, selected_text: 'late passage' }),
      hl({ id: 'early', page_number: 2, selected_text: 'early passage' }),
    ]);
    expect(review).toContain('## Page 2');
    expect(review).toContain('## Page 9');
    expect(review.indexOf('early passage')).toBeLessThan(review.indexOf('late passage'));
  });

  it('nests the note under its highlight', () => {
    const review = extractMarginReview([
      hl({ id: 'a', content: 'this matters', selected_text: 'the passage' }),
    ]);
    expect(review).toContain('- the passage');
    expect(review).toContain('  - Note: this matters');
  });

  it('omits the note line when the highlight has no note', () => {
    const review = extractMarginReview([hl({ content: '   ' })]);
    expect(review).not.toContain('Note:');
  });

  it('normalises whitespace coming out of a PDF text layer', () => {
    const review = extractMarginReview([
      hl({ selected_text: 'broken\nacross   lines\tand  spaces' }),
    ]);
    expect(review).toContain('- broken across lines and spaces');
    expect(review).not.toContain('\nbroken\n');
  });

  it('is honest about an empty document', () => {
    const review = extractMarginReview([]);
    expect(review).toContain('No highlights to review yet.');
  });

  it('ignores trashed highlights', () => {
    const review = extractMarginReview([
      hl({ id: 'gone', deleted_at: '2026-01-01 01:00:00', selected_text: 'threw away' }),
    ]);
    expect(review).not.toContain('threw away');
    expect(review).toContain('No highlights to review yet.');
  });
});

describe('quotesFromHighlights (feature 505)', () => {
  it('renders one blockquote per highlight with page numbers by default', () => {
    const quotes = quotesFromHighlights([
      hl({ id: 'a', page_number: 3, selected_text: 'first passage' }),
      hl({ id: 'b', page_number: 7, selected_text: 'second passage' }),
    ]);
    expect(quotes).toBe('> first passage (p. 3)\n\n> second passage (p. 7)');
  });

  it('omits the page marker when withPageNumbers is false', () => {
    const quotes = quotesFromHighlights([hl({ selected_text: 'first passage', page_number: 3 })], {
      withPageNumbers: false,
    });
    expect(quotes).toBe('> first passage');
  });

  it('orders quotes by page, then by creation time', () => {
    const quotes = quotesFromHighlights([
      hl({ id: 'b', page_number: 1, selected_text: 'second', created_at: '2026-01-01 00:00:02' }),
      hl({ id: 'a', page_number: 1, selected_text: 'first', created_at: '2026-01-01 00:00:01' }),
    ]);
    expect(quotes.indexOf('first')).toBeLessThan(quotes.indexOf('second'));
  });

  it('normalises whitespace inside the quote', () => {
    const quotes = quotesFromHighlights([hl({ selected_text: 'a\nb   c' })]);
    expect(quotes).toBe('> a b c (p. 1)');
  });

  it('returns an empty string when there is nothing to quote', () => {
    expect(quotesFromHighlights([])).toBe('');
  });
});

describe('highlightsDocument (feature 504)', () => {
  it('wraps the quotes in a standalone document with a title', () => {
    const doc = highlightsDocument([hl({ selected_text: 'the passage', page_number: 4 })], {
      title: 'The Dispossessed',
    });
    expect(doc).toContain('# Highlights — The Dispossessed');
    expect(doc).toContain('## Page 4');
    expect(doc).toContain('> the passage');
    expect(doc).toContain('> — p. 4');
  });

  it('falls back to a bare heading without a title', () => {
    const doc = highlightsDocument([hl({})]);
    expect(doc).toContain('# Highlights\n');
  });

  it('carries the note inside the blockquote', () => {
    const doc = highlightsDocument([hl({ content: 'remember this' })]);
    expect(doc).toContain('> Note: remember this');
  });

  it('is honest about an empty document', () => {
    const doc = highlightsDocument([], { title: 'Empty' });
    expect(doc).toContain('# Highlights — Empty');
    expect(doc).toContain('No highlights yet.');
  });
});

describe('surnameOf (feature 506)', () => {
  it('takes the part before the comma in Family, Given form', () => {
    expect(surnameOf('Le Guin, Ursula K.')).toBe('Le Guin');
  });

  it('takes the last token of Given M. Family form', () => {
    expect(surnameOf('Ursula K. Le Guin')).toBe('Le Guin');
  });

  it('keeps multi-word particles with the surname', () => {
    expect(surnameOf('Johannes van der Waals')).toBe('van der Waals');
  });

  it('takes a single-token author verbatim', () => {
    expect(surnameOf('Plato')).toBe('Plato');
  });

  it('never returns an empty surname', () => {
    expect(surnameOf('   ')).toBe('Unknown');
    expect(surnameOf(', Given')).toBe('Unknown');
  });
});

describe('formatCitation (feature 506)', () => {
  const source = { author: 'Ursula K. Le Guin', year: 1969, page: 12 };

  it('formats APA as surname, year, page', () => {
    expect(formatCitation(source, 'apa')).toBe('(Le Guin, 1969, p. 12)');
  });

  it('formats MLA as surname year, page', () => {
    expect(formatCitation(source, 'mla')).toBe('(Le Guin 1969, p. 12)');
  });

  it('formats Chicago as surname year, page', () => {
    expect(formatCitation(source, 'chicago')).toBe('(Le Guin 1969, 12)');
  });

  it('uses n.d. when the year is missing', () => {
    expect(formatCitation({ ...source, year: null }, 'apa')).toBe('(Le Guin, n.d., p. 12)');
    expect(formatCitation({ ...source, year: '  ' }, 'mla')).toBe('(Le Guin n.d., p. 12)');
  });

  it('omits the page part when there is no page', () => {
    expect(formatCitation({ author: source.author, year: 1969 }, 'apa')).toBe('(Le Guin, 1969)');
    expect(formatCitation({ author: source.author, year: 1969, page: ' ' }, 'mla')).toBe(
      '(Le Guin 1969)',
    );
  });

  it('names an unknown author rather than leaving a hole', () => {
    expect(formatCitation({ author: '', year: 1969, page: 1 }, 'chicago')).toBe(
      '(Unknown 1969, 1)',
    );
  });

  it('accepts roman-numeral and named pages', () => {
    expect(formatCitation({ ...source, page: 'xii' }, 'apa')).toBe('(Le Guin, 1969, p. xii)');
  });

  it('accepts a string year verbatim', () => {
    expect(formatCitation({ ...source, year: 'c. 1969' }, 'chicago')).toBe('(Le Guin c. 1969, 12)');
  });

  it('refuses an unknown style rather than returning an empty citation', () => {
    expect(() => formatCitation(source, 'turabian' as unknown as 'apa')).toThrow(/unknown style/);
  });

  it('offers exactly the three styles, in a stable order', () => {
    expect(CITATION_STYLES.map((s) => s.id)).toEqual(['apa', 'mla', 'chicago']);
    expect(CITATION_STYLES.map((s) => s.label)).toEqual(['APA', 'MLA', 'Chicago']);
  });
});
