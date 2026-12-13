/** The update button reports what the public manifest said, without installing. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UpdateCheckerButton } from '@/components/UpdateCheckerButton';
import { checkForUpdate } from '@/lib/appUpdates';

vi.mock('@/lib/appUpdates', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/appUpdates')>();
  return { ...original, checkForUpdate: vi.fn() };
});

const mocked = vi.mocked(checkForUpdate);

describe('UpdateCheckerButton', () => {
  beforeEach(() => {
    mocked.mockReset();
  });

  it('reports the latest version', async () => {
    mocked.mockResolvedValue({ state: 'current', version: '0.1.0' });
    render(<UpdateCheckerButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('latest published build'),
    );
  });

  it('links to a published download when one exists', async () => {
    mocked.mockResolvedValue({
      state: 'update',
      manifest: {
        version: '1.2.0',
        publishedAt: '',
        notes: 'Page tinting fix.',
        apkUrl: null,
        windowsUrl:
          'https://github.com/harshit51290/papyrus-reader-releases/releases/tag/v1.2.0/app.msi',
        releaseUrl: 'https://github.com/harshit51290/papyrus-reader-releases/releases/tag/v1.2.0',
        sha256: 'a'.repeat(64),
        autoInstall: false,
      },
    });
    render(<UpdateCheckerButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Download version 1.2.0' })).toHaveAttribute(
        'href',
        expect.stringContaining('app.msi'),
      ),
    );
    expect(screen.getByText('Page tinting fix.')).toBeInTheDocument();
  });

  it('shows the reason when the check fails', async () => {
    mocked.mockResolvedValue({ state: 'unavailable', reason: 'offline' });
    render(<UpdateCheckerButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('offline'));
  });
});
