import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SettingsPage } from '@/components/SettingsPage';
import { usePrefs } from '@/store/prefs';
import { useLibrary } from '@/store/library';

/**
 * The settings page is judged by navigation and by what a switch changes.
 *
 * The home list names one place per concern. Each place holds only its own
 * switches. A switch writes the same preference the toolbar writes, so the
 * assertion is on the store a reader's toolbar would read next.
 */

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn(async () => new Uint8Array()),
}));

vi.mock('@/components/SystemPanel', () => ({
  SystemPanel: () => <p>System and diagnostics stub</p>,
}));

vi.mock('@/lib/libraryApi', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/libraryApi')>();
  return {
    ...original,
    libraryExtendedStats: vi.fn(async () => ({
      total_documents: 3,
      total_pages: 300,
      pages_read: 42,
      minutes_listened: 15,
      documents_read: 1,
      documents_reading: 1,
      documents_unread: 1,
      streak: { current: 2, longest: 5, days: [] },
      days: [],
    })),
    libraryReadingGoals: vi.fn(async () => null),
    libraryReadingStreak: vi.fn(async () => null),
  };
});

function resetPrefs(): void {
  usePrefs.setState({
    focusMode: false,
    bionicReading: false,
    readingFontSize: 18,
    statusBarOpen: true,
    clockInStatusBar: false,
    settingsPageOpen: true,
    settingsSection: 'home',
  });
}

beforeEach(() => {
  resetPrefs();
  useLibrary.setState({ extendedStats: null, goals: null });
});

describe('SettingsPage', () => {
  it('lists one place per concern on the home list', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    for (const place of ['Reading', 'Panels and bars', 'Statistics', 'System and diagnostics']) {
      expect(screen.getByRole('button', { name: new RegExp(place) })).toBeInTheDocument();
    }

    await user.click(screen.getByRole('button', { name: /Reading/ }));
    expect(screen.getByRole('heading', { name: 'Reading' })).toBeInTheDocument();
  });

  it('a reading switch writes the shared preference', async () => {
    const user = userEvent.setup();
    usePrefs.setState({ settingsSection: 'reading' });
    render(<SettingsPage />);

    const focus = screen.getByRole('switch', { name: 'Focus mode' });
    expect(focus).toHaveAttribute('aria-checked', 'false');
    await user.click(focus);
    expect(focus).toHaveAttribute('aria-checked', 'true');
    expect(usePrefs.getState().focusMode).toBe(true);

    const bold = screen.getByRole('switch', { name: 'Bold word beginnings' });
    await user.click(bold);
    expect(usePrefs.getState().bionicReading).toBe(true);
  });

  it('the text size stepper changes the reading size', async () => {
    const user = userEvent.setup();
    usePrefs.setState({ settingsSection: 'reading' });
    render(<SettingsPage />);

    await user.click(screen.getByRole('button', { name: 'Larger text' }));
    expect(usePrefs.getState().readingFontSize).toBe(19);
    await user.click(screen.getByRole('button', { name: 'Smaller text' }));
    expect(usePrefs.getState().readingFontSize).toBe(18);
  });

  it('turning the status bar off disables its clock switch', async () => {
    const user = userEvent.setup();
    usePrefs.setState({ settingsSection: 'panels' });
    render(<SettingsPage />);

    const clock = screen.getByRole('switch', { name: 'Clock in the status bar' });
    expect(clock).not.toBeDisabled();
    await user.click(screen.getByRole('switch', { name: 'Status bar' }));
    expect(usePrefs.getState().statusBarOpen).toBe(false);
    expect(clock).toBeDisabled();
  });

  it('statistics sit on their own page with the library numbers', async () => {
    usePrefs.setState({ settingsSection: 'statistics' });
    render(<SettingsPage />);

    expect(screen.getByRole('heading', { name: 'Statistics' })).toBeInTheDocument();
    expect(await screen.findByText('3 books')).toBeInTheDocument();
  });

  it('back returns home and close leaves the page', async () => {
    const user = userEvent.setup();
    usePrefs.setState({ settingsSection: 'reading' });
    render(<SettingsPage />);

    await user.click(screen.getByRole('button', { name: 'Back to settings' }));
    expect(usePrefs.getState().settingsSection).toBe('home');

    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(usePrefs.getState().settingsPageOpen).toBe(false);
    expect(usePrefs.getState().settingsSection).toBe('home');
  });
});
