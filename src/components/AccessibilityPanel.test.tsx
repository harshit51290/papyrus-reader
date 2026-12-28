import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccessibilityPanel } from '@/components/AccessibilityPanel';
import { DEFAULT_SHORTCUTS } from '@/lib/accessibility';
import { useAccessibility } from '@/store/accessibility';
import { useAppearance } from '@/store/appearance';

/**
 * The panel is judged by two things a reader can observe: what the panel
 * says, and what the document looks like afterwards. The second one is the
 * one that matters - a setting that stores but does not apply is a setting
 * that does not exist.
 */

beforeEach(() => {
  useAppearance.setState({ theme: 'paper' });
  useAccessibility.setState({
    focusRulerEnabled: false,
    focusRulerHeight: 28,
    dyslexiaSpacing: false,
    readingFont: 'default',
    fontScale: 1,
    cursorScale: 'default',
    reducedMotion: false,
    focusVisible: false,
    animationSpeed: 1,
    stickyKeysFriendly: false,
    colorblindSafePalette: false,
    shortcuts: { ...DEFAULT_SHORTCUTS },
    activeProfile: 'default',
    reminders: {
      eye: { kind: 'eye', intervalMinutes: 20, enabled: false },
      posture: { kind: 'posture', intervalMinutes: 45, enabled: false },
      water: { kind: 'water', intervalMinutes: 60, enabled: false },
      blueLight: { kind: 'blueLight', intervalMinutes: 60, enabled: false },
    },
    reminderFiredAt: { eye: null, posture: null, water: null, blueLight: null },
    dailyUsage: {},
    sessionLimitMinutes: 0,
    simplifiedUi: false,
    bigTouch: false,
    safeMode: false,
    ambientIlluminance: null,
  });

  document.documentElement.removeAttribute('data-dyslexia-spacing');
  document.documentElement.removeAttribute('data-font-scale');
  document.documentElement.removeAttribute('data-reduced-motion');
  document.documentElement.removeAttribute('data-cursor-scale');
  document.documentElement.style.removeProperty('--font-scale');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AccessibilityPanel', () => {
  it('has a section for every group', () => {
    render(<AccessibilityPanel />);

    for (const heading of [
      'Vision',
      'Motion',
      'Navigation',
      'Health',
      'Usage',
      'Privacy & safety',
    ]) {
      expect(screen.getByText(heading)).toBeInTheDocument();
    }
  });

  it('applies dyslexia spacing to the document and takes it away again', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('switch', { name: 'Dyslexia spacing' }));
    expect(document.documentElement.getAttribute('data-dyslexia-spacing')).toBe('true');

    await userEvent.click(screen.getByRole('switch', { name: 'Dyslexia spacing' }));
    // A leftover attribute after the reader turns it off is a bug they cannot
    // see: the text still looks spaced.
    expect(document.documentElement.hasAttribute('data-dyslexia-spacing')).toBe(false);
  });

  it('applies the reading font to the document', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Dyslexia-friendly' }));
    expect(document.documentElement.getAttribute('data-reading-font')).toBe('dyslexic');

    await userEvent.click(screen.getByRole('radio', { name: 'As the document' }));
    expect(document.documentElement.hasAttribute('data-reading-font')).toBe(false);
  });

  it('applies the font scale, and clears it when the reader turns it off', async () => {
    render(<AccessibilityPanel />);

    const slider = screen.getByLabelText('Text size');
    fireEvent.change(slider, { target: { value: '1.5' } });

    expect(document.documentElement.getAttribute('data-font-scale')).toBe('1.5');
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1.5');

    fireEvent.change(slider, { target: { value: '1' } });
    expect(document.documentElement.hasAttribute('data-font-scale')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('');
  });

  it('applies the cursor scale to the document', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'large' }));
    expect(document.documentElement.getAttribute('data-cursor-scale')).toBe('large');

    await userEvent.click(screen.getByRole('radio', { name: 'default' }));
    expect(document.documentElement.hasAttribute('data-cursor-scale')).toBe(false);
  });

  it('applies reduced motion to the document', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('switch', { name: 'Reduced motion' }));
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');
  });

  it('applies keyboard-only mode to the document', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('switch', { name: 'Keyboard-only mode' }));
    expect(document.documentElement.getAttribute('data-focus-visible')).toBe('true');
  });

  it('proves the current theme is readable rather than asserting it', () => {
    render(<AccessibilityPanel />);

    expect(screen.getByText(/Contrast of the paper theme/i)).toBeInTheDocument();
    // Said plainly: readable or not, without ratios or standard names.
    expect(screen.getByText(/Text is easy to read on this paper colour/)).toBeInTheDocument();
    expect(screen.queryByText(/WCAG/)).toBeNull();
  });

  it('offers the colourblind-safe palette', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(
      screen.getByRole('switch', { name: /Colourblind-safe highlight palette/i }),
    );
    expect(useAccessibility.getState().colorblindSafePalette).toBe(true);
  });

  it('turns a reminder on', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('switch', { name: '20-20-20 eye break' }));
    expect(useAccessibility.getState().reminders.eye.enabled).toBe(true);
  });

  it('sets a session limit', () => {
    render(<AccessibilityPanel />);

    fireEvent.change(screen.getByLabelText('Session limit'), { target: { value: '45' } });
    expect(useAccessibility.getState().sessionLimitMinutes).toBe(45);
  });

  it('warns a reader reading in the dark at night', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 1, 23, 30));
    useAppearance.setState({ theme: 'midnight' });

    render(<AccessibilityPanel />);

    expect(screen.getByText(/reading in the dark/i)).toBeInTheDocument();
  });

  it('says nothing about the dark in the daytime', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 1, 12, 0));
    useAppearance.setState({ theme: 'midnight' });

    render(<AccessibilityPanel />);

    expect(screen.queryByText(/reading in the dark/i)).not.toBeInTheDocument();
  });

  it('shows the reading the reader has done', () => {
    act(() => {
      useAccessibility.getState().recordReading(30, 12);
    });
    render(<AccessibilityPanel />);

    expect(screen.getByText('30')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('says so when there is no reading to show', () => {
    render(<AccessibilityPanel />);

    expect(screen.getByText(/No reading recorded yet/i)).toBeInTheDocument();
  });

  it('opens the shortcut editor', async () => {
    render(<AccessibilityPanel />);

    expect(screen.queryByText('Next page')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit the shortcuts' }));
    expect(screen.getByText('Next page')).toBeInTheDocument();
  });

  it('applies a shortcut profile', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Vim' }));
    expect(useAccessibility.getState().activeProfile).toBe('vim');
    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('j');
  });

  it('applies the privacy and safety settings to the document', async () => {
    render(<AccessibilityPanel />);

    await userEvent.click(screen.getByRole('switch', { name: 'Simplified interface' }));
    await userEvent.click(screen.getByRole('switch', { name: 'Big touch targets' }));
    await userEvent.click(screen.getByRole('switch', { name: 'Safe mode' }));

    expect(document.documentElement.getAttribute('data-simplified-ui')).toBe('true');
    expect(document.documentElement.getAttribute('data-big-touch')).toBe('true');
    expect(document.documentElement.getAttribute('data-safe-mode')).toBe('true');
  });
});
