/**
 * Tests for PII detection/redaction and the retrieval helpers (features 739,
 * 740, 755, 756 and 757).
 *
 * The point of the PII tests is the *refusal* as much as the detection: a
 * phone-shaped run of sixteen digits must not be redacted, because a false
 * positive destroys a number the reader needed. The cache and chunker tests
 * pin the boundaries where an unbounded table or an infinite loop would
 * otherwise appear only after a long session.
 */

import { describe, expect, it } from 'vitest';
import {
  chunkText,
  EmbeddingCache,
  findPii,
  PII_PLACEHOLDERS,
  redactPii,
  retrievalDebugRows,
  topResults,
  type RetrievalResult,
} from '@/lib/aiSafetyRetrieval';

describe('redaction detection (feature 739)', () => {
  it('finds an email address with its exact span', () => {
    const text = 'Write to ada@example.com today.';
    expect(findPii(text)).toEqual([{ kind: 'email', start: 9, end: 24, value: 'ada@example.com' }]);
  });

  it('finds a phone number with separators', () => {
    expect(findPii('Call +1 (555) 123-4567 now.')[0]).toMatchObject({
      kind: 'phone',
      value: '+1 (555) 123-4567',
    });
  });

  it('returns spans sorted and never overlapping', () => {
    const matches = findPii('ada@example.com or 555-123-4567');
    expect(matches).toHaveLength(2);
    expect(matches[0].end).toBeLessThanOrEqual(matches[1].start);
  });

  it('does not mistake a long numeric id for a phone', () => {
    expect(findPii('Order 12345678901234567890 shipped.')).toEqual([]);
  });

  it('finds nothing in ordinary prose', () => {
    expect(findPii('The quick brown fox jumps over the lazy dog.')).toEqual([]);
  });
});

describe('PII redaction (feature 740)', () => {
  it('replaces every detected span with its named placeholder', () => {
    const redacted = redactPii('Mail ada@example.com or call 555-123-4567.');
    expect(redacted.text).toBe(`Mail ${PII_PLACEHOLDERS.email} or call ${PII_PLACEHOLDERS.phone}.`);
    expect(redacted.replacements).toBe(2);
  });

  it('leaves text alone when there is nothing to redact', () => {
    expect(redactPii('Nothing here.')).toEqual({ text: 'Nothing here.', replacements: 0 });
  });

  it('can redact a caller-provided subset of matches', () => {
    const matches = findPii('ada@example.com 555-123-4567');
    expect(redactPii('ada@example.com 555-123-4567', [matches[0]]).text).toBe(
      `${PII_PLACEHOLDERS.email} 555-123-4567`,
    );
  });
});

describe('local embedding cache (feature 755)', () => {
  it('evicts the least recently used entry at capacity', () => {
    const cache = new EmbeddingCache<number>(2);
    cache.put('a', 1);
    cache.put('b', 2);
    expect(cache.get('a')).toBe(1); // 'b' is now the oldest
    cache.put('c', 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
  });

  it('refreshes recency on every read', () => {
    const cache = new EmbeddingCache<string>(2);
    cache.put('a', 'x');
    cache.put('b', 'y');
    cache.get('a');
    cache.put('c', 'z');
    expect(cache.get('a')).toBe('x');
    expect(cache.get('b')).toBeUndefined();
  });

  it('invalidates and clears', () => {
    const cache = new EmbeddingCache<number>(2);
    cache.put('a', 1);
    expect(cache.invalidate('a')).toBe(true);
    expect(cache.invalidate('a')).toBe(false);
    cache.put('b', 2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.limit).toBe(2);
  });

  it('refuses a capacity that cannot hold anything', () => {
    expect(() => new EmbeddingCache(0)).toThrow();
    expect(() => new EmbeddingCache(1.5)).toThrow();
  });
});

describe('RAG chunk size tuning (feature 756)', () => {
  it('chunks text with an offset back into the source', () => {
    const chunks = chunkText('abcdefghij', { size: 4, overlap: 2 });
    expect(chunks).toEqual([
      { start: 0, text: 'abcd' },
      { start: 2, text: 'cdef' },
      { start: 4, text: 'efgh' },
      { start: 6, text: 'ghij' },
    ]);
  });

  it('stops exactly at the end of the text', () => {
    const chunks = chunkText('abcdef', { size: 3, overlap: 0 });
    expect(chunks).toHaveLength(2);
    expect(chunks[1].start).toBe(3);
  });

  it.each([
    ['a zero size', { size: 0 }],
    ['a negative overlap', { size: 10, overlap: -1 }],
    ['an overlap as large as the chunk', { size: 10, overlap: 10 }],
  ])('refuses %s', (_name, options) => {
    expect(chunkText('some text', options)).toEqual([]);
  });

  it('has no chunks for no text', () => {
    expect(chunkText('')).toEqual([]);
  });
});

describe('retrieval debug panel (feature 757)', () => {
  const results: RetrievalResult[] = [
    { text: 'A low scoring passage', score: 0.2, page: 3, start: 0 },
    {
      text: 'A high scoring passage that is definitely worth reading first',
      score: 0.91,
      page: 7,
      start: 42,
    },
    { text: 'A middle passage', score: 0.55, page: 1, start: 9 },
  ];

  it('ranks by score, not by the order received', () => {
    expect(topResults(results, 2).map((result) => result.score)).toEqual([0.91, 0.55]);
  });

  it('drops invalid scores and refuses a bad limit', () => {
    expect(topResults([...results, { ...results[0], score: Number.NaN }], 4)).toHaveLength(3);
    expect(topResults(results, 0)).toEqual([]);
  });

  it('renders ranked rows with page labels and a bounded snippet', () => {
    const rows = retrievalDebugRows(results, 20);
    expect(rows[0]).toMatchObject({ rank: 1, scoreLabel: '0.910', pageLabel: 'Page 7' });
    expect(rows[0].snippet).toMatch(/…$/);
    expect(rows[0].snippet.length).toBeLessThanOrEqual(21);
  });
});
