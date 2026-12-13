/**
 * Click-to-define rendering (feature 437).
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlossLookup } from '@/components/GlossLookup';

describe('GlossLookup', () => {
  it('renders words as lookup buttons and punctuation as plain text', () => {
    const onTerm = vi.fn();
    const { container } = render(<GlossLookup text="a formal ceremony" onTerm={onTerm} />);
    expect(screen.getByRole('button', { name: 'Look up formal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Look up ceremony' })).toBeInTheDocument();
    // Two word buttons, two inert text runs, and a sentence of spacing between.
    expect(container.textContent).toBe('a formal ceremony');
  });

  it('calls onTerm with the clicked word', async () => {
    const user = userEvent.setup();
    const onTerm = vi.fn();
    render(<GlossLookup text="a ceremony" onTerm={onTerm} />);
    await user.click(screen.getByRole('button', { name: 'Look up ceremony' }));
    expect(onTerm).toHaveBeenCalledTimes(1);
    expect(onTerm).toHaveBeenCalledWith('ceremony');
  });

  it('does not make punctuation or numbers clickable', () => {
    const onTerm = vi.fn();
    render(<GlossLookup text="2 + 2 = 4" onTerm={onTerm} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
