/**
 * Click-to-define inside a dictionary's own definitions (feature 437).
 *
 * A gloss like "a formal ceremony presenting someone with an honour" is plain
 * text the reader should be able to poke at: clicking "ceremony" looks that
 * word up in the same panel. The splitter here is the lexical half of that
 * feature; the button rendering lives in the component.
 *
 * Words are runs of letters with internal apostrophes/hyphens; everything
 * else - punctuation, parentheses, numbers - passes through untouched and
 * is not clickable. Pure module: no React, no Tauri.
 */

export interface GlossToken {
  text: string;
  /** True for word runs, which render as lookup buttons. */
  word: boolean;
}

const WORD_RE = /[\p{L}][\p{L}\p{M}'’-]*/gu;

/** Split a gloss into clickable word runs and inert punctuation runs. */
export function splitGlossTerms(gloss: string): GlossToken[] {
  const tokens: GlossToken[] = [];
  let last = 0;
  for (const match of gloss.matchAll(WORD_RE)) {
    const start = match.index;
    if (start > last) tokens.push({ text: gloss.slice(last, start), word: false });
    tokens.push({ text: match[0], word: true });
    last = start + match[0].length;
  }
  if (last < gloss.length) tokens.push({ text: gloss.slice(last), word: false });
  return tokens;
}
