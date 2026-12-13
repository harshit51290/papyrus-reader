import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReadingModesBar, type ReadingModesBarProps } from '@/components/ReadingModesBar';
import { estimateReadingTime, wordCount, wordsPerMinute } from '@/lib/reading';

/**
 * The strip is a set of switches and a readout. What matters is that it
 * reports every change upward — it persists nothing itself — and that the
 * reading time it shows carries the speed it was computed with.
 */

const ESTIMATE = estimateReadingTime(wordCount(2500), wordsPerMinute(250));

function renderBar(overrides: Partial<ReadingModesBarProps> = {}) {
  const props: ReadingModesBarProps = {
    bionic: false,
    onBionicChange: vi.fn(),
    bionicIntensity: 1,
    onBionicIntensityChange: vi.fn(),
    focusMode: false,
    onFocusModeChange: vi.fn(),
    estimate: ESTIMATE,
    ...overrides,
  };
  const view = render(<ReadingModesBar {...props} />);
  return { props, ...view };
}

describe('ReadingModesBar', () => {
  it('shows the word count', () => {
    renderBar();
    expect(screen.getByText('2,500 words')).toBeInTheDocument();
  });

  it('shows the reading time with the speed it assumes', () => {
    // "10 min" on its own is not information: the minutes depend on the
    // speed they were computed with.
    renderBar();
    expect(screen.getByText('10 min at 250 wpm')).toBeInTheDocument();
  });

  it('turns bionic reading on and off', async () => {
    const { props } = renderBar();
    await userEvent.click(screen.getByRole('button', { name: 'Bionic reading' }));
    expect(props.onBionicChange).toHaveBeenCalledWith(true);
  });

  it('marks bionic reading as on when it is on', () => {
    renderBar({ bionic: true });
    expect(screen.getByRole('button', { name: 'Bionic reading' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('shows the intensity slider only while bionic reading is on', () => {
    const { rerender, props } = renderBar();
    expect(screen.queryByRole('slider', { name: 'Bionic intensity' })).not.toBeInTheDocument();

    rerender(<ReadingModesBar {...props} bionic />);
    expect(screen.getByRole('slider', { name: 'Bionic intensity' })).toBeInTheDocument();
  });

  it('reports a new intensity upward', () => {
    const { props } = renderBar({ bionic: true });
    const slider = screen.getByRole('slider', { name: 'Bionic intensity' });
    fireEvent.change(slider, { target: { value: '40' } });
    expect(props.onBionicIntensityChange).toHaveBeenCalledWith(0.4);
  });

  it('shows the current intensity', () => {
    renderBar({ bionic: true, bionicIntensity: 0.4 });
    expect(screen.getByText('40%')).toBeInTheDocument();
  });

  it('turns focus mode on and off', async () => {
    const { props } = renderBar();
    await userEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
    expect(props.onFocusModeChange).toHaveBeenCalledWith(true);
  });

  it('marks focus mode as on when it is on', () => {
    renderBar({ focusMode: true });
    expect(screen.getByRole('button', { name: 'Focus mode' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('offers the speed reader only when there is somewhere to go', async () => {
    const { props, rerender } = renderBar();
    expect(screen.queryByRole('button', { name: 'Speed read' })).not.toBeInTheDocument();

    const onStartRsvp = vi.fn();
    rerender(<ReadingModesBar {...props} onStartRsvp={onStartRsvp} />);
    await userEvent.click(screen.getByRole('button', { name: 'Speed read' }));
    expect(onStartRsvp).toHaveBeenCalledTimes(1);
  });

  it('uses no raw colour values, so every theme still works', () => {
    const { container } = renderBar({ bionic: true });
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('is a labelled group', () => {
    renderBar();
    expect(screen.getByRole('group', { name: 'Reading modes' })).toBeInTheDocument();
  });
});
