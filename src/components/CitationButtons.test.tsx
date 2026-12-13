import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Toaster } from 'react-hot-toast';
import { CitationButtons } from '@/components/CitationButtons';

/** The clipboard spy, installed after user-event replaces it. */
let writeText: ReturnType<typeof vi.fn>;

function setupUser() {
  const user = userEvent.setup();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return user;
}

beforeEach(() => {
  render(<Toaster />);
});

describe('CitationButtons (feature 507)', () => {
  it('renders one button per style (feature 506)', () => {
    render(<CitationButtons author="Le Guin, Ursula K." year={1969} page={12} />);
    expect(screen.getByRole('button', { name: 'Copy APA citation, page 12' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy MLA citation, page 12' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Copy Chicago citation, page 12' }),
    ).toBeInTheDocument();
  });

  it('copies the APA citation', async () => {
    const user = setupUser();
    render(<CitationButtons author="Ursula K. Le Guin" year={1969} page={12} />);
    await user.click(screen.getByRole('button', { name: 'Copy APA citation, page 12' }));
    expect(writeText).toHaveBeenCalledWith('(Le Guin, 1969, p. 12)');
  });

  it('copies the MLA citation', async () => {
    const user = setupUser();
    render(<CitationButtons author="Ursula K. Le Guin" year={1969} page={12} />);
    await user.click(screen.getByRole('button', { name: 'Copy MLA citation, page 12' }));
    expect(writeText).toHaveBeenCalledWith('(Le Guin 1969, p. 12)');
  });

  it('copies the Chicago citation', async () => {
    const user = setupUser();
    render(<CitationButtons author="Ursula K. Le Guin" year={1969} page={12} />);
    await user.click(screen.getByRole('button', { name: 'Copy Chicago citation, page 12' }));
    expect(writeText).toHaveBeenCalledWith('(Le Guin 1969, 12)');
  });

  it('says n.d. rather than inventing a year the document does not carry', async () => {
    const user = setupUser();
    render(<CitationButtons author="Le Guin, Ursula" year={null} page={7} />);
    await user.click(screen.getByRole('button', { name: 'Copy APA citation, page 7' }));
    expect(writeText).toHaveBeenCalledWith('(Le Guin, n.d., p. 7)');
  });

  it('reports a clipboard failure instead of failing silently', async () => {
    const user = userEvent.setup();
    writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(<CitationButtons author="Le Guin" year={1969} page={12} />);
    await user.click(screen.getByRole('button', { name: 'Copy APA citation, page 12' }));
    expect(await screen.findByText('Could not reach the clipboard')).toBeInTheDocument();
  });
});
