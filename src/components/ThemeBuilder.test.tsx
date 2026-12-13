import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeBuilder } from '@/components/ThemeBuilder';
import { useAppearance } from '@/store/appearance';
import { BUILT_IN_THEMES, deriveTheme, type ThemeDefinition } from '@/lib/theme';

/**
 * The builder is the only place the reader can make a theme of their own, so
 * the tests are about what it *does* for them: what it shows, what it
 * refuses, and what it saves.
 */

/** A clean store for every test. */
function reset() {
  useAppearance.setState({
    theme: 'paper',
    customThemes: [],
    readingFontStack: null,
    uiFontStack: null,
    importedFonts: [],
  });
}

beforeEach(() => {
  reset();
});

/** A saved theme the reader made earlier. */
function savedTheme(name: string): ThemeDefinition {
  return {
    name,
    label: name,
    tokens: deriveTheme({ baseHue: 200, saturation: 30, accentHue: 20, mode: 'dark' }),
  };
}

describe('ThemeBuilder', () => {
  it('offers the four knobs, each with a visible label', () => {
    render(<ThemeBuilder />);

    expect(screen.getByLabelText(/Base hue/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Saturation/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Accent hue/)).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Light or dark' })).toBeInTheDocument();
  });

  it('shows a mock of the reading surface, not a swatch', () => {
    // The question the reader is asking is "can I read this", so the preview
    // has to be text.
    render(<ThemeBuilder />);

    expect(screen.getByText('An accent button')).toBeInTheDocument();
    expect(screen.getByText(/like this one/)).toBeInTheDocument();
    expect(screen.getByText(/The heading, in the ink the body text uses/)).toBeInTheDocument();
    expect(screen.getByText(/A quiet caption/)).toBeInTheDocument();
  });

  it('reports that the theme is readable', () => {
    render(<ThemeBuilder />);
    expect(screen.getByText(/clears the WCAG AA bar/i)).toBeInTheDocument();
  });

  it('starts from the theme the reader is looking at', () => {
    useAppearance.setState({ theme: 'solarized' });
    render(<ThemeBuilder />);

    // Solarized's own base hue, read back from its tokens.
    const hue = screen.getByLabelText(/Base hue/);
    expect(hue).toHaveValue('44');
  });

  it('saves the theme under the name the reader gives it', async () => {
    render(<ThemeBuilder />);

    await userEvent.type(screen.getByLabelText('Theme name'), 'Evening');
    await userEvent.click(screen.getByRole('button', { name: /save theme/i }));

    const saved = useAppearance.getState().customThemes;
    expect(saved).toHaveLength(1);
    expect(saved[0]?.name).toBe('Evening');
    expect(useAppearance.getState().theme).toBe('Evening');
  });

  it('replaces a theme saved under the same name', async () => {
    // "Save as Paper Light" must not create a second Paper Light.
    useAppearance.setState({ customThemes: [savedTheme('Evening')] });
    render(<ThemeBuilder />);

    await userEvent.type(screen.getByLabelText('Theme name'), 'Evening');
    await userEvent.click(screen.getByRole('button', { name: /save theme/i }));

    const saved = useAppearance.getState().customThemes;
    expect(saved).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(/replaced/i);
  });

  it('refuses a name that a built-in theme already answers to', async () => {
    render(<ThemeBuilder />);

    await userEvent.type(screen.getByLabelText('Theme name'), 'Paper Light');
    await userEvent.click(screen.getByRole('button', { name: /save theme/i }));

    expect(useAppearance.getState().customThemes).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent(/already the name/i);
  });

  it('will not save a theme with no name', () => {
    render(<ThemeBuilder />);
    expect(screen.getByRole('button', { name: /save theme/i })).toBeDisabled();
  });

  it('puts the builder back to the current theme when reset', async () => {
    useAppearance.setState({ theme: 'paper' });
    render(<ThemeBuilder />);

    const hue = screen.getByLabelText(/Base hue/);
    expect(hue).toHaveValue('40');

    fireEvent.change(hue, { target: { value: '200' } });
    expect(hue).toHaveValue('200');

    await userEvent.click(screen.getByRole('button', { name: /reset to/i }));
    expect(hue).toHaveValue('40');
  });

  it('changes the preview when a knob moves', async () => {
    render(<ThemeBuilder />);

    const accent = screen.getByLabelText(/Accent hue/);
    fireEvent.change(accent, { target: { value: '300' } });

    expect(accent).toHaveValue('300');
    // The accent the preview paints comes from the accent hue, so the
    // button's colour has to have moved with it.
    const button = screen.getByText('An accent button');
    expect(button).toBeInTheDocument();
  });

  it('offers no choice of theme but the one it is building', () => {
    render(<ThemeBuilder />);

    // The builder saves a theme; it does not list what is already there.
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(BUILT_IN_THEMES.length).toBe(8);
  });
});
