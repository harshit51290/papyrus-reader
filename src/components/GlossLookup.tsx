/**
 * Click-to-define for a definition's own text (feature 437).
 *
 * The gloss becomes a row of word buttons and inert punctuation. Clicking a
 * word looks that word up in the same panel - the reader's browser of the
 * dictionary's own prose, one click deep, no selection drag required.
 *
 * Words render as buttons (not links) with an accessible label naming the
 * lookup, because that is what the action is; punctuation is a plain span.
 */
import { splitGlossTerms } from '@/lib/glossLookup';

export interface GlossLookupProps {
  /** The gloss text, verbatim from the pack. */
  readonly text: string;
  /** Called with the clicked word, exactly as it appears. */
  readonly onTerm: (term: string) => void;
}

export function GlossLookup({ text, onTerm }: GlossLookupProps) {
  return (
    <>
      {splitGlossTerms(text).map((token, index) =>
        token.word ? (
          <button
            key={index}
            type="button"
            onClick={() => onTerm(token.text)}
            aria-label={`Look up ${token.text}`}
            className="rounded-sm text-foreground underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 transition-colors hover:bg-muted hover:decoration-foreground"
          >
            {token.text}
          </button>
        ) : (
          <span key={index}>{token.text}</span>
        ),
      )}
    </>
  );
}
