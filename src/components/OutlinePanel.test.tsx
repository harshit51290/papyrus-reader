import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OutlinePanel } from '@/components/OutlinePanel';
import type { OutlineEntry } from '@/lib/api';

const e = (title: string, page: number, level: number): OutlineEntry => ({
  title,
  page_number: page,
  level,
});

const nested: OutlineEntry[] = [
  e('Introduction', 1, 0),
  e('Background', 1, 1),
  e('Methods', 3, 0),
  e('Data', 4, 1),
];

describe('OutlinePanel', () => {
  it('renders nothing when the document has no outline', () => {
    const { container } = render(<OutlinePanel entries={[]} page={1} onNavigate={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists every entry', () => {
    render(<OutlinePanel entries={nested} page={1} onNavigate={vi.fn()} />);

    expect(screen.getByRole('navigation', { name: 'Table of contents' })).toBeInTheDocument();
    for (const entry of nested) {
      expect(screen.getByRole('button', { name: new RegExp(entry.title) })).toBeInTheDocument();
    }
  });

  it('shows the target page for each entry', () => {
    render(<OutlinePanel entries={nested} page={1} onNavigate={vi.fn()} />);

    const dataButton = screen.getByRole('button', { name: /Data/ });
    expect(dataButton).toHaveTextContent('4');
  });

  it('marks the entry governing the current page', () => {
    render(<OutlinePanel entries={nested} page={4} onNavigate={vi.fn()} />);

    // Page 4 falls under Data (page 4), the deepest match at or before it.
    const current = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-current') === 'true');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent('Data');
  });

  it('marks nothing when no entry has been reached', () => {
    render(<OutlinePanel entries={[e('Appendix', 90, 0)]} page={1} onNavigate={vi.fn()} />);

    const current = screen
      .getAllByRole('button')
      .filter((b) => b.getAttribute('aria-current') === 'true');
    expect(current).toHaveLength(0);
  });

  it('navigates to the entry page on click', async () => {
    const onNavigate = vi.fn();
    const user = userEvent.setup();

    render(<OutlinePanel entries={nested} page={1} onNavigate={onNavigate} />);
    await user.click(screen.getByRole('button', { name: /Methods/ }));

    expect(onNavigate).toHaveBeenCalledWith(3);
  });

  it('indents subsections relative to their chapter', () => {
    render(<OutlinePanel entries={nested} page={1} onNavigate={vi.fn()} />);

    const chapter = screen.getByRole('button', { name: /Methods/ });
    const section = screen.getByRole('button', { name: /Data/ });

    const chapterIndent = parseInt(chapter.style.paddingLeft, 10);
    const sectionIndent = parseInt(section.style.paddingLeft, 10);
    expect(sectionIndent).toBeGreaterThan(chapterIndent);
  });

  it('exposes the panel as a labelled navigation landmark', () => {
    render(<OutlinePanel entries={nested} page={1} onNavigate={vi.fn()} />);
    expect(screen.getByRole('navigation', { name: 'Table of contents' })).toBeVisible();
  });
});
