/**
 * The notes panel.
 *
 * The IPC layer is mocked and everything else runs for real: the store, the
 * Markdown renderer, the todo parser and the panel's own behaviour. The
 * assertions are on what the reader sees — the text on screen, the characters
 * in the editor, the file that was written — rather than on which helper
 * produced them.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotesPanel } from '@/components/NotesPanel';
import { useNotes } from '@/store/notes';
import { isNoteId, type Note, type NoteId } from '@/lib/notes';
import {
  notesBacklinks,
  notesCreate,
  notesDaily,
  notesExport,
  notesList,
  notesTemplates,
  notesUpdate,
} from '@/lib/notesApi';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';

vi.mock('@/lib/notesApi', () => ({
  notesCreate: vi.fn(),
  notesUpdate: vi.fn(),
  notesGet: vi.fn(),
  notesDelete: vi.fn(),
  notesList: vi.fn(),
  notesBacklinks: vi.fn(),
  notesOutgoingLinks: vi.fn(),
  notesGraph: vi.fn(),
  notesDaily: vi.fn(),
  notesTemplates: vi.fn(),
  notesExport: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeTextFile: vi.fn(),
}));

/** A note id, branded the way the boundary brands it. */
function noteId(value: string): NoteId {
  if (!isNoteId(value)) throw new Error('a test fixture needs a non-empty id');
  return value;
}

/** A note, so a test only states the fields it cares about. */
function note(overrides: Partial<Note> = {}): Note {
  return {
    id: noteId('note-1'),
    title: 'First note',
    body: 'Some prose',
    document_id: null,
    page_number: null,
    template: '',
    pinned: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(notesList).mockResolvedValue([]);
  vi.mocked(notesTemplates).mockResolvedValue([]);
  vi.mocked(notesBacklinks).mockResolvedValue([]);
  vi.mocked(notesExport).mockResolvedValue('');
  useNotes.setState({
    notes: [],
    backlinks: [],
    graph: { nodes: [], edges: [] },
    templates: [],
    isLoading: false,
    error: null,
  });
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('NotesPanel', () => {
  it('lists the notes it was given', async () => {
    vi.mocked(notesList).mockResolvedValue([
      note({ id: noteId('a'), title: 'Alpha' }),
      note({ id: noteId('b'), title: 'Beta' }),
    ]);
    render(<NotesPanel />);

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('previews the body as the reader types it', async () => {
    vi.mocked(notesList).mockResolvedValue([note({ id: noteId('a'), title: 'Alpha' })]);
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByText('Alpha'));
    await user.type(screen.getByLabelText('Note body'), '\n# Heading');

    const preview = screen.getByLabelText('Note preview');
    expect(preview.innerHTML).toContain('<h1>Heading</h1>');
  });

  it('shows the notes that link to the one being read', async () => {
    vi.mocked(notesList).mockResolvedValue([note({ id: noteId('a'), title: 'Alpha' })]);
    vi.mocked(notesBacklinks).mockResolvedValue([
      {
        source_id: noteId('b'),
        source_title: 'Beta',
        target: { kind: 'note', id: noteId('a') },
      },
    ]);
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByText('Alpha'));

    expect(await screen.findByText('Beta')).toBeInTheDocument();
  });

  it('starts a note from a template', async () => {
    vi.mocked(notesTemplates).mockResolvedValue([
      { id: 'meeting', label: 'Meeting', title_suffix: ' — Meeting', body: '## Agenda' },
    ]);
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByLabelText('Start a Meeting note'));

    expect(screen.getByLabelText('Note body')).toHaveValue('## Agenda');
    expect(screen.getByLabelText('Note title')).toHaveValue('Meeting');
  });

  it('ticks a todo by rewriting the body', async () => {
    vi.mocked(notesList).mockResolvedValue([
      note({ id: noteId('a'), title: 'Alpha', body: '- [ ] read it' }),
    ]);
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByText('Alpha'));
    const todo = screen.getByLabelText('Todo: read it');
    expect(todo).not.toBeChecked();

    await user.click(todo);

    expect(screen.getByLabelText('Note body')).toHaveValue('- [x] read it');
  });

  it('saves a new note once it has a title', async () => {
    vi.mocked(notesCreate).mockResolvedValue(note({ id: noteId('c'), title: 'Fresh' }));
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByLabelText('New note'));
    await user.type(screen.getByLabelText('Note title'), 'Fresh');
    await user.click(screen.getByLabelText('Save note'));

    expect(notesCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Fresh', body: '' }));
  });

  it('pins a note', async () => {
    vi.mocked(notesList).mockResolvedValue([note({ id: noteId('a'), title: 'Alpha' })]);
    vi.mocked(notesUpdate).mockResolvedValue(
      note({ id: noteId('a'), title: 'Alpha', pinned: true }),
    );
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByLabelText('Pin note'));

    expect(notesUpdate).toHaveBeenCalledWith({
      id: noteId('a'),
      params: { pinned: true },
    });
  });

  it("opens today's note when the daily button is pressed", async () => {
    vi.mocked(notesDaily).mockResolvedValue(note({ id: noteId('d'), title: '2026-01-01' }));
    const user = userEvent.setup();
    render(<NotesPanel />);

    await user.click(await screen.findByLabelText("Open today's note"));

    expect(notesDaily).toHaveBeenCalled();
    expect(notesBacklinks).toHaveBeenCalledWith({ id: noteId('d') });
  });

  it('exports the notes as a Markdown file', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(notesList).mockResolvedValue([note({ id: noteId('a'), title: 'Alpha' })]);
    vi.mocked(notesExport).mockResolvedValue('# Alpha');
    vi.mocked(saveFileDialog).mockResolvedValue('/tmp/notes.md');
    const user = userEvent.setup();
    render(<NotesPanel />);

    await screen.findByText('Alpha');
    await user.click(screen.getByLabelText('Export notes as Markdown'));

    expect(notesExport).toHaveBeenCalledWith({ ids: [noteId('a')], format: 'markdown' });
    expect(writeTextFile).toHaveBeenCalledWith('/tmp/notes.md', '# Alpha');
  });

  it('shows an empty state when there are no notes', async () => {
    render(<NotesPanel />);

    expect(await screen.findByText(/No notes yet/)).toBeInTheDocument();
  });
});
