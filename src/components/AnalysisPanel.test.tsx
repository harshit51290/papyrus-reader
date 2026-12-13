import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnalysisPanel } from '@/components/AnalysisPanel';
import * as documentAnalysis from '@/lib/documentAnalysis';
import { getCurrentDocument } from '@/lib/pdfDocumentRegistry';

/**
 * The IPC half is mocked; the pure half — the table detector, the code
 * detector, the CSV writer and the citation formatters — runs for real,
 * because the panel's job is to show what they produce.
 */
vi.mock('@/lib/documentAnalysis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/documentAnalysis')>();
  return {
    ...actual,
    analysisRelatedConcepts: vi.fn(async () => ({ status: 'no_text' })),
    analysisSuggestCollections: vi.fn(async () => ({ status: 'no_text' })),
    analysisSentiment: vi.fn(async () => ({ status: 'no_text' })),
    analysisClaims: vi.fn(async () => ({ status: 'no_text' })),
    analysisAutoIndex: vi.fn(async () => ({ status: 'no_text' })),
    analysisExtractCitations: vi.fn(async () => ({ status: 'no_text' })),
    analysisPaperChecklist: vi.fn(async () => ({ status: 'no_text' })),
  };
});

vi.mock('@/lib/pdfDocumentRegistry', () => ({
  getCurrentDocument: vi.fn(() => null),
}));

function analysed<T>(value: T): { status: 'analysed'; value: T } {
  return { status: 'analysed', value };
}

/** One positioned text run, as PDF.js reports it. */
function run(text: string, x: number, y: number, width: number, fontName = 'Helvetica') {
  return {
    str: text,
    transform: [1, 0, 0, 1, x, y],
    width,
    fontName,
  };
}

/** A fake open document with one page of positioned text. */
function fakeDocument(items: unknown[]) {
  return {
    numPages: 1,
    getPage: vi.fn(async () => ({
      getTextContent: vi.fn(async () => ({ items })),
      cleanup: vi.fn(),
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCurrentDocument).mockReturnValue(null);
});

describe('AnalysisPanel', () => {
  it('shows the related concepts and says the weight is a co-occurrence', async () => {
    vi.mocked(documentAnalysis.analysisRelatedConcepts).mockResolvedValue(
      analysed([
        {
          term: 'entropy',
          related: [['system', 0.5]] as [string, number][],
          pages: [1, 2],
        },
      ]),
    );
    render(<AnalysisPanel documentId="doc-1" />);

    expect(await screen.findByText('entropy')).toBeInTheDocument();
    expect(screen.getByText(/co-occurrence weight/i)).toBeInTheDocument();
    expect(screen.getByText(/shared pages p\. 1, p\. 2/)).toBeInTheDocument();
  });

  it('says the sentiment score is a word list, because it is one', async () => {
    vi.mocked(documentAnalysis.analysisSentiment).mockResolvedValue(
      analysed({
        score: 0.25,
        positive_hits: 5,
        negative_hits: 3,
        method: 'lexicon',
      }),
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Sentiment' }));

    expect(await screen.findByText('+0.25')).toBeInTheDocument();
    expect(screen.getByText(/word-list score/i)).toBeInTheDocument();
  });

  it('shows a suggested collection with the rule that produced it', async () => {
    vi.mocked(documentAnalysis.analysisSuggestCollections).mockResolvedValue(
      analysed([
        {
          name: 'Lovelace Papers',
          reason: 'The author "Lovelace" appears in the collection name.',
        },
      ]),
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Collections' }));

    expect(await screen.findByText('Lovelace Papers')).toBeInTheDocument();
    expect(
      screen.getByText('The author "Lovelace" appears in the collection name.'),
    ).toBeInTheDocument();
  });

  it('shows a claim with the marker that decided it and navigates to its page', async () => {
    vi.mocked(documentAnalysis.analysisClaims).mockResolvedValue(
      analysed([
        {
          page_number: 7,
          text: 'Therefore the entropy of the system increases.',
          marker: 'therefore',
          kind: 'claim',
        },
      ]),
    );
    const onNavigate = vi.fn();
    render(<AnalysisPanel documentId="doc-1" onNavigate={onNavigate} />);

    await userEvent.click(screen.getByRole('tab', { name: 'Claims' }));

    const sentence = await screen.findByText('Therefore the entropy of the system increases.');
    expect(screen.getByText('therefore')).toBeInTheDocument();
    expect(screen.getByText(/Claim · marker/)).toBeInTheDocument();

    await userEvent.click(sentence);
    expect(onNavigate).toHaveBeenCalledWith(7);
  });

  it('shows the paper checklist and says it is not a judgement', async () => {
    vi.mocked(documentAnalysis.analysisPaperChecklist).mockResolvedValue(
      analysed([
        {
          id: 'abstract',
          label: 'Abstract',
          present: true,
          detail: 'An abstract heading is on page 1.',
        },
        {
          id: 'word_count',
          label: 'Word count (at least 1000)',
          present: false,
          detail: '42 words.',
        },
      ]),
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Checklist' }));

    expect(await screen.findByText('✓ Abstract')).toBeInTheDocument();
    expect(screen.getByText('✗ Word count (at least 1000)')).toBeInTheDocument();
    expect(screen.getByText(/not a judgement/i)).toBeInTheDocument();
  });

  it('writes the citations in the style the reader picked', async () => {
    vi.mocked(documentAnalysis.analysisExtractCitations).mockResolvedValue(
      analysed([
        {
          key: 'smith2020',
          authors: ['Smith, J.'],
          year: 2020,
          title: 'The title of the paper',
          raw: 'Smith, J. (2020). The title of the paper.',
          page_number: 4,
        },
      ]),
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Citations' }));

    expect(await screen.findByText(/@article\{smith2020,/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'APA' }));

    expect(
      await screen.findByText('Smith, J. (2020). The title of the paper.'),
    ).toBeInTheDocument();
  });

  it('finds a table from the positions and offers it as CSV', async () => {
    vi.mocked(getCurrentDocument).mockReturnValue(
      fakeDocument([
        run('Name', 50, 700, 40),
        run('Value', 200, 700, 50),
        run('Entropy', 50, 680, 70),
        run('42', 200, 680, 20),
      ]) as unknown as ReturnType<typeof getCurrentDocument>,
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Tables' }));

    expect(await screen.findByText('Entropy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy as CSV' })).toBeInTheDocument();
  });

  it('says a document with no monospaced text has no code blocks', async () => {
    vi.mocked(getCurrentDocument).mockReturnValue(
      fakeDocument([run('The cat sat on the mat.', 50, 700, 200)]) as unknown as ReturnType<
        typeof getCurrentDocument
      >,
    );
    render(<AnalysisPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Code' }));

    expect(await screen.findByText(/no monospaced text/i)).toBeInTheDocument();
  });

  it('says a document with no indexed text has no analysis, rather than showing nothing', async () => {
    vi.mocked(documentAnalysis.analysisRelatedConcepts).mockResolvedValue({ status: 'no_text' });
    render(<AnalysisPanel documentId="doc-1" />);

    expect(await screen.findByText(/no indexed text/i)).toBeInTheDocument();
  });

  it('renders nothing without a document', () => {
    const { container } = render(<AnalysisPanel documentId="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
