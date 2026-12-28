import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  BookOpen,
  Check,
  ClipboardCopy,
  FileText,
  Highlighter,
  ListChecks,
  NotebookPen,
  Quote,
  ScrollText,
  Sparkles,
  Tags,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  insightAutoChapters,
  insightAutoGlossary,
  insightDuplicateParagraphs,
  insightDifficultWords,
  insightKeyTerms,
  insightQuiz,
  insightReadingLevel,
  insightSuggestHighlights,
  insightSuggestTags,
  insightSummarize,
  insightTerminologyDrift,
} from '@/lib/insightApi';
import {
  cefrLabel,
  confidenceLabel,
  formatTag,
  glossaryMarkdown,
  pageLabel,
  quizToMarkdown,
  readingLevelBand,
  readingLevelLabel,
  summaryLengthLabel,
  uniqueTags,
} from '@/lib/insight';
import type {
  ChapterProposal,
  DifficultWord,
  DuplicateParagraph,
  GlossaryEntry,
  Insight,
  KeyTerm,
  QuizQuestion,
  ReadingLevel,
  SummaryLength,
  SummaryLine,
  TermDrift,
} from '@/lib/insight';

// ── Tabs ───────────────────────────────────────────────────────────────

/** The analyses the panel offers, one per tab. */
type InsightTab =
  | 'summary'
  | 'terms'
  | 'highlights'
  | 'reading'
  | 'vocabulary'
  | 'glossary'
  | 'chapters'
  | 'tags'
  | 'duplicates'
  | 'terminology'
  | 'quiz';

interface TabDefinition {
  readonly id: InsightTab;
  readonly label: string;
  readonly Icon: LucideIcon;
}

const TABS: readonly TabDefinition[] = [
  { id: 'summary', label: 'Summary', Icon: ScrollText },
  { id: 'terms', label: 'Terms', Icon: Quote },
  { id: 'highlights', label: 'Highlights', Icon: Highlighter },
  { id: 'reading', label: 'Reading', Icon: FileText },
  { id: 'vocabulary', label: 'Vocabulary', Icon: BookOpen },
  { id: 'glossary', label: 'Glossary', Icon: NotebookPen },
  { id: 'chapters', label: 'Chapters', Icon: ListChecks },
  { id: 'tags', label: 'Tags', Icon: Tags },
  { id: 'duplicates', label: 'Duplicates', Icon: ClipboardCopy },
  { id: 'terminology', label: 'Wording', Icon: Quote },
  { id: 'quiz', label: 'Quiz', Icon: Sparkles },
];

// ── Load state ────────────────────────────────────────────────────────

/**
 * The state of one analysis.
 *
 * A union, not a bag of optionals: "still loading", "failed" and "loaded"
 * are different facts and the panel has to say a different thing for each.
 */
type LoadState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded'; readonly insight: Insight<T> }
  | { readonly kind: 'failed'; readonly message: string };

/** The message of a thrown value, whatever it was. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The shared chrome of a section: loading, failure, "no text", or the
 * analysis itself.
 */
function Section<T>(props: { state: LoadState<T>; children: (value: T) => ReactNode }): ReactNode {
  const { state, children } = props;
  if (state.kind === 'failed') {
    return (
      <p role="alert" className="px-3 py-3 text-xs text-destructive">
        {state.message}
      </p>
    );
  }
  if (state.kind === 'loading') {
    return <p className="px-3 py-3 text-xs text-muted-foreground">Analysing the document…</p>;
  }
  const insight = state.insight;
  if (insight.status === 'no_text') {
    return (
      <p className="px-3 py-3 text-xs text-muted-foreground">
        This document has no indexed text yet. Open it once so its pages are read, then come back.
      </p>
    );
  }
  return <>{children(insight.value)}</>;
}

/** The message shown when an analysis ran and found nothing. */
function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-xs text-muted-foreground">{children}</p>;
}

// ── Sections ───────────────────────────────────────────────────────────

function SummarySection(props: { documentId: string; onNavigate?: (page: number) => void }) {
  const { documentId, onNavigate } = props;
  const [length, setLength] = useState<SummaryLength>('detailed');
  const [state, setState] = useState<LoadState<SummaryLine[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightSummarize({ documentId, length })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId, length]);

  const lengths: readonly SummaryLength[] = ['brief', 'detailed', 'outline'];

  return (
    <div>
      <div
        role="group"
        aria-label="Summary length"
        className="flex gap-1 border-b border-border px-3 py-2"
      >
        {lengths.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === length}
            onClick={() => setLength(option)}
            className={[
              'rounded px-2 py-0.5 text-[11px] transition-colors',
              option === length
                ? 'bg-accent/10 font-medium text-accent'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            ].join(' ')}
          >
            {summaryLengthLabel(option)}
          </button>
        ))}
      </div>
      <Section state={state}>
        {(lines) =>
          lines.length === 0 ? (
            <Empty>No sentence in this document was representative enough to summarise.</Empty>
          ) : (
            <ol className="px-3 py-2">
              {lines.map((line) => (
                <li
                  key={`${line.page_number}-${line.text}`}
                  className="border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() => onNavigate?.(line.page_number)}
                    className="block w-full text-left text-xs leading-relaxed text-foreground hover:text-accent"
                  >
                    {line.text}
                  </button>
                  <span className="text-[10px] text-muted-foreground">
                    {pageLabel(line.page_number)}
                  </span>
                </li>
              ))}
            </ol>
          )
        }
      </Section>
    </div>
  );
}

function TermsSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<KeyTerm[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightKeyTerms({ documentId, limit: 12 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(terms) =>
        terms.length === 0 ? (
          <Empty>No term stands out in this document.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {terms.map((term) => (
              <li key={term.term} className="flex items-baseline justify-between gap-2 py-1">
                <span className="min-w-0 break-words text-xs font-medium text-foreground">
                  {term.term}
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {pageLabel(term.pages[0] ?? 0)}
                  {term.pages.length > 1 ? ` (+${term.pages.length - 1} more)` : ''}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function HighlightsSection(props: { documentId: string; onNavigate?: (page: number) => void }) {
  const { documentId, onNavigate } = props;
  const [state, setState] = useState<LoadState<SummaryLine[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightSuggestHighlights({ documentId, limit: 12 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(lines) =>
        lines.length === 0 ? (
          <Empty>No sentence stands out as worth keeping.</Empty>
        ) : (
          <ol className="px-3 py-2">
            {lines.map((line) => (
              <li
                key={`${line.page_number}-${line.text}`}
                className="border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <button
                  type="button"
                  onClick={() => onNavigate?.(line.page_number)}
                  className="block w-full text-left text-xs leading-relaxed text-foreground hover:text-accent"
                >
                  {line.text}
                </button>
                <span className="text-[10px] text-muted-foreground">
                  {pageLabel(line.page_number)}
                </span>
              </li>
            ))}
          </ol>
        )
      }
    </Section>
  );
}

function ReadingSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<ReadingLevel>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightReadingLevel({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(level) => (
        <div className="px-3 py-2">
          <p className="text-sm font-medium text-foreground">{readingLevelLabel(level.grade)}</p>
          <p className="text-[11px] capitalize text-muted-foreground">
            {readingLevelBand(level.grade)}
          </p>
          <dl className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
            <div className="flex justify-between gap-2">
              <dt>Words</dt>
              <dd className="tabular-nums text-foreground">{level.words.toLocaleString()}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Sentences</dt>
              <dd className="tabular-nums text-foreground">{level.sentences.toLocaleString()}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Syllables</dt>
              <dd className="tabular-nums text-foreground">{level.syllables.toLocaleString()}</dd>
            </div>
          </dl>
          {level.difficult_words.length > 0 && (
            <div className="mt-3">
              <h3 className="text-[11px] font-medium text-foreground">Hardest words</h3>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {level.difficult_words.join(', ')}
              </p>
            </div>
          )}
          <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground">
            Flesch–Kincaid, measured with a fixed English syllable heuristic, so two documents
            measured here are comparable.
          </p>
        </div>
      )}
    </Section>
  );
}

function VocabularySection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<DifficultWord[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightDifficultWords({ documentId, limit: 25 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(words) =>
        words.length === 0 ? (
          <Empty>No word in this document is hard enough to flag.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {words.map((word) => (
              <li
                key={word.word}
                className="flex items-baseline justify-between gap-2 border-b border-border-subtle py-1 last:border-b-0"
              >
                <span className="min-w-0 break-words text-xs text-foreground">{word.word}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {word.syllables} syllables · {cefrLabel(word.cefr)} ·{' '}
                  {pageLabel(word.page_number)}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function GlossarySection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<GlossaryEntry[]>>({ kind: 'loading' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightAutoGlossary({ documentId, limit: 20 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const entries =
    state.kind === 'loaded' && state.insight.status === 'analysed' ? state.insight.value : [];

  const copy = async () => {
    const ok = await copyText(glossaryMarkdown(entries));
    setCopied(ok);
  };

  return (
    <div>
      <Section state={state}>
        {(glossary) =>
          glossary.length === 0 ? (
            <Empty>No term in this document is defined often enough to gloss.</Empty>
          ) : (
            <dl className="px-3 py-2">
              {glossary.map((entry) => (
                <div
                  key={entry.term}
                  className="border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <dt className="text-xs font-medium text-foreground">{entry.term}</dt>
                  <dd className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {entry.definition}{' '}
                    <span className="text-[10px]">{pageLabel(entry.page_number)}</span>
                  </dd>
                </div>
              ))}
            </dl>
          )
        }
      </Section>
      <div className="border-t border-border px-3 py-2">
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          {copied ? 'Copied' : 'Copy as Markdown'}
        </button>
      </div>
    </div>
  );
}

function ChaptersSection(props: {
  documentId: string;
  onNavigate?: (page: number) => void;
  onAcceptChapters?: (proposals: ChapterProposal[]) => void;
}) {
  const { documentId, onNavigate, onAcceptChapters } = props;
  const [state, setState] = useState<LoadState<ChapterProposal[]>>({ kind: 'loading' });
  const [accepted, setAccepted] = useState<readonly string[]>([]);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightAutoChapters({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const accept = (proposal: ChapterProposal) => {
    onAcceptChapters?.([proposal]);
    setAccepted((previous) => [...previous, proposal.title]);
  };

  return (
    <Section state={state}>
      {(proposals) =>
        proposals.length === 0 ? (
          <Empty>
            No headings could be found in this document&apos;s text. Nothing is proposed rather than
            a guess.
          </Empty>
        ) : (
          <ul className="px-3 py-2">
            {proposals.map((proposal) => {
              const isAccepted = accepted.includes(proposal.title);
              return (
                <li
                  key={`${proposal.page_number}-${proposal.title}`}
                  className="flex items-start justify-between gap-2 border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onNavigate?.(proposal.page_number)}
                      className="block w-full truncate text-left text-xs font-medium text-foreground hover:text-accent"
                    >
                      {proposal.title}
                    </button>
                    <span className="text-[10px] text-muted-foreground">
                      {pageLabel(proposal.page_number)} · {confidenceLabel(proposal.confidence)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => accept(proposal)}
                    aria-label={`Accept chapter ${proposal.title}`}
                    aria-pressed={isAccepted}
                    className={[
                      'shrink-0 rounded p-1',
                      isAccepted
                        ? 'text-accent'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    ].join(' ')}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )
      }
    </Section>
  );
}

function TagsSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<string[]>>({ kind: 'loading' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightSuggestTags({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const tags =
    state.kind === 'loaded' && state.insight.status === 'analysed' ? state.insight.value : [];

  const copy = async () => {
    const ok = await copyText(formatTag(tags));
    setCopied(ok);
  };

  return (
    <div>
      <Section state={state}>
        {(suggested) =>
          suggested.length === 0 ? (
            <Empty>No tag could be suggested for this document.</Empty>
          ) : (
            <div className="flex flex-wrap gap-1.5 px-3 py-3">
              {uniqueTags(suggested).map((tag) => (
                <span
                  key={tag}
                  className="rounded bg-muted px-2 py-0.5 text-[11px] text-foreground"
                >
                  {tag}
                </span>
              ))}
            </div>
          )
        }
      </Section>
      <div className="border-t border-border px-3 py-2">
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          {copied ? 'Copied' : 'Copy tag line'}
        </button>
      </div>
    </div>
  );
}

function DuplicatesSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<DuplicateParagraph[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightDuplicateParagraphs({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(duplicates) =>
        duplicates.length === 0 ? (
          <Empty>No paragraph in this document is repeated on another page.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {duplicates.map((duplicate) => (
              <li
                key={`${duplicate.first_page}-${duplicate.duplicate_page}-${duplicate.preview}`}
                className="border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <p className="text-[11px] leading-relaxed text-foreground">{duplicate.preview}</p>
                <span className="text-[10px] text-muted-foreground">
                  {pageLabel(duplicate.first_page)} → repeated on{' '}
                  {pageLabel(duplicate.duplicate_page)}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function TerminologySection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<TermDrift[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightTerminologyDrift({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <Section state={state}>
      {(drifts) =>
        drifts.length === 0 ? (
          <Empty>Every term in this document is written one way.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {drifts.map((drift) => (
              <li
                key={`${drift.first}-${drift.second}`}
                className="border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <p className="text-xs text-foreground">
                  <span className="font-medium">{drift.first}</span> /{' '}
                  <span className="font-medium">{drift.second}</span>
                </p>
                <span className="text-[10px] text-muted-foreground">
                  {drift.first_count}× on {pageLabel(drift.first_pages[0] ?? 0)} ·{' '}
                  {drift.second_count}× on {pageLabel(drift.second_pages[0] ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function QuizSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<QuizQuestion[]>>({ kind: 'loading' });
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    insightQuiz({ documentId, count: 8 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const questions =
    state.kind === 'loaded' && state.insight.status === 'analysed' ? state.insight.value : [];

  const copy = async () => {
    const ok = await copyText(quizToMarkdown(questions));
    setCopied(ok);
  };

  return (
    <div>
      <Section state={state}>
        {(quiz) =>
          quiz.length === 0 ? (
            <Empty>There are not enough distinct terms in this document to build a quiz.</Empty>
          ) : (
            <ol className="px-3 py-2">
              {quiz.map((question, index) => (
                <li
                  key={`${question.page_number}-${question.stem}`}
                  className="border-b border-border-subtle py-2 last:border-b-0"
                >
                  <p className="text-xs leading-relaxed text-foreground">
                    {index + 1}. {question.stem}
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {question.options.map((option) => (
                      <li key={option} className="text-[11px] text-muted-foreground">
                        {option}
                      </li>
                    ))}
                  </ul>
                  <span className="text-[10px] text-muted-foreground">
                    {pageLabel(question.page_number)} · answer: {question.answer}
                  </span>
                </li>
              ))}
            </ol>
          )
        }
      </Section>
      <div className="border-t border-border px-3 py-2">
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          {copied ? 'Copied' : 'Copy quiz with answer key'}
        </button>
      </div>
    </div>
  );
}

/** Copies text, if the browser allows it. False when it does not. */
async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ── Panel ──────────────────────────────────────────────────────────────

export interface InsightPanelProps {
  /** The document to analyse. */
  documentId: string;
  /** Called with the page to open when a line is clicked. */
  onNavigate?: (page: number) => void;
  /** Called when the reader accepts a proposed chapter. */
  onAcceptChapters?: (proposals: ChapterProposal[]) => void;
  onClose?: () => void;
}

/**
 * Local document intelligence, in one panel.
 *
 * Every analysis here is computed locally from the document's own text: no
 * model, no network, no download. The panel loads one analysis at a time —
 * the reader asked for a summary, so the summary is what gets computed.
 */
export function InsightPanel({
  documentId,
  onNavigate,
  onAcceptChapters,
  onClose,
}: InsightPanelProps) {
  const [active, setActive] = useState<InsightTab>('summary');

  if (documentId === '') return null;

  const ActiveIcon = TABS.find((tab) => tab.id === active)?.Icon ?? Sparkles;

  return (
    <aside
      aria-label="Document insights"
      className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <div className="flex items-center gap-2">
          <ActiveIcon className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <h2 className="text-sm font-medium">Insights</h2>
        </div>
        {onClose !== undefined && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close insights panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <div
        role="tablist"
        aria-label="Insight sections"
        onKeyDown={(e) => {
          const idx = TABS.findIndex((t) => t.id === active);
          if (idx < 0) return;
          let next = -1;
          if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
          else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = TABS.length - 1;
          if (next < 0) return;
          e.preventDefault();
          const target = TABS[next].id;
          setActive(target);
          document.getElementById(`insight-tab-${target}`)?.focus();
        }}
        className="flex flex-wrap gap-1 border-b border-border px-2 py-1.5"
      >
        {TABS.map((tab) => {
          const Icon = tab.Icon;
          const isActive = tab.id === active;
          return (
            <button
              key={tab.id}
              id={`insight-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={`insight-panel-${tab.id}`}
              tabIndex={isActive ? 0 : -1}
              onClick={() => setActive(tab.id)}
              className={[
                'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition-colors',
                isActive
                  ? 'bg-accent/10 font-medium text-accent'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              ].join(' ')}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`insight-panel-${active}`}
        aria-labelledby={`insight-tab-${active}`}
        tabIndex={0}
        className="scrollbar-slim min-h-0 flex-1 overflow-y-auto"
      >
        {active === 'summary' && <SummarySection documentId={documentId} onNavigate={onNavigate} />}
        {active === 'terms' && <TermsSection documentId={documentId} />}
        {active === 'highlights' && (
          <HighlightsSection documentId={documentId} onNavigate={onNavigate} />
        )}
        {active === 'reading' && <ReadingSection documentId={documentId} />}
        {active === 'vocabulary' && <VocabularySection documentId={documentId} />}
        {active === 'glossary' && <GlossarySection documentId={documentId} />}
        {active === 'chapters' && (
          <ChaptersSection
            documentId={documentId}
            onNavigate={onNavigate}
            onAcceptChapters={onAcceptChapters}
          />
        )}
        {active === 'tags' && <TagsSection documentId={documentId} />}
        {active === 'duplicates' && <DuplicatesSection documentId={documentId} />}
        {active === 'terminology' && <TerminologySection documentId={documentId} />}
        {active === 'quiz' && <QuizSection documentId={documentId} />}
      </div>
    </aside>
  );
}
