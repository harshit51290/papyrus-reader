import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InsightPanel } from '@/components/InsightPanel';
import * as insightApi from '@/lib/insightApi';

vi.mock('@/lib/insightApi', () => ({
  insightSummarize: vi.fn(async () => ({ status: 'no_text' })),
  insightKeyTerms: vi.fn(async () => ({ status: 'no_text' })),
  insightSuggestHighlights: vi.fn(async () => ({ status: 'no_text' })),
  insightReadingLevel: vi.fn(async () => ({ status: 'no_text' })),
  insightAutoGlossary: vi.fn(async () => ({ status: 'no_text' })),
  insightAutoChapters: vi.fn(async () => ({ status: 'no_text' })),
  insightSuggestTags: vi.fn(async () => ({ status: 'no_text' })),
  insightDuplicateParagraphs: vi.fn(async () => ({ status: 'no_text' })),
  insightTerminologyDrift: vi.fn(async () => ({ status: 'no_text' })),
  insightQuiz: vi.fn(async () => ({ status: 'no_text' })),
}));

function analysed<T>(value: T): { status: 'analysed'; value: T } {
  return { status: 'analysed', value };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('InsightPanel', () => {
  it('shows the summary lines and navigates to the page a line came from', async () => {
    vi.mocked(insightApi.insightSummarize).mockResolvedValue(
      analysed([
        { page_number: 4, text: 'Entropy measures disorder in a closed system.', score: 1.2 },
      ]),
    );
    const onNavigate = vi.fn();
    render(<InsightPanel documentId="doc-1" onNavigate={onNavigate} />);

    await screen.findByText('Entropy measures disorder in a closed system.');
    expect(screen.getByText('p. 4')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Entropy measures disorder in a closed system.'));
    expect(onNavigate).toHaveBeenCalledWith(4);
  });

  it('asks the backend for the length the reader picked', async () => {
    vi.mocked(insightApi.insightSummarize).mockResolvedValue(analysed([]));
    render(<InsightPanel documentId="doc-1" />);

    await screen.findByRole('button', { name: 'Brief' });
    await userEvent.click(screen.getByRole('button', { name: 'Brief' }));

    expect(insightApi.insightSummarize).toHaveBeenLastCalledWith({
      documentId: 'doc-1',
      length: 'brief',
    });
  });

  it('says a document with no indexed text has no analysis, rather than showing nothing', async () => {
    vi.mocked(insightApi.insightSummarize).mockResolvedValue({ status: 'no_text' });
    render(<InsightPanel documentId="doc-1" />);

    expect(await screen.findByText(/no indexed text/i)).toBeInTheDocument();
  });

  it('labels the reading level with what the number means', async () => {
    vi.mocked(insightApi.insightReadingLevel).mockResolvedValue(
      analysed({
        grade: 11.4,
        sentences: 88,
        words: 1204,
        syllables: 1990,
        difficult_words: ['thermodynamics'],
      }),
    );
    render(<InsightPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Reading' }));

    expect(await screen.findByText('Grade 11.4 (US school year)')).toBeInTheDocument();
    expect(screen.getByText('moderate')).toBeInTheDocument();
    expect(screen.getByText('1,204')).toBeInTheDocument();
    expect(screen.getByText('thermodynamics')).toBeInTheDocument();
  });

  it('reports an accepted chapter upward rather than applying it itself', async () => {
    vi.mocked(insightApi.insightAutoChapters).mockResolvedValue(
      analysed([
        { title: 'Chapter 3', page_number: 7, confidence: 0.85 },
        { title: 'Chapter 4', page_number: 11, confidence: 0.72 },
      ]),
    );
    const onAcceptChapters = vi.fn();
    render(<InsightPanel documentId="doc-1" onAcceptChapters={onAcceptChapters} />);

    await userEvent.click(screen.getByRole('tab', { name: 'Chapters' }));

    await screen.findByText('Chapter 3');
    await userEvent.click(screen.getByRole('button', { name: 'Accept chapter Chapter 3' }));

    expect(onAcceptChapters).toHaveBeenCalledWith([
      { title: 'Chapter 3', page_number: 7, confidence: 0.85 },
    ]);
  });

  it('shows the tags it was given, deduplicated and sorted', async () => {
    vi.mocked(insightApi.insightSuggestTags).mockResolvedValue(
      analysed(['entropy', 'thermodynamics', 'entropy']),
    );
    render(<InsightPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Tags' }));

    expect(await screen.findByText('entropy')).toBeInTheDocument();
    expect(screen.getByText('thermodynamics')).toBeInTheDocument();
    expect(screen.getAllByText('entropy')).toHaveLength(1);
  });

  it('shows a duplicate paragraph on both pages', async () => {
    vi.mocked(insightApi.insightDuplicateParagraphs).mockResolvedValue(
      analysed([
        {
          first_page: 2,
          duplicate_page: 4,
          preview:
            'The theory of relativity changed the way physicists think about space and time.',
        },
      ]),
    );
    render(<InsightPanel documentId="doc-1" />);

    await userEvent.click(screen.getByRole('tab', { name: 'Duplicates' }));

    expect(
      await screen.findByText(
        'The theory of relativity changed the way physicists think about space and time.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('p. 2 → repeated on p. 4')).toBeInTheDocument();
  });

  it('renders nothing when no document is open', () => {
    const { container } = render(<InsightPanel documentId="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
