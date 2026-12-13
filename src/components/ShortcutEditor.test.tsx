import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ShortcutEditor } from '@/components/ShortcutEditor';
import { DEFAULT_SHORTCUTS } from '@/lib/accessibility';
import { useAccessibility } from '@/store/accessibility';

/**
 * The editor is judged by what it does to the reader's bindings, not by how
 * it listens. Every test here ends with the binding stored, or not stored,
 * because that is the only thing the reader can observe.
 */

beforeEach(() => {
  useAccessibility.setState({
    shortcuts: { ...DEFAULT_SHORTCUTS },
    activeProfile: 'default',
  });
});

/** The button that starts recording the binding for a command. */
function recordButton(command: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(`Record the shortcut for ${command}`, 'i') });
}

/** The chord currently bound to a command, read off the row. */
function boundChord(command: string): string {
  const row = screen.getByText(command).closest('li');
  const key = row?.querySelector('kbd');
  return key?.textContent ?? '';
}

describe('ShortcutEditor', () => {
  it('lists every command with the chord it is bound to', () => {
    render(<ShortcutEditor />);

    expect(screen.getByText('Next page')).toBeInTheDocument();
    expect(screen.getByText('Command palette')).toBeInTheDocument();
    expect(boundChord('Command palette')).toBe('Ctrl+K');
  });

  it('groups the commands', () => {
    render(<ShortcutEditor />);

    expect(screen.getByRole('region', { name: 'Navigation' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'View' })).toBeInTheDocument();
  });

  it('records the keys the reader presses', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    // Ctrl+Shift+K, because plain Ctrl+K already belongs to the palette.
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true, shiftKey: true });

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('Mod+Shift+K');
    expect(boundChord('Next page')).toBe('Ctrl+Shift+K');
  });

  it('records a plain key', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(window, { key: 'j' });

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('j');
  });

  it('does not record a modifier pressed on its own', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true });

    // The reader is on their way to a chord, not finished with one.
    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });

  it('does not steal a key from a field the reader is typing in', async () => {
    render(
      <>
        <input aria-label="A field" />
        <ShortcutEditor />
      </>,
    );

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(screen.getByLabelText('A field'), { key: 'k', ctrlKey: true });

    // A global listener that swallows keystrokes is the classic way to break
    // a text input, and the reader's own keyboard handling guards for it.
    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });

  it('names the command a new chord would collide with', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    // Ctrl+K already belongs to the command palette.
    expect(screen.getByRole('alert')).toHaveTextContent('Already used by Command palette');
    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });

  it('applies a colliding chord when the reader says to', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await userEvent.click(screen.getByRole('button', { name: 'Use anyway' }));

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('Mod+K');
  });

  it('leaves the binding alone when the reader cancels', async () => {
    render(<ShortcutEditor />);

    await userEvent.click(recordButton('Next page'));
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });

  it('puts one command back to its shipped binding', async () => {
    useAccessibility.setState({ shortcuts: { ...DEFAULT_SHORTCUTS, 'nav.next-page': 'j' } });
    render(<ShortcutEditor />);

    await userEvent.click(
      screen.getByRole('button', { name: /Reset the shortcut for Next page/i }),
    );

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });

  it('puts every command back to its shipped binding', async () => {
    useAccessibility.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS, 'nav.next-page': 'j', 'view.find': 'Mod+G' },
    });
    render(<ShortcutEditor />);

    await userEvent.click(screen.getByRole('button', { name: 'Reset all' }));

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
    expect(useAccessibility.getState().shortcuts['view.find']).toBe(
      DEFAULT_SHORTCUTS['view.find'],
    );
  });

  it('puts every command back to the active profile', async () => {
    useAccessibility.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS, 'nav.next-page': 'j' },
      activeProfile: 'vim',
    });
    render(<ShortcutEditor />);

    await userEvent.click(
      screen.getByRole('button', { name: /Reset every shortcut to the vim profile/i }),
    );

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('j');
    expect(useAccessibility.getState().shortcuts['nav.first-page']).toBe('gg');
  });

  it('is usable from the keyboard alone', async () => {
    render(<ShortcutEditor />);

    const button = recordButton('Next page');
    button.focus();
    await userEvent.keyboard('{Enter}');

    // The button is a real button, so Enter starts recording.
    expect(screen.getByRole('button', { name: /Press keys the shortcut for Next page/i })).toBeInTheDocument();
  });

  it("does not steal the other shortcuts in the app", () => {
    // The editor listens for keys; the rest of the app must still hear them.
    // A key pressed while the editor is *not* recording changes nothing.
    render(<ShortcutEditor />);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(
      DEFAULT_SHORTCUTS['nav.next-page'],
    );
  });
});
