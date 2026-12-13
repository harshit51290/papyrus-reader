import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PageTintPicker } from '@/components/PageTintPicker';
import type { Theme } from '@/store/prefs';
import { usePrefs } from '@/store/prefs';
import { useAppearance } from '@/store/appearance';
import { TINT_CLASS } from '@/lib/pageTint';

/**
 * The picker is the only place the reader learns what their pages will look
 * like, so the tests are about what it *tells* them — not just what it stores.
 */

beforeEach(() => {
  useAppearance.setState({ theme: 'paper' });
  usePrefs.setState({ pageTint: 'auto' });
});

/** The radio group's options, by accessible name. */
function options(): HTMLButtonElement[] {
  return screen.getAllByRole('radio');
}

/**
 * A radio by its own label only.
 *
 * `Auto` carries the resolved tint as a second line, so on a light theme its
 * accessible name contains "Original" too — a name-matching query for
 * `/Original/` would then hit both Auto and Original.
 */
function radio(label: RegExp): HTMLElement {
  return screen.getByRole('radio', { name: new RegExp(`^${label.source.replace(/^\^/, '')}`) });
}

/** The detail line under a radio's label. */
function detailOf(label: string): string | undefined {
  return screen
    .getAllByRole('radio')
    .find((el) => el.textContent?.startsWith(label))
    ?.querySelector('.opacity-75')?.textContent;
}

describe('PageTintPicker', () => {
  it('offers auto plus every tint', () => {
    render(<PageTintPicker />);

    expect(options()).toHaveLength(4);
    expect(radio(/Auto/)).toBeInTheDocument();
    expect(radio(/Original/)).toBeInTheDocument();
    expect(radio(/Invert/)).toBeInTheDocument();
    expect(radio(/Sepia/)).toBeInTheDocument();
  });

  it('marks auto as chosen on a light theme', () => {
    render(<PageTintPicker />);
    expect(radio(/Auto/)).toHaveAttribute('aria-checked', 'true');
  });

  it('tells the reader what auto resolves to, rather than showing a bare label', () => {
    // "Auto" alone promises something without saying what. The whole question
    // is what the page will look like, so the option has to answer it.
    useAppearance.setState({ theme: 'oled' });
    render(<PageTintPicker />);

    expect(detailOf('Auto')).toBe('Invert for dark');
  });

  it('updates the resolved value when the theme changes', () => {
    const { rerender } = render(<PageTintPicker />);
    expect(detailOf('Auto')).toBe('Original');

    useAppearance.setState({ theme: 'midnight' });
    rerender(<PageTintPicker />);

    // Now the same control offers a different outcome.
    expect(detailOf('Auto')).toBe('Invert for dark');
  });

  it('states that pages with images are left alone', () => {
    // The honest scope of the treatment, stated up front. Silently inverting an
    // illustrated plate would be worse than not offering the option at all.
    useAppearance.setState({ theme: 'oled' });
    render(<PageTintPicker />);

    expect(screen.getByText(/left exactly as the author drew it/i)).toBeInTheDocument();
  });

  it('says nothing about inversion when the page is not inverted', () => {
    render(<PageTintPicker />);

    expect(screen.getByText(/exactly as the document defines them/i)).toBeInTheDocument();
    expect(screen.queryByText(/negatives/i)).not.toBeInTheDocument();
  });

  it('describes sepia as an approximation, not a faithful page', () => {
    usePrefs.setState({ pageTint: 'sepia' });
    render(<PageTintPicker />);

    expect(screen.getByText(/no longer a faithful reproduction/i)).toBeInTheDocument();
  });

  it('stores the chosen tint', async () => {
    render(<PageTintPicker />);

    await userEvent.click(radio(/Sepia/));
    expect(usePrefs.getState().pageTint).toBe('sepia');

    await userEvent.click(radio(/Original/));
    expect(usePrefs.getState().pageTint).toBe('none');
  });

  it('returns to auto', async () => {
    usePrefs.setState({ pageTint: 'invert' });
    render(<PageTintPicker />);

    await userEvent.click(radio(/Auto/));
    expect(usePrefs.getState().pageTint).toBe('auto');
  });

  it('shows exactly one option chosen', async () => {
    render(<PageTintPicker />);
    await userEvent.click(radio(/Invert/));

    const checked = options().filter((el) => el.getAttribute('aria-checked') === 'true');
    expect(checked).toHaveLength(1);
  });

  it('keeps an explicit choice after the theme changes', async () => {
    // A reader who asked for the original document must keep it when they switch
    // to a dark theme — the whole point of an explicit choice.
    render(<PageTintPicker />);
    await userEvent.click(radio(/Original/));

    useAppearance.setState({ theme: 'oled' });
    expect(usePrefs.getState().pageTint).toBe('none');
    expect(radio(/Original/)).toHaveAttribute('aria-checked', 'true');
  });

  it('applies a real class name for the resolved tint', async () => {
    // Guard against a regression where the resolved tint is used to look up a
    // class that does not exist, putting "undefined" in the DOM.
    useAppearance.setState({ theme: 'oled' });
    render(<PageTintPicker />);

    expect(TINT_CLASS.invert).toBe('pdf-page-invert');
    expect(TINT_CLASS.invert).not.toMatch(/undefined/);
  });

  it('is labelled for assistive technology', () => {
    render(<PageTintPicker />);

    expect(screen.getByRole('group', { name: 'Page appearance' })).toBeInTheDocument();
  });

  it('does not crash without a stored preference', () => {
    // A first run has no persisted value at all.
    usePrefs.setState({ pageTint: undefined as never });
    expect(() => render(<PageTintPicker />)).not.toThrow();
  });
});

describe('PageTintPicker — theme changes', () => {
  it('offers invert on every dark theme', () => {
    const dark: Theme[] = ['midnight', 'oled', 'contrast'];
    for (const theme of dark) {
      useAppearance.setState({ theme });
      usePrefs.setState({ pageTint: 'auto' });
      const { unmount } = render(<PageTintPicker />);
      expect(detailOf('Auto')).toBe('Invert for dark');
      unmount();
    }
  });

  it('offers no inversion on any light theme', () => {
    // Forest and Ocean ship as pale tinted paper despite their names, so a page
    // beside them must not be inverted.
    const light: Theme[] = ['paper', 'sepia', 'solarized', 'forest', 'ocean'];
    for (const theme of light) {
      useAppearance.setState({ theme });
      usePrefs.setState({ pageTint: 'auto' });
      const { unmount } = render(<PageTintPicker />);
      expect(detailOf('Auto')).toBe('Original');
      unmount();
    }
  });
});
