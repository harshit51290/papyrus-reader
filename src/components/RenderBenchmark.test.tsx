import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RenderBenchmark } from '@/components/RenderBenchmark';
import { getCurrentDocument } from '@/lib/pdfDocumentRegistry';

vi.mock('@/lib/pdfDocumentRegistry', () => ({
  getCurrentDocument: vi.fn(() => null),
}));

const mockedGetDocument = vi.mocked(getCurrentDocument);

/** The shape the benchmark uses from a PDF.js page. */
interface FakePage {
  getViewport: (options: { scale: number }) => { width: number; height: number };
  render: (params: { canvasContext: CanvasRenderingContext2D }) => { promise: Promise<void> };
}

/** A PDF.js page that renders in a fixed time and records that it was asked to. */
function fakePage(milliseconds: number, rendered: number[]): FakePage {
  return {
    getViewport: () => ({ width: 600, height: 800 }),
    render: (params: { canvasContext: CanvasRenderingContext2D }) => {
      rendered.push(params.canvasContext ? 1 : 0);
      return {
        promise: new Promise<void>((resolve) => {
          setTimeout(resolve, milliseconds);
        }),
      };
    },
  };
}

/** A document whose pages each take a known time to render. */
function fakeDocument(pageTimes: number[]) {
  const rendered: number[] = [];
  let page = 0;
  return {
    rendered,
    numPages: pageTimes.length,
    getPage: async (): Promise<FakePage> => {
      const time = pageTimes[page] ?? 1;
      page += 1;
      return fakePage(time, rendered);
    },
  };
}

describe('RenderBenchmark', () => {
  beforeEach(() => {
    mockedGetDocument.mockReset();
  });

  it('says so when there is no document to render', async () => {
    mockedGetDocument.mockReturnValue(null);
    render(<RenderBenchmark />);

    await userEvent.click(screen.getByRole('button', { name: 'Run the render benchmark' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Open a document first: there is nothing to render.',
    );
  });

  it('reports the median of the pages it rendered', async () => {
    const document = fakeDocument([5, 5, 5]);
    mockedGetDocument.mockReturnValue(document as unknown as ReturnType<typeof getCurrentDocument>);
    render(<RenderBenchmark />);

    await userEvent.click(screen.getByRole('button', { name: 'Run the render benchmark' }));

    await waitFor(() => {
      expect(screen.getByText('3 pages')).toBeInTheDocument();
    });
    expect(screen.getByText('Median page')).toBeInTheDocument();
    expect(document.rendered.length).toBe(3);
  });

  it('renders no more pages than the document has', async () => {
    const document = fakeDocument([1, 1]);
    mockedGetDocument.mockReturnValue(document as unknown as ReturnType<typeof getCurrentDocument>);
    render(<RenderBenchmark />);

    await userEvent.click(screen.getByRole('button', { name: 'Run the render benchmark' }));

    await waitFor(() => {
      expect(screen.getByText('2 pages')).toBeInTheDocument();
    });
    expect(document.rendered.length).toBe(2);
  });

  it('labels the button so a reader knows what it does', () => {
    mockedGetDocument.mockReturnValue(null);
    render(<RenderBenchmark />);

    expect(screen.getByRole('button', { name: 'Run the render benchmark' })).toBeInTheDocument();
  });
});
