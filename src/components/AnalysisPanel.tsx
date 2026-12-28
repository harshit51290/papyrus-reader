import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Braces,
  ClipboardCopy,
  Code2,
  FileCheck2,
  ListTree,
  Network,
  Scale,
  Sparkles,
  Table2,
  Tags,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  analysisAutoIndex,
  analysisClaims,
  analysisExtractCitations,
  analysisRelatedConcepts,
  analysisPaperChecklist,
  analysisSentiment,
  analysisSuggestCollections,
  detectCodeBlocks,
  detectTables,
  toApa,
  toBibtex,
  toCsv,
  toMla,
} from '@/lib/documentAnalysis';
import type {
  Citation,
  Claim,
  ClaimKind,
  CodeBlock,
  CollectionSuggestion,
  IndexEntry,
  PaperCheck,
  RelatedConcept,
  Sentiment,
  Table,
} from '@/lib/documentAnalysis';
import type { Insight } from '@/lib/insight';
import { getCurrentDocument } from '@/lib/pdfDocumentRegistry';

/**
 * The document-analysis surface.
 *
 * Every analysis here is computed locally: the Rust core reads the document's
 * indexed text, and the browser reads the page geometry for the two analyses
 * that need positions. No model, no network, no download.
 *
 * The panel loads **one analysis at a time** — the reader asked for the
 * index, so the index is what gets computed.
 */

// ── Tabs ───────────────────────────────────────────────────────────────

/** The analyses the panel offers, one per tab. */
type AnalysisTab =
  | 'concepts'
  | 'collections'
  | 'sentiment'
  | 'claims'
  | 'tables'
  | 'code'
  | 'index'
  | 'citations'
  | 'checklist';

interface TabDefinition {
  readonly id: AnalysisTab;
  readonly label: string;
  readonly Icon: LucideIcon;
}

const TABS: readonly TabDefinition[] = [
  { id: 'concepts', label: 'Concepts', Icon: Network },
  { id: 'collections', label: 'Collections', Icon: Tags },
  { id: 'sentiment', label: 'Sentiment', Icon: Scale },
  { id: 'claims', label: 'Claims', Icon: Sparkles },
  { id: 'tables', label: 'Tables', Icon: Table2 },
  { id: 'code', label: 'Code', Icon: Code2 },
  { id: 'index', label: 'Index', Icon: ListTree },
  { id: 'citations', label: 'Citations', Icon: Braces },
  { id: 'checklist', label: 'Checklist', Icon: FileCheck2 },
];

// ── Load state ─────────────────────────────────────────────────────────

/**
 * The state of one analysis.
 *
 * A union, not a bag of optionals: "still loading", "failed" and "loaded"
 * are different facts and the panel has to say a different thing for each.
 */
type LoadState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded'; readonly value: T }
  | { readonly kind: 'failed'; readonly message: string };

/** The message of a thrown value, whatever it was. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * The shared chrome of a section: loading, failure, "no text", or the
 * analysis itself.
 *
 * The analyses the Rust core answers arrive as an {@link Insight}: they can
 * say "there was no text to analyse", which is a different fact from "the
 * analysis ran and found nothing".
 */
function Section<T>(props: {
  state: LoadState<Insight<T>>;
  children: (value: T) => ReactNode;
}): ReactNode {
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
  const insight = state.value;
  if (insight.status === 'no_text') {
    return (
      <p className="px-3 py-3 text-xs text-muted-foreground">
        This document has no indexed text yet. Open it once so its pages are read, then come back.
      </p>
    );
  }
  return <>{children(insight.value)}</>;
}

/**
 * The shared chrome of a section whose value is not an {@link Insight}.
 *
 * The table and code detectors read the page geometry in the browser, so
 * there is no "no text" arm to report: they either found something or they
 * did not.
 */
function ValueSection<T>(props: {
  state: LoadState<T>;
  children: (value: T) => ReactNode;
}): ReactNode {
  const { state, children } = props;
  if (state.kind === 'failed') {
    return (
      <p role="alert" className="px-3 py-3 text-xs text-destructive">
        {state.message}
      </p>
    );
  }
  if (state.kind === 'loading') {
    return <p className="px-3 py-3 text-xs text-muted-foreground">Reading the pages…</p>;
  }
  return <>{children(state.value)}</>;
}

/** The message shown when an analysis ran and found nothing. */
function Empty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-3 text-xs text-muted-foreground">{children}</p>;
}

/** A page number as the reader sees it. */
function pageLabel(page: number): string {
  if (!Number.isFinite(page) || page <= 0) return 'unknown page';
  return `p. ${Math.round(page)}`;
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

// ── The geometry-driven analyses ───────────────────────────────────────

/** How many pages the table and code detectors look at. */
const MAX_PAGES_SCANNED = 30;

/** One page's positioned text runs. */
interface PageItems {
  readonly pageNumber: number;
  readonly items: readonly unknown[];
}

/**
 * The open document's positioned text runs.
 *
 * The browser has the geometry and the Rust core does not, so the two
 * analyses that need positions are computed here. Only the first
 * {@link MAX_PAGES_SCANNED} pages are read: extracting the text of a
 * six-hundred-page book to find its tables is not something a reader asked
 * for.
 */
async function loadPageItems(): Promise<PageItems[]> {
  const document = getCurrentDocument();
  if (document === null) return [];
  const pages: PageItems[] = [];
  const count = Math.min(document.numPages, MAX_PAGES_SCANNED);
  for (let number = 1; number <= count; number += 1) {
    const page = await document.getPage(number);
    try {
      const content = await page.getTextContent();
      pages.push({
        pageNumber: number,
        // PDF.js also reports marked-content markers, which carry no text;
        // only the items with text are runs.
        items: content.items.flatMap((item) => {
          if (!('str' in item)) return [];
          return [
            {
              str: item.str,
              transform: item.transform,
              width: item.width,
              fontName: item.fontName,
              pageNumber: number,
            },
          ];
        }),
      });
    } finally {
      page.cleanup();
    }
  }
  return pages;
}

// ── Sections ───────────────────────────────────────────────────────────

function ConceptsSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<RelatedConcept[]>>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisRelatedConcepts({ documentId, limit: 10 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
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
      {(concepts) =>
        concepts.length === 0 ? (
          <Empty>No term in this document appears on enough pages to travel with another.</Empty>
        ) : (
          <>
            <ul className="px-3 py-2">
              {concepts.map((concept) => (
                <li
                  key={concept.term}
                  className="border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <p className="text-xs font-medium text-foreground">{concept.term}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                    {concept.related.map(([term, weight]) => (
                      <span key={term} className="mr-2 inline-block">
                        {term} · {weight.toFixed(2)}
                      </span>
                    ))}
                  </p>
                  <span className="text-[10px] text-muted-foreground">
                    shared pages {concept.pages.map(pageLabel).join(', ')}
                  </span>
                </li>
              ))}
            </ul>
            <p className="px-3 pb-3 text-[10px] leading-relaxed text-muted-foreground">
              A co-occurrence weight: how much the two terms&apos; pages overlap. It is not a
              similarity — nothing here knows what a word means.
            </p>
          </>
        )
      }
    </Section>
  );
}

function CollectionsSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<CollectionSuggestion[]>>>({
    kind: 'loading',
  });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisSuggestCollections({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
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
      {(suggestions) =>
        suggestions.length === 0 ? (
          <Empty>
            No collection in the library matches this document&apos;s title, author or tags.
          </Empty>
        ) : (
          <ul className="px-3 py-2">
            {suggestions.map((suggestion) => (
              <li
                key={suggestion.name}
                className="border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <p className="text-xs font-medium text-foreground">{suggestion.name}</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {suggestion.reason}
                </p>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function SentimentSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<Sentiment>>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisSentiment({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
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
      {(sentiment) => (
        <div className="px-3 py-2">
          <p className="text-sm font-medium text-foreground">
            {sentiment.score >= 0 ? '+' : ''}
            {sentiment.score.toFixed(2)}
          </p>
          <dl className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
            <div className="flex justify-between gap-2">
              <dt>Positive words</dt>
              <dd className="tabular-nums text-foreground">{sentiment.positive_hits}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Negative words</dt>
              <dd className="tabular-nums text-foreground">{sentiment.negative_hits}</dd>
            </div>
          </dl>
          <p className="mt-3 text-[10px] leading-relaxed text-muted-foreground">
            A word-list score: a fixed English lexicon, counted. It measures the words the document
            chose, not the author&apos;s opinion, and it is not a model.
          </p>
        </div>
      )}
    </Section>
  );
}

function ClaimsSection(props: { documentId: string; onNavigate?: (page: number) => void }) {
  const { documentId, onNavigate } = props;
  const [state, setState] = useState<LoadState<Insight<Claim[]>>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisClaims({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const kindLabel: Record<ClaimKind, string> = {
    claim: 'Claim',
    evidence: 'Evidence',
    hedge: 'Hedge',
  };

  return (
    <Section state={state}>
      {(claims) =>
        claims.length === 0 ? (
          <Empty>No sentence in this document carries an argument marker.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {claims.map((claim) => (
              <li
                key={`${claim.page_number}-${claim.text}`}
                className="border-b border-border-subtle py-1.5 last:border-b-0"
              >
                <button
                  type="button"
                  onClick={() => onNavigate?.(claim.page_number)}
                  className="block w-full text-left text-xs leading-relaxed text-foreground hover:text-accent"
                >
                  {claim.text}
                </button>
                <span className="text-[10px] text-muted-foreground">
                  {kindLabel[claim.kind]} · marker{' '}
                  <span className="font-medium text-foreground">{claim.marker}</span>
                  {' · '}
                  {pageLabel(claim.page_number)}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

function TablesSection({ documentId }: { documentId: string }) {
  const [state, setState] = useState<LoadState<Table[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    loadPageItems()
      .then((pages) => {
        if (!live) return;
        const tables = pages.flatMap((page) => detectTables(page.items));
        setState({ kind: 'loaded', value: tables });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <ValueSection state={state}>
      {(tables) =>
        tables.length === 0 ? (
          <Empty>
            No table was found in the pages that were read. A table is columns that line up, so one
            is only reported when the positions agree.
          </Empty>
        ) : (
          <ul className="px-3 py-2">
            {tables.map((table, index) => (
              <li
                key={`${table.page_number}-${index}`}
                className="border-b border-border-subtle py-2"
              >
                <p className="text-[11px] text-muted-foreground">
                  {table.rows.length} rows · {pageLabel(table.page_number)}
                </p>
                <table className="mt-1 w-full border-collapse text-left text-[11px]">
                  <tbody>
                    {table.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {row.map((entry, cellIndex) => (
                          <td
                            key={cellIndex}
                            className="border border-border px-1 py-0.5 align-top text-foreground"
                          >
                            {entry.text}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <CopyButton label="Copy as CSV" text={toCsv(table)} />
              </li>
            ))}
          </ul>
        )
      }
    </ValueSection>
  );
}

function CodeSection({ documentId }: { documentId: string }) {
  const [state, setState] = useState<LoadState<CodeBlock[]>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    loadPageItems()
      .then((pages) => {
        if (!live) return;
        const blocks = pages.flatMap((page) => detectCodeBlocks(page.items));
        setState({ kind: 'loaded', value: blocks });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  return (
    <ValueSection state={state}>
      {(blocks) =>
        blocks.length === 0 ? (
          <Empty>
            No monospaced text was found in the pages that were read, so there is no code to report.
          </Empty>
        ) : (
          <ul className="px-3 py-2">
            {blocks.map((block, index) => (
              <li
                key={`${block.page_number}-${index}`}
                className="border-b border-border-subtle py-2"
              >
                <p className="text-[11px] text-muted-foreground">
                  {pageLabel(block.page_number)} · {block.lines.length} lines
                </p>
                {block.functions.length > 0 && (
                  <p className="mt-0.5 text-[11px] text-foreground">
                    defines {block.functions.join(', ')}
                  </p>
                )}
                <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-muted-foreground">
                  {block.text}
                </pre>
              </li>
            ))}
          </ul>
        )
      }
    </ValueSection>
  );
}

function IndexSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<IndexEntry[]>>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisAutoIndex({ documentId, limit: 100 })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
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
      {(entries) =>
        entries.length === 0 ? (
          <Empty>No term in this document appears on more than one page.</Empty>
        ) : (
          <ul className="px-3 py-2">
            {entries.map((entry) => (
              <li
                key={entry.term}
                className="flex items-baseline justify-between gap-2 border-b border-border-subtle py-1 last:border-b-0"
              >
                <span className="min-w-0 break-words text-xs text-foreground">{entry.term}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {entry.pages.map(pageLabel).join(', ')}
                </span>
              </li>
            ))}
          </ul>
        )
      }
    </Section>
  );
}

/** The reference styles the citations can be written in. */
type CitationStyle = 'bibtex' | 'apa' | 'mla';

const CITATION_STYLES: readonly CitationStyle[] = ['bibtex', 'apa', 'mla'];

function CitationsSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<Citation[]>>>({ kind: 'loading' });
  const [style, setStyle] = useState<CitationStyle>('bibtex');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisExtractCitations({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: 'failed', message: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, [documentId]);

  const citations =
    state.kind === 'loaded' && state.value.status === 'analysed' ? state.value.value : [];

  const formatted = citations.map((citation) => {
    switch (style) {
      case 'bibtex':
        return toBibtex(citation);
      case 'apa':
        return toApa(citation);
      case 'mla':
        return toMla(citation);
      default: {
        const _exhaustive: never = style;
        return _exhaustive;
      }
    }
  });

  const copy = async () => {
    const ok = await copyText(formatted.join('\n\n'));
    setCopied(ok);
  };

  return (
    <div>
      <div
        role="group"
        aria-label="Citation style"
        className="flex gap-1 border-b border-border px-3 py-2"
      >
        {CITATION_STYLES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === style}
            onClick={() => setStyle(option)}
            className={[
              'rounded px-2 py-0.5 text-[11px] transition-colors',
              option === style
                ? 'bg-accent/10 font-medium text-accent'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            ].join(' ')}
          >
            {option === 'bibtex' ? 'BibTeX' : option.toUpperCase()}
          </button>
        ))}
      </div>
      <Section state={state}>
        {(found) =>
          found.length === 0 ? (
            <Empty>
              No reference was found in this document&apos;s text. Nothing is guessed from a year
              mentioned in passing.
            </Empty>
          ) : (
            <ul className="px-3 py-2">
              {found.map((citation, index) => (
                <li
                  key={citation.key}
                  className="border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-foreground">
                    {formatted[index]}
                  </pre>
                  <span className="text-[10px] text-muted-foreground">
                    {pageLabel(citation.page_number)}
                  </span>
                </li>
              ))}
            </ul>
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
          {copied ? 'Copied' : 'Copy references'}
        </button>
      </div>
    </div>
  );
}

function ChecklistSection(props: { documentId: string }) {
  const { documentId } = props;
  const [state, setState] = useState<LoadState<Insight<PaperCheck[]>>>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    analysisPaperChecklist({ documentId })
      .then((insight) => {
        if (live) setState({ kind: 'loaded', value: insight });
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
      {(checks) =>
        checks.length === 0 ? (
          <Empty>There is nothing to check in this document.</Empty>
        ) : (
          <>
            <ul className="px-3 py-2">
              {checks.map((check) => (
                <li
                  key={check.id}
                  className="flex items-start justify-between gap-2 border-b border-border-subtle py-1.5 last:border-b-0"
                >
                  <div className="min-w-0">
                    <p className="text-xs text-foreground">
                      {check.present ? '✓ ' : '✗ '}
                      {check.label}
                    </p>
                    <p className="text-[10px] leading-relaxed text-muted-foreground">
                      {check.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="px-3 pb-3 text-[10px] leading-relaxed text-muted-foreground">
              A structural checklist: what the document has and has not got. It is not a judgement
              about the work.
            </p>
          </>
        )
      }
    </Section>
  );
}

/** A button that copies a piece of text, and says so when it has. */
function CopyButton(props: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyText(props.text);
    setCopied(ok);
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="mt-1 inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <ClipboardCopy className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
      {copied ? 'Copied' : props.label}
    </button>
  );
}

// ── Panel ──────────────────────────────────────────────────────────────

export interface AnalysisPanelProps {
  /** The document to analyse. */
  documentId: string;
  /** Called with the page to open when a line is clicked. */
  onNavigate?: (page: number) => void;
  onClose?: () => void;
}

/**
 * The document-analysis surface, in one panel.
 *
 * Every analysis is computed locally from the document itself: the Rust core
 * reads the indexed text, and the browser reads the page geometry for the
 * two analyses that need positions.
 */
export function AnalysisPanel({ documentId, onNavigate, onClose }: AnalysisPanelProps) {
  const [active, setActive] = useState<AnalysisTab>('concepts');

  if (documentId === '') return null;

  const ActiveIcon = TABS.find((tab) => tab.id === active)?.Icon ?? Sparkles;

  return (
    <aside
      aria-label="Document analysis"
      className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <div className="flex items-center gap-2">
          <ActiveIcon className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <h2 className="text-sm font-medium">Analysis</h2>
        </div>
        {onClose !== undefined && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close analysis panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </button>
        )}
      </div>

      <div
        role="tablist"
        aria-label="Analysis sections"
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
          document.getElementById(`analysis-tab-${target}`)?.focus();
        }}
        className="flex flex-wrap gap-1 border-b border-border px-2 py-1.5"
      >
        {TABS.map((tab) => {
          const Icon = tab.Icon;
          const isActive = tab.id === active;
          return (
            <button
              key={tab.id}
              id={`analysis-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={`analysis-panel-${tab.id}`}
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
        id={`analysis-panel-${active}`}
        aria-labelledby={`analysis-tab-${active}`}
        tabIndex={0}
        className="scrollbar-slim min-h-0 flex-1 overflow-y-auto"
      >
        {active === 'concepts' && <ConceptsSection documentId={documentId} />}
        {active === 'collections' && <CollectionsSection documentId={documentId} />}
        {active === 'sentiment' && <SentimentSection documentId={documentId} />}
        {active === 'claims' && <ClaimsSection documentId={documentId} onNavigate={onNavigate} />}
        {active === 'tables' && <TablesSection documentId={documentId} />}
        {active === 'code' && <CodeSection documentId={documentId} />}
        {active === 'index' && <IndexSection documentId={documentId} />}
        {active === 'citations' && <CitationsSection documentId={documentId} />}
        {active === 'checklist' && <ChecklistSection documentId={documentId} />}
      </div>
    </aside>
  );
}
