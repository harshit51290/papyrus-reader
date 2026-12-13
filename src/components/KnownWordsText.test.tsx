import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KnownWordsText, KnownWordsControls } from '@/components/KnownWordsText';
import { useKnownWords } from '@/store/knownWords';

beforeEach(() => {
  useKnownWords.setState({
    myWords: new Set<string>(),
    knownEnabled: true,
    rareEnabled: false,
    rareThresholdRank: 10_000,
    rareTable: null,
  });
});

describe('KnownWordsText', () => {
  it('renders known words dimmed via className', () => {
    useKnownWords.setState({ myWords: new Set(['mitochondrion']) });
    const { container } = render(<KnownWordsText text="the mitochondrion sings" />);
    const dimmed = container.querySelectorAll('.known-word-dim');
    expect(dimmed).toHaveLength(1);
    expect(dimmed[0].textContent).toBe('mitochondrion');
  });

  it('renders the plain text untouched when both modes are off', () => {
    useKnownWords.setState({ knownEnabled: false, myWords: new Set(['mitochondrion']) });
    const { container } = render(<KnownWordsText text="the mitochondrion sings" />);
    expect(container.querySelectorAll('.known-word-dim')).toHaveLength(0);
    expect(container.textContent).toBe('the mitochondrion sings');
  });

  it('marks rare words only when a table is installed', () => {
    useKnownWords.setState({
      knownEnabled: false,
      rareEnabled: true,
      rareThresholdRank: 100,
      rareTable: new Map([
        ['the', 1],
        ['thru', 5000],
      ]),
    });
    const { container } = render(<KnownWordsText text="the thru" />);
    expect(container.querySelectorAll('.rare-word-mark')).toHaveLength(1);
    expect(container.querySelector('.rare-word-mark')?.textContent).toBe('thru');
  });

  it('marks nothing rare when the table is absent (feature 436 honesty)', () => {
    useKnownWords.setState({ knownEnabled: false, rareEnabled: true, rareTable: null });
    const { container } = render(<KnownWordsText text="the mitochondrion" />);
    expect(container.querySelectorAll('.rare-word-mark')).toHaveLength(0);
  });
});

describe('KnownWordsControls', () => {
  it('disables the rare toggle with an honest caption when no table is installed', () => {
    render(<KnownWordsControls />);
    const rare = screen.getByRole('checkbox', { name: /mark rare words/i });
    expect(rare).toBeDisabled();
    expect(screen.getByText(/needs a frequency list/i)).toBeInTheDocument();
  });

  it('enables the rare toggle once a table is installed', () => {
    useKnownWords.setState({ rareTable: new Map([['the', 1]]) });
    render(<KnownWordsControls />);
    expect(screen.getByRole('checkbox', { name: /mark rare words/i })).toBeEnabled();
  });

  it('counts and clears the list', async () => {
    useKnownWords.setState({ myWords: new Set(['alpha']) });
    const user = userEvent.setup();
    render(<KnownWordsControls />);
    expect(screen.getByText('1 word marked')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /clear list/i }));
    expect(useKnownWords.getState().myWords.size).toBe(0);
  });
});
