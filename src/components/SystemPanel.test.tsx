import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SystemPanel } from '@/components/SystemPanel';
import {
  formatBytes,
  formatMilliseconds,
  listBackups,
  logs,
  performance,
  portableMode,
  resetPreview,
} from '@/lib/systemApi';
import { useSystem } from '@/store/system';

/**
 * The system panel is judged by what the reader can observe: what it says,
 * and what it does when the reader clicks.
 *
 * The three destructive things are the interesting part. Each one has to
 * show what it would do *before* it does it, so the tests drive the panel
 * the way a reader would and check that the effect only happens after the
 * list has been on screen.
 *
 * The IPC layer is mocked. Everything else — the units, the two-step
 * confirmations, the store's stale-response guard — runs for real.
 */

/**
 * Only the IPC boundary is mocked.
 *
 * The formatters are real code that the panel's output depends on, so
 * mocking the whole module would have tested the mock rather than the
 * panel.
 */
vi.mock('@/lib/systemApi', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/systemApi')>();
  return {
    ...original,
    performance: vi.fn(),
    logs: vi.fn(),
    listBackups: vi.fn(),
    resetPreview: vi.fn(),
    portableMode: vi.fn(),
  };
});

/** The store's real `loadAll`, captured before the tests replace it. */
const realLoadAll = useSystem.getState().loadAll;

/** The state the panel starts from: an app that has done nothing yet. */
function resetStore(): void {
  useSystem.setState({
    performance: null,
    logs: [],
    logLevel: null,
    backups: [],
    resetPreview: null,
    portable: null,
    exportedSettings: null,
    pendingDiff: null,
    lastRenderMs: null,
    isLoading: false,
    isBusy: false,
    error: null,
    notice: null,
    isBrowserOnly: false,
  });
}

beforeEach(() => {
  vi.mocked(performance).mockReset();
  vi.mocked(logs).mockReset();
  vi.mocked(listBackups).mockReset();
  vi.mocked(resetPreview).mockReset();
  vi.mocked(portableMode).mockReset();

  resetStore();
  // The panel loads on mount; the store's actions are stubbed so the test
  // does not reach for the IPC layer.
  useSystem.setState({
    loadAll: vi.fn(async () => {}),
    refreshPerformance: vi.fn(async () => {}),
    setLogLevel: vi.fn(async () => {}),
    refreshBackups: vi.fn(async () => {}),
    loadResetPreview: vi.fn(async () => {}),
    loadPortable: vi.fn(async () => {}),
    exportSettings: vi.fn(async () => {}),
    previewImport: vi.fn(async () => {}),
    applyImport: vi.fn(async () => {}),
    runFactoryReset: vi.fn(async () => {}),
    backupNow: vi.fn(async () => {}),
    restoreBackup: vi.fn(async () => {}),
    setPortableMode: vi.fn(async () => {}),
    reportRender: vi.fn(),
    clearMessages: vi.fn(),
  });
});

/** A promise the test releases when it wants to. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: (value: T) => release(value) };
}

describe('the units', () => {
  it('labels a size with its unit', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('says a figure that was not measured was not measured', () => {
    expect(formatBytes(null)).toBe('Not measured');
    expect(formatMilliseconds(null)).toBe('Not measured');
  });

  it('labels a duration with its unit', () => {
    expect(formatMilliseconds(12.4)).toBe('12.4 ms');
    expect(formatMilliseconds(120)).toBe('120 ms');
  });
});

describe('SystemPanel', () => {
  it('shows the performance figures with their units', () => {
    useSystem.setState({
      performance: {
        heap_bytes: null,
        index_bytes: 2048,
        cache_bytes: 0,
        last_render_ms: null,
        database_bytes: 5 * 1024 * 1024,
      },
    });
    render(<SystemPanel />);

    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    expect(screen.getByText('5.0 MB')).toBeInTheDocument();
    expect(screen.getByText('0 bytes')).toBeInTheDocument();
    // The heap and the last render were not measured.
    expect(screen.getAllByText('Not measured')).toHaveLength(2);
  });

  it('shows the render time the viewer measured', () => {
    useSystem.setState({ lastRenderMs: 42 });
    render(<SystemPanel />);
    expect(screen.getByText('42 ms')).toBeInTheDocument();
  });

  it('filters the log by level', async () => {
    const setLogLevel = vi.fn(async () => {});
    useSystem.setState({ setLogLevel });
    render(<SystemPanel />);

    await userEvent.selectOptions(screen.getByLabelText('Show'), 'error');

    expect(setLogLevel).toHaveBeenCalledWith('error');
  });

  it('lists the backups with their size and schema', () => {
    useSystem.setState({
      backups: [
        {
          path: '/data/backups/a.db',
          created_at: '2026-10-21T06:09:06.123Z',
          size_bytes: 2048,
          schema_version: 9,
        },
      ],
    });
    render(<SystemPanel />);

    expect(screen.getByText(/2\.0 KB · schema 9/)).toBeInTheDocument();
  });

  it('shows what an import would change before it applies it', async () => {
    const previewImport = vi.fn(async () => {});
    const applyImport = vi.fn(async () => {});
    useSystem.setState({
      previewImport,
      applyImport,
      pendingDiff: {
        changed: ['theme'],
        unchanged: ['density'],
        rejected: [['broken', 'a setting must hold one value, not a list or an object']],
      },
    });
    render(<SystemPanel />);

    // The diff is on screen, with the refused setting and its reason.
    expect(screen.getByText('1 setting changed, 1 already the same.')).toBeInTheDocument();
    expect(screen.getByText('theme')).toBeInTheDocument();
    expect(screen.getByText(/broken — a setting must hold one value/)).toBeInTheDocument();

    // And the import is not applied until the reader asks for it.
    fireEvent.change(screen.getByLabelText('Settings to import'), {
      target: { value: '{"settings":{}}' },
    });
    await userEvent.click(screen.getByText('Check what this would change'));
    expect(previewImport).toHaveBeenCalledWith('{"settings":{}}');
    expect(applyImport).not.toHaveBeenCalled();
  });

  it('will not apply an import before its diff has been shown', () => {
    useSystem.setState({ pendingDiff: null });
    render(<SystemPanel />);
    expect(screen.getByText('Apply the import')).toBeDisabled();
  });

  it('shows what a factory reset would delete before it deletes it', async () => {
    const loadResetPreview = vi.fn(async () => {});
    const runFactoryReset = vi.fn(async () => {});
    useSystem.setState({ loadResetPreview, runFactoryReset });
    render(<SystemPanel />);

    await userEvent.click(screen.getByText('Show what would be deleted'));
    expect(loadResetPreview).toHaveBeenCalled();
    expect(runFactoryReset).not.toHaveBeenCalled();

    // The reset is behind a second, explicit confirmation.
    expect(screen.queryByText('Yes, delete it all')).not.toBeInTheDocument();
  });

  it('asks before it deletes anything', async () => {
    const runFactoryReset = vi.fn(async () => {});
    useSystem.setState({
      runFactoryReset,
      resetPreview: {
        database: true,
        settings: false,
        cache: false,
        backups: true,
      },
    });
    render(<SystemPanel />);

    expect(screen.getAllByText(/Will delete/)).toHaveLength(2);
    expect(screen.getAllByText(/Nothing to delete/)).toHaveLength(2);

    await userEvent.click(screen.getByText('Reset everything'));
    expect(runFactoryReset).not.toHaveBeenCalled();

    await userEvent.click(screen.getByText('Yes, delete it all'));
    expect(runFactoryReset).toHaveBeenCalled();
  });

  it('will not offer the reset before the preview has been shown', () => {
    useSystem.setState({ resetPreview: null });
    render(<SystemPanel />);
    expect(screen.getByText('Reset everything')).toBeDisabled();
  });

  it('turns portable mode on and off', async () => {
    const setPortableMode = vi.fn(async () => {});
    useSystem.setState({
      setPortableMode,
      portable: { enabled: false, config_dir: '/data', portable_dir: '/app/papyrus-data' },
    });
    render(<SystemPanel />);

    await userEvent.click(screen.getByText('Turn portable mode on'));
    expect(setPortableMode).toHaveBeenCalledWith(true);
  });

  it('says so when there is no desktop app behind the browser', () => {
    useSystem.setState({ isBrowserOnly: true });
    render(<SystemPanel />);
    expect(screen.getByText(/work in the desktop app/)).toBeInTheDocument();
    expect(screen.queryByText(/Rust core/)).toBeNull();
  });

  it('shows the last error', () => {
    useSystem.setState({ error: 'the backup could not be written' });
    render(<SystemPanel />);
    expect(screen.getByRole('alert')).toHaveTextContent('the backup could not be written');
  });
});

describe('the store', () => {
  it('drops a stale response rather than applying it over a newer one', async () => {
    const first = {
      heap_bytes: 1,
      index_bytes: 1,
      cache_bytes: 1,
      last_render_ms: 1,
      database_bytes: 1,
    };
    const second = {
      heap_bytes: 2,
      index_bytes: 2,
      cache_bytes: 2,
      last_render_ms: 2,
      database_bytes: 2,
    };

    const slow = deferred<typeof first>();

    vi.mocked(performance).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(second);
    vi.mocked(logs).mockResolvedValue([]);
    vi.mocked(listBackups).mockResolvedValue([]);
    vi.mocked(resetPreview).mockResolvedValue({
      database: false,
      settings: false,
      cache: false,
      backups: false,
    });
    vi.mocked(portableMode).mockResolvedValue({
      enabled: false,
      config_dir: '',
      portable_dir: null,
    });

    useSystem.setState({ loadAll: realLoadAll });

    const older = useSystem.getState().loadAll();
    const newer = useSystem.getState().loadAll();

    await newer;
    slow.resolve(first);
    await older;

    expect(useSystem.getState().performance).toEqual(second);
  });
});
