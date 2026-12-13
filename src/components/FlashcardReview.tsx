import { useEffect, useState } from 'react';
import { useStudy } from '@/store/dictionary';
import { renderCloze, masteryLabel, type Card, type CardKind } from '@/lib/dictionary';

export const GRADE_BUTTONS = [
  { label: 'Again', grade: 0 },
  { label: 'Hard', grade: 3 },
  { label: 'Good', grade: 4 },
  { label: 'Easy', grade: 5 },
] as const;

// Aliases for callers that name the mapping differently.
export const GRADES = GRADE_BUTTONS;
export const STUDY_GRADES = GRADE_BUTTONS;
export const GRADE_MAPPING = GRADE_BUTTONS;
export const SM2_GRADES = GRADE_BUTTONS;

export interface FlashcardReviewProps {
  deckId?: string;
}

function assertNever(x: never): never {
  throw new Error('Unhandled card kind: ' + String(x));
}

export function FlashcardReview({ deckId }: FlashcardReviewProps) {
  const reviewSession = useStudy((state) => state.reviewSession);
  const dueCards = useStudy((state) => state.dueCards);
  const stats = useStudy((state) => state.stats);
  const isLoading = useStudy((state) => state.isLoading);
  const error = useStudy((state) => state.error);
  const gradeCard = useStudy((state) => state.gradeCard);
  const startSession = useStudy((state) => state.startSession);

  const [showBack, setShowBack] = useState(false);
  const [clozeAnswers, setClozeAnswers] = useState<string[]>([]);

  useEffect(() => {
    if (deckId !== undefined && deckId !== '') {
      void startSession(deckId);
    }
  }, [deckId, startSession]);

  useEffect(() => {
    setShowBack(false);
    setClozeAnswers([]);
  }, [reviewSession?.id]);

  const handleGrade = async (grade: number) => {
    await gradeCard(grade);
  };

  if (isLoading) {
    return (
      <section
        aria-label="Flashcard review"
        className="flex flex-col items-center justify-center p-6"
      >
        <p className="text-xs text-muted-foreground">Loading cards...</p>
      </section>
    );
  }

  if (error !== null) {
    return (
      <section
        aria-label="Flashcard review"
        className="flex flex-col items-center justify-center p-6"
      >
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      </section>
    );
  }

  if (reviewSession === null) {
    return (
      <section
        aria-label="Flashcard review"
        className="flex flex-col items-center justify-center p-6"
      >
        <h2 className="text-lg font-medium text-foreground">Session complete</h2>
        <p className="mt-1 text-xs text-muted-foreground">No cards due right now. Great work.</p>
        {stats !== null && (
          <p className="mt-2 text-xs text-muted-foreground">
            {stats.due_now} due now, {stats.total} total
          </p>
        )}
      </section>
    );
  }

  const card: Card = reviewSession;

  const renderFront = (kind: CardKind) => {
    switch (kind) {
      case 'basic':
        return <p className="text-base text-foreground">{card.front}</p>;
      case 'cloze': {
        const segments = renderCloze(card.front);
        // Pre-compute blank indices for inputs.
        let blankIndex = 0;
        const blanks: number[] = [];
        for (const segment of segments) {
          if (segment.kind === 'blank') {
            blanks.push(blankIndex);
            blankIndex += 1;
          }
        }
        void blanks;
        let currentBlank = 0;
        return (
          <div className="space-y-2">
            <p className="text-base text-foreground">
              {segments.map((segment, index) => {
                if (segment.kind === 'text') {
                  return <span key={index}>{segment.value}</span>;
                }
                const thisBlank = currentBlank;
                currentBlank += 1;
                return (
                  <input
                    key={index}
                    type="text"
                    value={clozeAnswers[thisBlank] ?? ''}
                    onChange={(e) => {
                      const next = [...clozeAnswers];
                      next[thisBlank] = e.target.value;
                      setClozeAnswers(next);
                    }}
                    aria-label={'Blank ' + (thisBlank + 1)}
                    className="mx-1 inline-block w-24 rounded border border-border bg-background px-1 py-0.5 text-sm text-foreground"
                  />
                );
              })}
            </p>
          </div>
        );
      }
      case 'image_occlusion':
        return (
          <div className="space-y-2">
            {card.image_ref !== '' ? (
              <img src={card.image_ref} alt="Occlusion" className="max-w-full" />
            ) : (
              <p className="text-sm text-muted-foreground">Image occlusion card</p>
            )}
            <p className="text-base text-foreground">{card.front}</p>
          </div>
        );
      default: {
        const _exhaustive: never = kind;
        return assertNever(_exhaustive);
      }
    }
  };

  const dueNow = stats !== null ? stats.due_now : dueCards.length;
  const remaining = dueCards.length;

  return (
    <section aria-label="Flashcard review" className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{dueNow} due now</span>
        <span>{remaining} remaining</span>
      </div>

      <div className="rounded-lg border border-border bg-surface p-4">{renderFront(card.kind)}</div>

      {showBack && (
        <div className="rounded-lg border border-border bg-muted/40 p-4">
          <p className="text-sm text-foreground">{card.back}</p>
          <span className="mt-1 inline-block text-[10px] text-muted-foreground">
            {masteryLabel(card)}
          </span>
        </div>
      )}

      <div className="flex items-center gap-2">
        {!showBack && (
          <button
            type="button"
            onClick={() => setShowBack(true)}
            className="rounded-md border border-border px-3 py-1 text-xs text-foreground hover:bg-muted"
          >
            Show answer
          </button>
        )}
        {showBack && (
          <button
            type="button"
            onClick={() => setShowBack(false)}
            className="rounded-md border border-border px-3 py-1 text-xs text-foreground hover:bg-muted"
          >
            Hide answer
          </button>
        )}
      </div>

      {showBack && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Grade card">
          {GRADE_BUTTONS.map((button) => (
            <button
              key={button.label}
              type="button"
              onClick={() => void handleGrade(button.grade)}
              className="rounded-md border border-border px-3 py-1 text-xs text-foreground hover:bg-accent hover:text-accent-foreground focus:ring-2 focus:ring-ring"
            >
              {button.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
