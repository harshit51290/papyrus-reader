/** Tests for the human-readable "new version is ready" popup. */

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UpdateDialog } from '@/components/UpdateDialog';
import type { UpdateManifest } from '@/lib/appUpdates';

const manifest: UpdateManifest = {
  version: '0.3.0',
  publishedAt: '2026-12-28T00:00:00Z',
  notes: 'Faster page turns.\nFixed a tint bug.',
  apkUrl: 'https://github.com/harshit51290/papyrus-reader/releases/download/v0.3.0/app.apk',
  windowsUrl:
    'https://github.com/harshit51290/papyrus-reader/releases/download/v0.3.0/app-setup.exe',
  releaseUrl: 'https://github.com/harshit51290/papyrus-reader/releases/tag/v0.3.0',
  sha256: 'a'.repeat(64),
  autoInstall: false,
};

function renderDialog(overrides: Partial<Parameters<typeof UpdateDialog>[0]> = {}) {
  const props = {
    manifest,
    currentVersion: '0.2.0',
    platform: 'windows' as const,
    busy: false,
    error: null,
    onUpdate: vi.fn(),
    onLater: vi.fn(),
    ...overrides,
  };
  render(<UpdateDialog {...props} />);
  return props;
}

describe('UpdateDialog', () => {
  it('explains the versions in plain words', () => {
    renderDialog();
    expect(screen.getByRole('heading', { name: 'A new version is ready' })).toBeTruthy();
    const body = screen.getByRole('dialog').textContent ?? '';
    expect(body).toContain('You have version 0.2.0');
    expect(body).toContain('0.3.0 is available now');
    expect(body).toContain('books, and notes stay untouched');
    expect(body).toContain('Faster page turns');
  });

  it('gives Android its own install wording', () => {
    renderDialog({ platform: 'android' });
    expect(screen.getByText(/Android will ask you to confirm the install/)).toBeTruthy();
  });

  it('calls the handlers from the buttons', () => {
    const props = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /Update now/ }));
    expect(props.onUpdate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Remind me later' }));
    expect(props.onLater).toHaveBeenCalledOnce();
  });

  it('treats Escape as Remind me later', () => {
    const props = renderDialog();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onLater).toHaveBeenCalledOnce();
  });

  it('shows failures and disables actions while busy', () => {
    renderDialog({ busy: true, error: 'Download failed (500).' });
    expect(screen.getByRole('alert')).toHaveTextContent('Download failed (500).');
    expect(screen.getByRole('button', { name: /Downloading/ })).toHaveProperty('disabled', true);
  });
});
