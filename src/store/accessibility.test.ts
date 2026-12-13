import { describe, expect, it, beforeEach } from 'vitest';
import { DEFAULT_SHORTCUTS } from '@/lib/accessibility';
import { useAccessibility } from '@/store/accessibility';

/**
 * The store is where the settings turn into the document the reader sees.
 * Two things are tested here: that a setting leaves no trace when it is
 * turned off, and that a slow answer cannot overwrite a newer one.
 */

/** A promise the test resolves by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  useAccessibility.setState({
    dyslexiaSpacing: false,
    readingFont: 'default',
    fontScale: 1,
    cursorScale: 'default',
    reducedMotion: false,
    focusVisible: false,
    shortcuts: { ...DEFAULT_SHORTCUTS },
    activeProfile: 'default',
    dailyUsage: {},
    ambientIlluminance: null,
  });

  const root = document.documentElement;
  root.removeAttribute('data-dyslexia-spacing');
  root.removeAttribute('data-reading-font');
  root.removeAttribute('data-font-scale');
  root.removeAttribute('data-cursor-scale');
  root.removeAttribute('data-reduced-motion');
  root.removeAttribute('data-focus-visible');
  root.style.removeProperty('--font-scale');
});

describe('the accessibility store', () => {
  it('writes the document settings onto the root', () => {
    const state = useAccessibility.getState();

    state.setDyslexiaSpacing(true);
    state.setReadingFont('dyslexic');
    state.setCursorScale('xlarge');
    state.setReducedMotion(true);
    state.setFocusVisible(true);

    const root = document.documentElement;
    expect(root.getAttribute('data-dyslexia-spacing')).toBe('true');
    expect(root.getAttribute('data-reading-font')).toBe('dyslexic');
    expect(root.getAttribute('data-cursor-scale')).toBe('xlarge');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    expect(root.getAttribute('data-focus-visible')).toBe('true');
  });

  it('leaves no trace when a setting is turned off', () => {
    const state = useAccessibility.getState();

    state.setDyslexiaSpacing(true);
    state.setDyslexiaSpacing(false);
    state.setReadingFont('dyslexic');
    state.setReadingFont('default');

    const root = document.documentElement;
    expect(root.hasAttribute('data-dyslexia-spacing')).toBe(false);
    expect(root.hasAttribute('data-reading-font')).toBe(false);
  });

  it('takes the font scale away with the attribute that switches it on', () => {
    const state = useAccessibility.getState();

    state.setFontScale(1.5);
    expect(document.documentElement.getAttribute('data-font-scale')).toBe('1.5');
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('1.5');

    state.setFontScale(1);
    expect(document.documentElement.hasAttribute('data-font-scale')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--font-scale')).toBe('');
  });

  it('clamps the font scale to a range the reader can live with', () => {
    const state = useAccessibility.getState();

    state.setFontScale(99);
    expect(useAccessibility.getState().fontScale).toBeLessThanOrEqual(2.5);

    state.setFontScale(0.01);
    expect(useAccessibility.getState().fontScale).toBeGreaterThanOrEqual(0.8);
  });

  it('canonicalises a chord when it is stored', () => {
    useAccessibility.getState().setShortcut('nav.next-page', 'ctrl+k');

    // On this platform the Control key *is* the primary modifier, so the
    // chord is stored under the name that travels between platforms.
    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe('Mod+K');
  });

  it('refuses a binding that is not a chord', () => {
    const before = useAccessibility.getState().shortcuts['nav.next-page'];
    useAccessibility.getState().setShortcut('nav.next-page', 'Shift');

    expect(useAccessibility.getState().shortcuts['nav.next-page']).toBe(before);
  });

  it('drops an ambient reading that arrives after a newer one', async () => {
    // The sensor delivers its reading whenever it feels like it, so two
    // reads can resolve in the opposite order to the one they were made in.
    // The older one must not overwrite the newer one.
    const first = deferred<number | null>();
    const second = deferred<number | null>();

    const firstRead = useAccessibility.getState().readAmbientLight(() => first.promise);
    const secondRead = useAccessibility.getState().readAmbientLight(() => second.promise);

    second.resolve(200);
    await secondRead;
    expect(useAccessibility.getState().ambientIlluminance).toBe(200);

    first.resolve(10);
    await firstRead;
    expect(useAccessibility.getState().ambientIlluminance).toBe(200);
  });

  it('keeps the newest reading when the order is the expected one', async () => {
    const first = deferred<number | null>();
    const second = deferred<number | null>();

    const firstRead = useAccessibility.getState().readAmbientLight(() => first.promise);
    const secondRead = useAccessibility.getState().readAmbientLight(() => second.promise);

    first.resolve(10);
    await firstRead;
    second.resolve(200);
    await secondRead;

    expect(useAccessibility.getState().ambientIlluminance).toBe(200);
  });

  it('records reading against the day it happened', () => {
    useAccessibility.getState().recordReading(20, 8);
    useAccessibility.getState().recordReading(10, 4);

    const rows = Object.values(useAccessibility.getState().dailyUsage);
    expect(rows).toHaveLength(1);
    expect(rows[0].minutesRead).toBe(30);
    expect(rows[0].pagesRead).toBe(12);
  });

  it('forgets a command that has no shipped binding', () => {
    const before = { ...useAccessibility.getState().shortcuts };
    useAccessibility.getState().resetShortcut('no.such.command');

    expect(useAccessibility.getState().shortcuts).toEqual(before);
  });
});
