import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TypographyPanel } from '@/components/TypographyPanel';
import { defaultTypography, type PointerTool, type Typography } from '@/lib/readerWindow';

/**
 * The typography panel.
 *
 * It holds no state: it shows the typography in force and reports every
 * change upward, so the persisted state stays owned by the store.
 */

function renderPanel(
  overrides: {
    typography?: Typography;
    pointerTool?: PointerTool;
  } = {},
) {
  const props = {
    typography: overrides.typography ?? defaultTypography(),
    onTypographyChange: vi.fn(),
    pointerTool: overrides.pointerTool ?? ('select' as PointerTool),
    onPointerToolChange: vi.fn(),
  };
  const view = render(<TypographyPanel {...props} />);
  return { props, ...view };
}

describe('TypographyPanel', () => {
  it('shows the line height as a percentage', () => {
    renderPanel({ typography: { ...defaultTypography(), lineHeight: 1.4 } });

    expect(screen.getByText('140%')).toBeInTheDocument();
  });

  it('shows the spacing with its unit', () => {
    renderPanel({
      typography: { ...defaultTypography(), letterSpacing: 0.06, wordSpacing: 0.16 },
    });

    expect(screen.getByText('0.06 em')).toBeInTheDocument();
    expect(screen.getByText('0.16 em')).toBeInTheDocument();
  });

  it('shows how far the area around the page is dimmed', () => {
    renderPanel({ typography: { ...defaultTypography(), dimBackground: 0.4 } });

    expect(screen.getByText('40%')).toBeInTheDocument();
  });

  it('reports a new line height upward', () => {
    const { props } = renderPanel();

    fireEvent.change(screen.getByRole('slider', { name: 'Line height' }), {
      target: { value: '1.6' },
    });

    expect(props.onTypographyChange).toHaveBeenCalledWith({ ...props.typography, lineHeight: 1.6 });
  });

  it('reports a new font upward', async () => {
    const { props } = renderPanel();

    await userEvent.click(screen.getByRole('radio', { name: 'Sans' }));

    expect(props.onTypographyChange).toHaveBeenCalledWith({
      ...props.typography,
      fontFamily: 'sans',
    });
  });

  it('marks the font in force as chosen', () => {
    renderPanel({ typography: { ...defaultTypography(), fontFamily: 'mono' } });

    expect(screen.getByRole('radio', { name: 'Monospace' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('reports a new pointer tool upward', async () => {
    const { props } = renderPanel();

    await userEvent.click(screen.getByRole('radio', { name: 'Pan' }));

    expect(props.onPointerToolChange).toHaveBeenCalledWith('pan');
  });

  it('says what the pointer tool does', () => {
    renderPanel({ pointerTool: 'marquee' });

    expect(screen.getByText(/magnify what it covers/i)).toBeInTheDocument();
  });

  it('says that the font changes the text layer rather than the painted page', () => {
    // A reader who picks a different face and sees the page unchanged has
    // otherwise been told a lie by omission.
    renderPanel();

    expect(screen.getByText(/text layer/i)).toBeInTheDocument();
    expect(screen.getByText(/not the painted page/i)).toBeInTheDocument();
  });

  it('says that paragraph spacing needs a reader that re-flows the text', () => {
    renderPanel();

    expect(screen.getByText(/re-flows the text/i)).toBeInTheDocument();
  });

  it('uses no raw colour values, so every theme still works', () => {
    const { container } = renderPanel();

    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
