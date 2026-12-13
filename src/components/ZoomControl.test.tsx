import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ZoomControl } from '@/components/ZoomControl';

/**
 * The zoom control (features 12, 13, 14, 19).
 *
 * The three things a reader does with a zoom are covered: press a button,
 * press it the other way, and type the number they want. The fourth — the
 * animation — is covered as the *absence* of motion when the reader has asked
 * for reduced motion, because that is the promise reduced motion makes.
 */

describe('the zoom buttons (features 12, 13)', () => {
  it('zooms in by a quarter', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    render(<ZoomControl zoom={1} onZoomChange={onZoomChange} />);

    await user.click(screen.getByRole('button', { name: 'Zoom in' }));

    expect(onZoomChange).toHaveBeenCalledWith(1.25);
  });

  it('zooms out by a quarter', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    render(<ZoomControl zoom={1} onZoomChange={onZoomChange} />);

    await user.click(screen.getByRole('button', { name: 'Zoom out' }));

    expect(onZoomChange).toHaveBeenCalledWith(0.75);
  });

  it('does not zoom past either end of the range', () => {
    render(<ZoomControl zoom={0.25} onZoomChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled();

    render(<ZoomControl zoom={4} onZoomChange={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: 'Zoom in' })[1]).toBeDisabled();
  });
});

describe('the zoom percentage field (feature 14)', () => {
  it('shows the zoom the reader is at', () => {
    render(<ZoomControl zoom={1.37} onZoomChange={vi.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Zoom percentage' })).toHaveValue('137');
  });

  it('applies the percentage the reader typed', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    render(<ZoomControl zoom={1} onZoomChange={onZoomChange} />);

    const field = screen.getByRole('textbox', { name: 'Zoom percentage' });
    await user.clear(field);
    await user.type(field, '137');
    await user.keyboard('{Enter}');

    expect(onZoomChange).toHaveBeenCalledWith(1.37);
  });

  it('applies the percentage when the field loses the focus', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    render(<ZoomControl zoom={1} onZoomChange={onZoomChange} />);

    const field = screen.getByRole('textbox', { name: 'Zoom percentage' });
    await user.clear(field);
    await user.type(field, '150');
    await user.tab();

    expect(onZoomChange).toHaveBeenCalledWith(1.5);
  });

  it('refuses a percentage outside the reader’s range and says so', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    render(<ZoomControl zoom={1} onZoomChange={onZoomChange} />);

    const field = screen.getByRole('textbox', { name: 'Zoom percentage' });
    await user.clear(field);
    await user.type(field, '1000');
    await user.keyboard('{Enter}');

    // A clamp would silently show the reader something they did not ask for.
    expect(onZoomChange).not.toHaveBeenCalled();
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  it('forgets what was typed when the zoom changes underneath it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ZoomControl zoom={1} onZoomChange={vi.fn()} />);

    const field = screen.getByRole('textbox', { name: 'Zoom percentage' });
    await user.clear(field);
    await user.type(field, '9');

    rerender(<ZoomControl zoom={2} onZoomChange={vi.fn()} />);

    expect(field).toHaveValue('200');
  });
});

describe('the zoom animation (feature 19)', () => {
  it('animates the zoom when motion is allowed', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    const { container } = render(
      <ZoomControl zoom={1} reducedMotion={false} onZoomChange={onZoomChange} />,
    );

    await user.click(screen.getByRole('button', { name: 'Zoom in' }));

    expect(onZoomChange).toHaveBeenCalledWith(1.25);
    expect(container.querySelector('.reader-zoom')).toHaveAttribute('data-zoom-animate', 'true');
  });

  it('puts the page at the new scale immediately when motion is reduced', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    const { container } = render(
      <ZoomControl zoom={1} reducedMotion onZoomChange={onZoomChange} />,
    );

    await user.click(screen.getByRole('button', { name: 'Zoom in' }));

    // The scale is applied at once: there is no animation to wait for, so the
    // page is already at the new scale when the click returns.
    expect(onZoomChange).toHaveBeenCalledWith(1.25);
    expect(container.querySelector('.reader-zoom')).toHaveAttribute('data-zoom-animate', 'false');
    expect(container.querySelector('.reader-zoom')).toHaveAttribute('data-zoom-duration', '0');
  });

  it('puts the page at the new scale immediately when a percentage is typed', async () => {
    const user = userEvent.setup();
    const onZoomChange = vi.fn<(scale: number) => void>();
    const { container } = render(
      <ZoomControl zoom={1} reducedMotion onZoomChange={onZoomChange} />,
    );

    const field = screen.getByRole('textbox', { name: 'Zoom percentage' });
    await user.clear(field);
    await user.type(field, '137');
    await user.keyboard('{Enter}');

    expect(onZoomChange).toHaveBeenCalledWith(1.37);
    expect(container.querySelector('.reader-zoom')).toHaveAttribute('data-zoom-animate', 'false');
  });
});
