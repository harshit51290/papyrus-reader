import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WelcomeScreen } from '@/components/WelcomeScreen';

/**
 * The welcome screen answers three questions a new reader has: what does
 * this do, does it work offline, and will my machine be fast enough.
 *
 * The tests hold it to those three answers, and to one thing it must not
 * do: claim to know what the reader's computer can do. The hardware table is
 * a table of requirements, and the screen says so in the screen.
 */

describe('WelcomeScreen', () => {
  it('says what the app does', () => {
    render(<WelcomeScreen />);
    expect(screen.getByRole('heading', { name: 'Papyrus Reader' })).toBeInTheDocument();
    expect(screen.getByText(/keeps your documents on your own machine/i)).toBeInTheDocument();
    expect(screen.getByText(/searches every document/i)).toBeInTheDocument();
  });

  it('says that it works without an internet connection', () => {
    render(<WelcomeScreen />);
    expect(
      screen.getByRole('heading', { name: /works without an internet connection/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/never leave this machine/i)).toBeInTheDocument();
  });

  it('explains what the voice pack is', () => {
    render(<WelcomeScreen />);
    expect(screen.getByRole('heading', { name: /what the voice pack is/i })).toBeInTheDocument();
    expect(screen.getByText(/only about 8\.5 MB/)).toBeInTheDocument();
    expect(screen.getByText(/downloads once/i)).toBeInTheDocument();
  });

  it('gives the hardware requirements as a table', () => {
    render(<WelcomeScreen />);
    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();

    // Every row says what the reader wants to do and what it needs.
    expect(screen.getByText('Read, search and annotate')).toBeInTheDocument();
    expect(screen.getByText(/Any computer from the last ten years/)).toBeInTheDocument();
    expect(screen.getByText('Hear the document read aloud')).toBeInTheDocument();
    expect(screen.getByText(/4 GB of memory/)).toBeInTheDocument();
    expect(screen.getByText('Hear it even more smoothly')).toBeInTheDocument();
    expect(screen.getByText(/gaming graphics card/)).toBeInTheDocument();
  });

  it('says the table is not a measurement of the reader’s machine', () => {
    render(<WelcomeScreen />);
    expect(screen.getByText(/never checks your computer/i)).toBeInTheDocument();
  });

  it('lets the reader start reading', async () => {
    const onFinish = vi.fn();
    render(<WelcomeScreen onFinish={onFinish} />);
    await userEvent.click(screen.getByText('Start reading'));
    expect(onFinish).toHaveBeenCalled();
  });

  it('works without a finish handler', async () => {
    render(<WelcomeScreen />);
    await userEvent.click(screen.getByText('Start reading'));
    expect(screen.getByRole('dialog', { name: /welcome to papyrus reader/i })).toBeInTheDocument();
  });
});
