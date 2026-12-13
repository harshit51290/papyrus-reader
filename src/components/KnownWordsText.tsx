/**
 * Known-word and rare-word rendering for running text (features 435, 436).
 *
 * ## Why a component and not a PDF text-layer patch
 *
 * The live reading surface positions PDF.js runs with absolute geometry;
 * dimming words there means re-deriving the DOM the engine just laid out.
 * This component is the transform the reader can trust anywhere plain text
 * is rendered (the narration sentence, previews), and it is what the tests
 * pin down: words the reader marked are dimmed via a className, nothing
 * else changes.
 *
 * ## The rare-word honesty rule
 *
 * Without an installed frequency table the rare toggle marks nothing and
 * says why. An absent table is never rendered as "every word is common" and
 * never as "every word is rare" - it is "no data".
 */
import { useKnownWords } from '@/store/knownWords';
import { knownWordSegments, rareWordSegments, splitSegments } from '@/lib/knownWords';
import { frequencyRank } from '@/lib/frequency';

export interface KnownWordsTextProps {
  /** The running text to render. */
  readonly text: string;
  /** Extra classes for the wrapper span. */
  readonly className?: string;
}

export function KnownWordsText({ text, className }: KnownWordsTextProps) {
  const myWords = useKnownWords((state) => state.myWords);
  const knownEnabled = useKnownWords((state) => state.knownEnabled);
  const rareEnabled = useKnownWords((state) => state.rareEnabled);
  const rareThresholdRank = useKnownWords((state) => state.rareThresholdRank);
  const rareTable = useKnownWords((state) => state.rareTable);

  if (!knownEnabled && !rareEnabled) {
    return <span className={className}>{text}</span>;
  }

  // All three segmenters run over the same tokenizer, so the arrays align
  // index for index.
  const segments = splitSegments(text);
  const knownFlags = knownEnabled
    ? knownWordSegments(text, myWords).map((segment) => segment.known)
    : null;
  const rareFlags =
    rareEnabled && rareTable !== null
      ? rareWordSegments(text, (word) => frequencyRank(rareTable, word), rareThresholdRank).map(
          (segment) => segment.rare,
        )
      : null;

  return (
    <span className={className}>
      {segments.map((segment, index) => {
        const classes: string[] = [];
        if (knownFlags?.[index]) classes.push('known-word-dim');
        if (rareFlags?.[index]) classes.push('rare-word-mark');
        return (
          <span key={index} className={classes.length > 0 ? classes.join(' ') : undefined}>
            {segment.text}
          </span>
        );
      })}
    </span>
  );
}

/**
 * The known-words switches, for the words tab of the context panel.
 *
 * Stateless with respect to this component: everything reads and writes the
 * `useKnownWords` store, so the panel and the reading surface cannot drift.
 */
export function KnownWordsControls() {
  const knownEnabled = useKnownWords((state) => state.knownEnabled);
  const rareEnabled = useKnownWords((state) => state.rareEnabled);
  const rareTable = useKnownWords((state) => state.rareTable);
  const myWords = useKnownWords((state) => state.myWords);
  const setKnownEnabled = useKnownWords((state) => state.setKnownEnabled);
  const setRareEnabled = useKnownWords((state) => state.setRareEnabled);
  const clearMyWords = useKnownWords((state) => state.clearMyWords);

  return (
    <section aria-label="Known words" className="space-y-1.5">
      <h3 className="text-[10px] uppercase tracking-wide text-muted-foreground">Known words</h3>
      <label className="flex items-center gap-2 text-xs text-foreground">
        <input
          type="checkbox"
          checked={knownEnabled}
          onChange={(event) => setKnownEnabled(event.target.checked)}
          aria-label="Dim words I know"
        />
        Dim words I know
      </label>
      <label
        className={
          rareTable === null
            ? 'flex items-center gap-2 text-xs text-muted-foreground'
            : 'flex items-center gap-2 text-xs text-foreground'
        }
        title={
          rareTable === null
            ? 'Rare-word marking needs a frequency list. None is bundled with this build.'
            : undefined
        }
      >
        <input
          type="checkbox"
          checked={rareEnabled}
          disabled={rareTable === null}
          onChange={(event) => setRareEnabled(event.target.checked)}
          aria-label="Mark rare words"
        />
        Mark rare words{rareTable === null ? ' (needs a frequency list)' : ''}
      </label>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          {myWords.size} word{myWords.size === 1 ? '' : 's'} marked
        </span>
        {myWords.size > 0 && (
          <button
            type="button"
            onClick={clearMyWords}
            className="rounded border border-border px-2 py-0.5 hover:bg-muted hover:text-foreground"
          >
            Clear list
          </button>
        )}
      </div>
    </section>
  );
}
