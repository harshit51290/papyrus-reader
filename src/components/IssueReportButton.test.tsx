/** The report button must produce a redacted, copyable report locally. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IssueReportButton } from '@/components/IssueReportButton';
import { useSystem } from '@/store/system';

describe('IssueReportButton', () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    localStorage.clear();
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    useSystem.setState({
      logs: [
        {
          timestamp: '2026-12-13T10:00:00Z',
          level: 'info',
          target: 'app',
          message: 'opened /Users/ada/guide.pdf',
        },
        {
          timestamp: '2026-12-13T10:01:00Z',
          level: 'error',
          target: 'tts',
          message: 'Mail ada@example.com for help',
        },
      ],
    });
  });

  it('builds a redacted report with a local install id', () => {
    render(<IssueReportButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Build issue report' }));
    const report = screen.getByLabelText(/Your report/i) as HTMLTextAreaElement;
    expect(report.value).toContain('[home]/guide.pdf');
    expect(report.value).toContain('[email]');
    expect(report.value).not.toContain('ada@example.com');
    expect(screen.getByText(/This install: pr-/)).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toContain('Nothing was sent');
  });

  it('copies the report when asked', async () => {
    render(<IssueReportButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Build issue report' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy report' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain('# Papyrus Reader');
    expect(screen.getByText(/Copied/)).toBeInTheDocument();
  });
});
