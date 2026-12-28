import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppearancePanel } from '@/components/AppearancePanel';
import { useAppearance } from '@/store/appearance';
import { usePrefs } from '@/store/prefs';
import { FONT_STACKS } from '@/lib/appearance';
import { deriveTheme } from '@/lib/theme';

/**
 * The panel is where the reader changes how the app looks, so the tests are
 * about what the app *does* afterwards: the store holds the choice, and the
 * document carries it.
 */

function reset() {
  useAppearance.setState({
    theme: 'paper',
    customThemes: [],
    readingFontStack: null,
    uiFontStack: null,
    importedFonts: [],
    texture: 'none',
    scrollbarStyle: 'default',
    animationSpeed: 'normal',
    animationEnabled: true,
    transparency: false,
    roundedCorners: true,
    sidebarPosition: 'left',
    toolbarPosition: 'top',
    cursorStyle: 'default',
    pageShadow: 'medium',
    iconTheme: 'outline',
    coverKind: 'book',
    coverQuality: 'medium',
    tabStyle: 'chrome',
    progressBarStyle: 'bar',
    alwaysShowPageNumbers: false,
    nightModeEnabled: false,
  });
  usePrefs.setState({ density: 'comfortable' });
}

beforeEach(() => {
  reset();
  document.documentElement.removeAttribute('data-animation');
  document.documentElement.removeAttribute('data-texture');
  document.documentElement.removeAttribute('data-scrollbar');
});

describe('AppearancePanel', () => {
  it('shows every section the reader can change something in', () => {
    render(<AppearancePanel />);

    for (const heading of ['Theme', 'Fonts', 'Layout', 'Motion', 'Page', 'Icons', 'Night mode']) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
  });

  it('offers the eighteen themes that ship with the app and filters light/dark', async () => {
    render(<AppearancePanel />);

    for (const label of [
      'Ember',
      'Glacier',
      'Midnight',
      'Lucide',
      'Lucide Dark',
      'Nord',
      'Dracula',
      'Catppuccin',
      'Latte',
      'Rosé',
      'Sage',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }

    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(screen.getByRole('button', { name: 'Lucide Dark' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Paper Light' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(screen.getByRole('button', { name: 'Lucide' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nord' })).not.toBeInTheDocument();
  });

  it('applies the theme the reader picks to the document', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('button', { name: 'Lucide Dark' }));

    expect(useAppearance.getState().theme).toBe('lucide-dark');
    expect(document.documentElement.dataset.theme).toBe('lucide-dark');

    await userEvent.click(screen.getByRole('button', { name: /Midnight/ }));

    expect(useAppearance.getState().theme).toBe('midnight');
    expect(document.documentElement.dataset.theme).toBe('midnight');
  });

  it('offers the theme the reader built, and can remove it again', async () => {
    useAppearance.setState({
      customThemes: [
        {
          name: 'Evening',
          label: 'Evening',
          tokens: deriveTheme({ baseHue: 20, saturation: 30, accentHue: 10, mode: 'dark' }),
        },
      ],
    });

    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('button', { name: 'Evening' }));
    expect(useAppearance.getState().theme).toBe('Evening');
    expect(document.documentElement.dataset.theme).toBe('Evening');

    await userEvent.click(screen.getByRole('button', { name: 'Delete the theme Evening' }));
    expect(useAppearance.getState().customThemes).toHaveLength(0);
  });

  it('writes a custom theme onto the document and takes it away again', async () => {
    useAppearance.setState({
      customThemes: [
        {
          name: 'Evening',
          label: 'Evening',
          tokens: deriveTheme({ baseHue: 20, saturation: 30, accentHue: 10, mode: 'dark' }),
        },
      ],
    });

    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('button', { name: 'Evening' }));
    // A custom theme has no stylesheet block, so its tokens are written
    // onto the root.
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('20 30% 11%');

    // Going back to a built-in theme has to take them away again, or the
    // picker is stuck on the last custom theme for good.
    await userEvent.click(screen.getByRole('button', { name: /Paper Light/ }));
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('');
    expect(document.documentElement.dataset.theme).toBe('paper');
  });

  it('opens the theme builder', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('button', { name: /build a theme/i }));
    expect(screen.getByLabelText(/Base hue/)).toBeInTheDocument();
  });

  it('changes the reading font', async () => {
    render(<AppearancePanel />);

    const select = screen.getByLabelText(/Reading font/);
    const mono = FONT_STACKS.find((font) => font.id === 'mono');
    expect(mono).toBeDefined();
    if (!mono) return;

    fireEvent.change(select, { target: { value: mono.stack } });

    expect(useAppearance.getState().readingFontStack).toBe(mono.stack);
    expect(document.documentElement.style.getPropertyValue('--font-serif')).toBe(mono.stack);
  });

  it('says that an imported font stays on this machine', () => {
    render(<AppearancePanel />);
    expect(screen.getByText(/available on this machine only/i)).toBeInTheDocument();
  });

  it('moves the sidebar and the toolbar', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Right' }));
    expect(useAppearance.getState().sidebarPosition).toBe('right');
    expect(document.documentElement.dataset.sidebarPosition).toBe('right');

    await userEvent.click(screen.getByRole('radio', { name: 'Bottom' }));
    expect(useAppearance.getState().toolbarPosition).toBe('bottom');
  });

  it('changes the density', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(usePrefs.getState().density).toBe('compact');
  });

  it('stops the animations and starts them again', async () => {
    render(<AppearancePanel />);

    const toggle = screen.getByLabelText(/^Animations/);

    await userEvent.click(toggle);
    expect(useAppearance.getState().animationEnabled).toBe(false);
    expect(document.documentElement.dataset.animation).toBe('off');

    await userEvent.click(toggle);
    expect(useAppearance.getState().animationEnabled).toBe(true);
    // The attribute has to go, not become something neutral: a leftover
    // `data-animation="off"` after the reader turned animations back on is
    // a bug they cannot see.
    expect(document.documentElement.hasAttribute('data-animation')).toBe(false);
  });

  it('leaves the animation speed alone when it is normal', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Fast' }));
    expect(document.documentElement.dataset.animationSpeed).toBe('fast');

    await userEvent.click(screen.getByRole('radio', { name: 'Normal' }));
    expect(document.documentElement.hasAttribute('data-animation-speed')).toBe(false);
  });

  it('leaves the texture and the scrollbar alone when they are off', async () => {
    render(<AppearancePanel />);

    const texture = within(screen.getByRole('radiogroup', { name: 'Background texture' }));
    const scrollbar = within(screen.getByRole('radiogroup', { name: 'Scrollbar' }));

    await userEvent.click(texture.getByRole('radio', { name: 'Paper grain' }));
    expect(document.documentElement.dataset.texture).toBe('paper');

    await userEvent.click(texture.getByRole('radio', { name: 'None' }));
    expect(document.documentElement.hasAttribute('data-texture')).toBe(false);

    await userEvent.click(scrollbar.getByRole('radio', { name: 'Thin' }));
    expect(document.documentElement.dataset.scrollbar).toBe('thin');

    await userEvent.click(scrollbar.getByRole('radio', { name: 'Default' }));
    expect(document.documentElement.hasAttribute('data-scrollbar')).toBe(false);
  });

  it('squares the corners off when the reader asks', async () => {
    render(<AppearancePanel />);

    const toggle = screen.getByLabelText(/Rounded corners/);
    await userEvent.click(toggle);

    expect(useAppearance.getState().roundedCorners).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('0px');
  });

  it('changes the page shadow', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Strong' }));
    expect(useAppearance.getState().pageShadow).toBe('strong');
    expect(document.documentElement.dataset.pageShadow).toBe('strong');
  });

  it('changes the icon theme', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByRole('radio', { name: 'Duotone' }));
    expect(useAppearance.getState().iconTheme).toBe('duotone');
    expect(document.documentElement.dataset.iconTheme).toBe('duotone');
  });

  it('arms the night-mode schedule', async () => {
    render(<AppearancePanel />);

    await userEvent.click(screen.getByLabelText(/Switch to a dark theme at night/));
    expect(useAppearance.getState().nightModeEnabled).toBe(true);
  });

  it('takes the night-mode window the reader set', async () => {
    render(<AppearancePanel />);

    const from = screen.getByLabelText(/From/);
    fireEvent.change(from, { target: { value: '21' } });

    expect(useAppearance.getState().nightModeStart).toBe(21);
  });

  it('says that a theme the reader built is never overwritten', () => {
    render(<AppearancePanel />);
    expect(screen.getByText(/never overwritten by the schedule/i)).toBeInTheDocument();
  });
});
