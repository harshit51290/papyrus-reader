/**
 * PII detection and redaction, the local embedding cache, RAG chunk tuning
 * and the retrieval debug panel (features 739, 740, 755, 756 and 757).
 *
 * PII detection is deliberately conservative: it finds the patterns that can
 * be named with a regular expression (email addresses and phone numbers) and
 * says nothing about names or addresses, which need either a model or a
 * directory. Claiming more would be worse than claiming less — a reader who
 * trusts a "redacted" document that still has their name in it has been
 * harmed by the feature, not helped by it.
 *
 * The embedding cache and the chunker are pure: no ONNX, no database, no
 * network. They are the parts that decide whether retrieval is correct and
 * bounded, and both are testable on this machine without a model pack.
 */

// ---- 739. Redaction detection ---------------------------------------------

/** The PII kinds this detector can actually name. */
export type PiiKind = 'email' | 'phone';

/** One detected span in the original text. */
export interface PiiMatch {
  readonly kind: PiiKind;
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/g;

/** Count digits without losing the surrounding separators. */
function digitCount(value: string): number {
  let count = 0;
  for (const character of value) {
    if (character >= '0' && character <= '9') count += 1;
  }
  return count;
}

/**
 * Feature 739: find the spans that look like contact details.
 *
 * Results are sorted left to right and never overlap — an email that also
 * matches the phone pattern is reported once, as the more specific kind.
 */
export function findPii(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  for (const match of text.matchAll(EMAIL_RE)) {
    found.push({
      kind: 'email',
      start: match.index,
      end: match.index + match[0].length,
      value: match[0],
    });
  }
  const emailSpans = found.map((entry) => [entry.start, entry.end] as const);
  for (const match of text.matchAll(PHONE_RE)) {
    const start = match.index;
    const end = start + match[0].length;
    const digits = digitCount(match[0]);
    // 7-15 digits is the usual national/international range; a longer run is
    // far more likely an id or a number in a table than a telephone number.
    if (digits < 7 || digits > 15) continue;
    if (emailSpans.some(([from, to]) => start < to && end > from)) continue;
    found.push({ kind: 'phone', start, end, value: match[0] });
  }
  return found.sort((a, b) => a.start - b.start);
}

// ---- 740. PII redaction ----------------------------------------------------

/** The placeholder written in place of each detected kind. */
export const PII_PLACEHOLDERS: Readonly<Record<PiiKind, string>> = {
  email: '[EMAIL]',
  phone: '[PHONE]',
};

/** Replace detected spans with named placeholders, from right to left. */
export function redactPii(
  text: string,
  matches: readonly PiiMatch[] = findPii(text),
): {
  text: string;
  replacements: number;
} {
  let result = text;
  let replacements = 0;
  for (const match of [...matches].sort((a, b) => b.start - a.start)) {
    if (match.start < 0 || match.end > result.length || match.start >= match.end) continue;
    result = result.slice(0, match.start) + PII_PLACEHOLDERS[match.kind] + result.slice(match.end);
    replacements += 1;
  }
  return { text: result, replacements };
}

// ---- 755. Local embedding cache -------------------------------------------

/**
 * A bounded least-recently-used cache of embeddings, keyed by text.
 *
 * A cap is not an optimisation here — without one, a long reading session
 * grows the vector table without limit. `get` refreshes recency, `put` evicts
 * the oldest entry when full.
 */
export class EmbeddingCache<T> {
  private readonly entries = new Map<string, T>();

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('EmbeddingCache capacity must be a positive integer');
    }
  }

  get(key: string): T | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as T;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  put(key: string, value: T): void {
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  invalidate(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  get limit(): number {
    return this.capacity;
  }
}

// ---- 756. RAG chunk size tuning -------------------------------------------

/** A chunk with its offset in the original text, so a hit can jump back. */
export interface TextChunk {
  readonly start: number;
  readonly text: string;
}

/** Split text into overlapping chunks, never looping on a bad configuration. */
export function chunkText(
  text: string,
  options: { readonly size: number; readonly overlap?: number } = { size: 800 },
): TextChunk[] {
  const size = Math.floor(options.size);
  const overlap = Math.floor(options.overlap ?? Math.min(100, size / 4));
  if (!Number.isFinite(size) || size < 1) return [];
  if (!Number.isFinite(overlap) || overlap < 0 || overlap >= size) return [];
  if (text === '') return [];

  const chunks: TextChunk[] = [];
  const step = size - overlap;
  for (let start = 0; start < text.length; start += step) {
    chunks.push({ start, text: text.slice(start, start + size) });
    if (start + size >= text.length) break;
  }
  return chunks;
}

// ---- 757. Retrieval debug panel -------------------------------------------

/** One retrieval result, as the debug panel receives it. */
export interface RetrievalResult {
  readonly text: string;
  readonly score: number;
  readonly page: number;
  readonly start: number;
}

/** A row the panel can render without doing arithmetic during render. */
export interface RetrievalDebugRow {
  readonly rank: number;
  readonly scoreLabel: string;
  readonly pageLabel: string;
  readonly snippet: string;
}

/** Keep the highest-scoring results, dropping invalid scores. */
export function topResults(results: readonly RetrievalResult[], limit: number): RetrievalResult[] {
  if (!Number.isInteger(limit) || limit < 1) return [];
  return results
    .filter((result) => Number.isFinite(result.score))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Format results as ranked rows with a short snippet around the match. */
export function retrievalDebugRows(
  results: readonly RetrievalResult[],
  snippetChars = 120,
): RetrievalDebugRow[] {
  return topResults(results, results.length).map((result, index) => ({
    rank: index + 1,
    scoreLabel: result.score.toFixed(3),
    pageLabel: result.page > 0 ? `Page ${result.page}` : 'Unknown page',
    snippet:
      result.text.length > snippetChars
        ? `${result.text.slice(0, snippetChars).trimEnd()}…`
        : result.text,
  }));
}
