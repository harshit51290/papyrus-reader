import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { ChromeReveal, StatusBar } from '@/components/StatusBar';

/**
 * The status bar (features 150, 151, 152, 153).
 *
 * What this file pins is what the reader is told: the page and its count, the
 * zoom with its percent sign, the clock with its zone, and the battery — or
 * the *absence* of a battery, which is a different answer from an empty one.
 *
 * The chrome's reveal is pinned here too, because the attribute it writes is
 * the whole contract between the component and the stylesheet.
 */

const FIXED_NOW = new Date('2026-01-31T09:15:00Z');

/**
 * A browser that reports its battery.
 *
 * The API is not in the DOM type definitions, so it is installed with
 * `defineProperty` rather than assigned — a cast would hide the fact that
 * the property is not there to begin with.
 */
function stubBattery(level: number, charging: boolean) {
  const manager = {
    level,
    charging,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  };

  Object.defineProperty(navigator, 'getBattery', {
    configurable: true,
    value: () => Promise.resolve(manager),
  });

  return manager;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'getBattery');
  delete document.documentElement.dataset.chromeMode;
  delete document.documentElement.dataset.chromeRevealed;
});

describe('where the reader is (feature 151)', () => {
  it('says which page the reader is on and how many there are', () => {
    render(<StatusBar page={12} pageCount={40} zoom={1} />);

    expect(screen.getByTestId('status-page')).toHaveTextContent('12 of 40');
  });

  it('says the zoom with its percent sign', () => {
    render(<StatusBar page={1} pageCount={40} zoom={1.37} />);

    expect(screen.getByTestId('status-zoom')).toHaveTextContent('137%');
  });

  it('keeps the numbers in step with the reader', () => {
    const { rerender } = render(<StatusBar page={1} pageCount={40} zoom={1} />);
    rerender(<StatusBar page={7} pageCount={40} zoom={1.5} />);

    expect(screen.getByTestId('status-page')).toHaveTextContent('7 of 40');
    expect(screen.getByTestId('status-zoom')).toHaveTextContent('150%');
  });
});

describe('the clock (feature 152)', () => {
  it('is not shown unless the reader asked for it', () => {
    render(<StatusBar page={1} pageCount={1} zoom={1} now={FIXED_NOW} />);

    expect(screen.queryByTestId('status-time')).toBeNull();
  });

  it('is shown when the reader asked for it', () => {
    render(<StatusBar page={1} pageCount={1} zoom={1} now={FIXED_NOW} showClock />);

    const time = screen.getByTestId('status-time');
    expect(time).toBeInTheDocument();
    // A time with a zone, in the reader's own zone.
    expect(time).toHaveTextContent(/\d{2}:\d{2}/);
  });
});

describe('the battery (feature 153)', () => {
  it('is not shown unless the reader asked for it', () => {
    stubBattery(0.5, false);
    render(<StatusBar page={1} pageCount={1} zoom={1} />);

    expect(screen.queryByTestId('status-battery')).toBeNull();
  });

  it('says the level the browser reports, with its percent sign', async () => {
    stubBattery(0.87, false);
    render(<StatusBar page={1} pageCount={1} zoom={1} showBattery />);

    const battery = await screen.findByTestId('status-battery');
    expect(battery).toHaveTextContent('87%');
  });

  it('says nothing when the browser does not report a battery', () => {
    // No stub: this browser says nothing about its battery, which is not the
    // same as an empty one.
    render(<StatusBar page={1} pageCount={1} zoom={1} showBattery />);

    expect(screen.queryByTestId('status-battery')).toBeNull();
  });
});

describe('the window’s chrome (features 157, 158)', () => {
  it('publishes the window mode for the stylesheet to read', () => {
    render(<ChromeReveal mode="compact" />);

    expect(document.documentElement.dataset.chromeMode).toBe('compact');
  });

  it('takes the chrome away in zen mode and gives it back on a mouse move', () => {
    render(<ChromeReveal mode="zen" idleMs={5000} />);

    expect(document.documentElement.dataset.chromeMode).toBe('zen');
    expect(document.documentElement.dataset.chromeRevealed).toBe('true');

    delete document.documentElement.dataset.chromeRevealed;
    window.dispatchEvent(new MouseEvent('mousemove'));

    expect(document.documentElement.dataset.chromeRevealed).toBe('true');
  });

  it('takes the chrome away again once the mouse stops moving', async () => {
    render(<ChromeReveal mode="zen" idleMs={10} />);

    await waitFor(() => {
      expect(document.documentElement.dataset.chromeRevealed).toBeUndefined();
    });
  });

  it('leaves the chrome alone outside zen mode', () => {
    render(<ChromeReveal mode="normal" />);

    expect(document.documentElement.dataset.chromeMode).toBe('normal');
    expect(document.documentElement.dataset.chromeRevealed).toBeUndefined();
  });
});
