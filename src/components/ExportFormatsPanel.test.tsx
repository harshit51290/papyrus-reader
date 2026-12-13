/**
 * The export formats panel.
 *
 * The IPC layer and the native dialogs are mocked; everything else runs for
 * real: the option plumbing, the parsers that read the core's payloads and
 * the panel's own behaviour.
 *
 * The assertions are on what the reader sees and on what the core is asked
 * to do — the command name and the argument shape — because those are the
 * two things that can be wrong without the panel looking wrong.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { ExportFormatsPanel } from '@/components/ExportFormatsPanel';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
  save: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);
const openMock = vi.mocked(openDialog);
const saveMock = vi.mocked(saveDialog);

/** The plugin surface the core sends back. */
const PLUGIN_API = {
  version: '0.1.0',
  commands: [
    {
      name: 'interop_annotations_sheet',
      summary: 'The marks as a sheet.',
      arguments: [
        {
          name: 'documentId',
          kind: 'string',
          required: true,
          summary: 'The document to work on.',
        },
      ],
      returns: 'string',
    },
  ],
  sample: {
    name: 'A sheet of highlights',
    summary: 'The first call most plugins want.',
    code: "await invoke('interop_annotations_sheet', { documentId: 'd1' });",
  },
};

/** Answers each command with what the backend would say. */
function respond(overrides: Record<string, unknown> = {}): void {
  const answers: Record<string, unknown> = {
    interop_plugin_api: PLUGIN_API,
    interop_export_obsidian: {
      files: ['C:/vault/The Book.md'],
      documents: 1,
      marks: 12,
      skipped: [],
    },
    interop_export_enex: {
      files: ['C:/out/The Book.enex'],
      documents: 1,
      marks: 12,
      skipped: [],
    },
    interop_annotations_sheet: 'The Book\n\n1 mark\n\nPage 3 [Yellow]\n  the words\n',
    interop_import_text_pdf: {
      path: 'C:/out/notes.pdf',
      pages: 3,
      lines: 120,
      warnings: [],
    },
    ...overrides,
  };
  invokeMock.mockImplementation((command: string) => Promise.resolve(answers[command] ?? null));
}

/** Renders the panel and waits for the first read to land. */
async function openPanel(): Promise<void> {
  await act(async () => {
    render(<ExportFormatsPanel open documentId="d1" documentTitle="The Book" onClose={() => {}} />);
  });
}

beforeEach(() => {
  invokeMock.mockReset();
  openMock.mockReset();
  saveMock.mockReset();
  respond();
  // The print dialog is not a thing jsdom has.
  Object.defineProperty(window, 'print', { value: vi.fn(), configurable: true });
});

describe('the panel', () => {
  it('shows nothing when it is closed', () => {
    render(
      <ExportFormatsPanel
        open={false}
        documentId="d1"
        documentTitle="The Book"
        onClose={() => {}}
      />,
    );
    expect(screen.queryByLabelText('Export formats')).toBeNull();
  });

  it('lists the plugin surface when it opens', async () => {
    await openPanel();
    expect(await screen.findByText('interop_annotations_sheet')).toBeTruthy();
    expect(screen.getByText('1 commands a plugin may call · version 0.1.0')).toBeTruthy();
  });

  it('says so when the plugin surface cannot be read', async () => {
    respond({ interop_plugin_api: 'not a surface' });
    await openPanel();
    expect(await screen.findByText('The surface is not available.')).toBeTruthy();
  });
});

describe('the Obsidian export', () => {
  it('asks the core to write the notes into the chosen vault', async () => {
    await openPanel();
    openMock.mockResolvedValue('/vault' as never);
    await userEvent.click(screen.getByLabelText('Choose the vault folder'));
    await userEvent.click(screen.getByRole('button', { name: 'Write the notes' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('interop_export_obsidian', {
      documentIds: ['d1'],
      targetDir: '/vault',
      options: { includeTitles: true, includeTags: true, pageRange: null },
    });
  });

  it('shows what was written, with the numbers labelled', async () => {
    await openPanel();
    await userEvent.type(screen.getByLabelText('The vault the notes go into'), '/vault');
    await userEvent.click(screen.getByRole('button', { name: 'Write the notes' }));

    expect(await screen.findByText('1 file written · 12 marks')).toBeTruthy();
    expect(screen.getByText('C:/vault/The Book.md')).toBeTruthy();
  });

  it('refuses to write without a folder', async () => {
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Write the notes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose the folder the notes go into first.',
    );
    expect(invokeMock).not.toHaveBeenCalledWith('interop_export_obsidian', expect.anything());
  });

  it('sends the options the reader chose', async () => {
    await openPanel();
    await userEvent.click(screen.getByLabelText('Include the tags'));
    await userEvent.type(screen.getByLabelText('Pages (optional)'), '3-9');
    await userEvent.type(screen.getByLabelText('The vault the notes go into'), '/vault');
    await userEvent.click(screen.getByRole('button', { name: 'Write the notes' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('interop_export_obsidian', {
      documentIds: ['d1'],
      targetDir: '/vault',
      options: { includeTitles: true, includeTags: false, pageRange: { first: 3, last: 9 } },
    });
  });

  it('says a page range that could not exist is wrong', async () => {
    await openPanel();
    await userEvent.type(screen.getByLabelText('Pages (optional)'), '9-2');
    expect(
      screen.getByText(
        'A page range is written as two page numbers joined by a hyphen, such as 10-20.',
      ),
    ).toBeTruthy();
  });
});

describe('the Evernote export', () => {
  it('asks the core to write the file', async () => {
    await openPanel();
    saveMock.mockResolvedValue('/out/The Book.enex' as never);
    await userEvent.click(screen.getByLabelText('Choose the Evernote file'));
    await userEvent.click(screen.getByRole('button', { name: 'Write the Evernote file' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('interop_export_enex', {
      documentIds: ['d1'],
      output: '/out/The Book.enex',
      options: { includeTitles: true, includeTags: true, pageRange: null },
    });
  });
});

describe('the sheet of marks', () => {
  it('shows the sheet the core wrote', async () => {
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Show the sheet' }));

    const sheet = await screen.findByLabelText('The sheet of marks');
    expect(sheet.textContent).toContain('Page 3 [Yellow]');
  });

  it('prints the sheet on its own', async () => {
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Show the sheet' }));
    await screen.findByLabelText('The sheet of marks');

    await userEvent.click(screen.getByLabelText('Print the sheet'));

    expect(window.print).toHaveBeenCalled();
    expect(document.documentElement.getAttribute('data-interop-printing')).toBe('true');
  });
});

describe('the plain text to PDF', () => {
  it('lays the text out and writes the PDF', async () => {
    await openPanel();
    await userEvent.type(screen.getByLabelText('The text'), 'Some prose for the page.');
    await userEvent.type(screen.getByLabelText('The file the PDF goes into'), '/out/notes.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'Write the PDF' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('interop_import_text_pdf', {
      text: 'Some prose for the page.',
      output: '/out/notes.pdf',
    });
    expect(await screen.findByText('3 pages · 120 lines of text')).toBeTruthy();
  });

  it('refuses to write a PDF with no text in it', async () => {
    await openPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Write the PDF' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is no text to put on a page.',
    );
  });

  it('writes Markdown through the Markdown command when the reader says so', async () => {
    await openPanel();
    await userEvent.selectOptions(screen.getByLabelText('The text is'), 'markdown');
    await userEvent.type(screen.getByLabelText('The text'), '# Notes');
    await userEvent.type(screen.getByLabelText('The file the PDF goes into'), '/out/notes.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'Write the PDF' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledWith('interop_import_markdown_pdf', {
      markdown: '# Notes',
      output: '/out/notes.pdf',
    });
  });
});

describe('a failure', () => {
  it('is shown as an alert rather than swallowed', async () => {
    invokeMock.mockImplementation((command: string) =>
      command === 'interop_plugin_api'
        ? Promise.resolve(PLUGIN_API)
        : Promise.reject(new Error('the folder cannot be written')),
    );
    await openPanel();
    await userEvent.type(screen.getByLabelText('The vault the notes go into'), '/vault');
    await userEvent.click(screen.getByRole('button', { name: 'Write the notes' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('the folder cannot be written');
  });
});

describe('the panel as a whole', () => {
  it('gives every section a name a reader can find', async () => {
    await openPanel();
    for (const label of [
      'Export options',
      'Obsidian',
      'Evernote',
      'Annotations only',
      'Plain text to PDF',
      'Plugin API',
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it('gives every icon-only button a name', async () => {
    await openPanel();
    const buttons = within(screen.getByLabelText('Export formats')).getAllByRole('button');
    for (const button of buttons) {
      const name = button.getAttribute('aria-label');
      const text = button.textContent?.trim() ?? '';
      expect(name !== null || text !== '').toBe(true);
    }
  });
});
