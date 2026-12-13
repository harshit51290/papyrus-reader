/**
 * Feature 63. Smart selection: expand a selection to the sentence(s) it touches.
 *
 * The reader selects a word or a phrase; the app needs the whole sentence to
 * read it aloud, highlight it or define it. `expandToSentence` grows a range
 * to the smallest run of sentences that fully contains it.
 *
 * The rule, stated once so the tests can pin it:
 *
 * 1. Sentences end at `.`, `!` or `?` **when the punctuation (plus any closing
 *    quote or bracket immediately after it) is followed by whitespace or by
 *    the end of the text.** A terminator inside a word (`1.5`, `v0.9`, `e.g.`)
 *    is indistinguishable from a sentence end without full disambiguation,
 *    and this module does not attempt it — an abbreviation followed by a
 *    space *will* split. Callers that feed whole paragraphs with heavy
 *    abbreviations should normalise first.
 * 2. A newline is a hard boundary regardless of punctuation.
 * 3. The result never crosses the boundaries of those two rules, and leading
 *    whitespace after a boundary is trimmed from the returned range.
 * 4. A caret (`start === end`) is expanded as an empty range at that offset;
 *    a caret exactly on a boundary selects the sentence that *starts* there.
 * 5. Out-of-range arguments are clamped; `start > end` is swapped, not
 *    rejected, because selections arrive from a live DOM range.
 * 6. An empty input yields `{ start: 0, end: 0 }`.
 */

/** Characters that may tightly follow sentence-ending punctuation. */
const CLOSERS = '\'")]}»”’';

export interface SentenceRange {
  /** Inclusive start offset, in UTF-16 code units, into the input text. */
  start: number;
  /** Exclusive end offset, in UTF-16 code units, into the input text. */
  end: number;
}

/**
 * The offsets at which sentences begin and end.
 *
 * Always starts with 0 and ends with `text.length`, so a range always has a
 * sentence to land inside. Consecutive newlines yield consecutive boundaries,
 * i.e. empty spans between them, which is what keeps the search simple.
 */
export function sentenceBoundaries(text: string): number[] {
  const bounds: number[] = [0];
  const length = text.length;
  let i = 0;
  while (i < length) {
    const char = text[i];
    if (char === '\n') {
      // The newline terminates the sentence before it; the span ends there,
      // before the newline itself, matching how punctuation boundaries exclude
      // trailing whitespace.
      bounds.push(i);
      i += 1;
      continue;
    }
    if (char === '.' || char === '!' || char === '?') {
      // Consume any tightly-bound closing quotes or brackets.
      let end = i;
      while (end + 1 < length && CLOSERS.includes(text[end + 1])) end += 1;
      const next = end + 1;
      if (next >= length || /\s/.test(text[next])) {
        bounds.push(next);
        i = next;
        continue;
      }
    }
    i += 1;
  }
  if (bounds[bounds.length - 1] !== length) bounds.push(length);
  return bounds;
}

/** First index at or after `from` that is not whitespace. */
function firstNonWhitespace(text: string, from: number): number {
  let i = Math.max(0, from);
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

/**
 * The sentence range containing `[start, end)`.
 *
 * `start` and `end` are UTF-16 offsets into `text`; they are clamped to the
 * text and swapped if inverted. The returned range covers the smallest run of
 * whole sentences that fully encloses the selection, which for a selection
 * already inside one sentence is that sentence, unchanged.
 */
export function expandToSentence(text: string, start: number, end: number): SentenceRange {
  const length = text.length;
  if (length === 0) return { start: 0, end: 0 };

  let from = Number.isFinite(start) ? Math.round(start) : 0;
  let to = Number.isFinite(end) ? Math.round(end) : length;
  from = Math.min(Math.max(0, from), length);
  to = Math.min(Math.max(0, to), length);
  if (from > to) [from, to] = [to, from];

  const bounds = sentenceBoundaries(text);

  // The sentence the selection starts in: the span whose start boundary is the
  // last boundary at or before `from`.
  let leftIndex = 0;
  for (let i = 0; i < bounds.length; i += 1) {
    if (bounds[i] <= from) leftIndex = i;
    else break;
  }

  // The sentence the selection ends in: the span whose end boundary is the
  // first boundary at or after `to`. A caret exactly on a boundary selects the
  // sentence starting there, so `to` equal to a boundary still lands on the
  // following sentence when it is empty.
  let rightIndex = bounds.length - 1;
  for (let i = leftIndex + 1; i < bounds.length; i += 1) {
    if (bounds[i] >= to) {
      rightIndex = i;
      break;
    }
  }

  return {
    start: firstNonWhitespace(text, bounds[leftIndex]),
    end: bounds[rightIndex],
  };
}
