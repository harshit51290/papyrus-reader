/**
 * The notes panel's formatting row (feature 523) and its reminders (feature 533).
 *
 * The IPC layer is mocked; everything else runs for real: the store, the
 * Markdown renderer, the localStorage reminder list and the panel's own
 * behaviour. The reminders are device-local, so every test here starts from
 * an empty `localStorage`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotesPanel } from '@/components/NotesPanel';
import { useNotes } from '@/store/notes';
import { isNoteId, type Note, type NoteId } from '@/lib/notes';
import {
  notesBacklinks,
  notesDelete,
  notesExport,
  notesList,
  notesTemplates,
} from '@/lib/notesApi';
import { REMINDERS_STORAGE_KEY } from '@/lib/noteReminders';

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

function noteId(value: string): NoteId {
  if (!isNoteId(value)) throw new Error('a test fixture needs a non-empty id');
  return value;
}

function note(overrides: Partial<Note> = {}): Note {
  return {
    id: noteId('note-1'),
    title: 'First note',
    body: 'the quick brown fox jumps',
    document_id: null,
    page_number: null,
    template: '',
    pinned: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function seedReminder(noteIdValue: string, remindAt: string): void {
  window.localStorage.setItem(
    REMINDERS_STORAGE_KEY,
    JSON.stringify([{ noteId: noteIdValue, remindAt }]),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(notesList).mockResolvedValue([note({ id: noteId('note-1') })]);
  vi.mocked(notesTemplates).mockResolvedValue([]);
  vi.mocked(notesBacklinks).mockResolvedValue([]);
  vi.mocked(notesExport).mockResolvedValue('');
  useNotes.setState({
    notes: [note({ id: noteId('note-1') })],
    backlinks: [],
    graph: { nodes: [], edges: [] },
    templates: [],
    isLoading: false,
    error: null,
    reminders: [],
  });
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

/** Opens the note in the editor so the body and the reminder input are live. */
async function openNote() {
  const user = userEvent.setup();
  render(<NotesPanel />);
  await user.click(await screen.findByText('First note'));
  return user;
}

describe('the formatting row (feature 523)', () => {
  it('offers bold, italic and list actions', async () => {
    await openNote();
    expect(screen.getByRole('button', { name: 'Bold' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Italic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bulleted list' })).toBeInTheDocument();
  });

  it('wraps the selection in bold markers', async () => {
    await openNote();
    const body = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    body.setSelectionRange(4, 9);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(body).toHaveValue('the **quick** brown fox jumps');
  });

  it('wraps the selection in italic markers', async () => {
    await openNote();
    const body = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    body.setSelectionRange(4, 9);
    fireEvent.click(screen.getByRole('button', { name: 'Italic' }));
    expect(body).toHaveValue('the *quick* brown fox jumps');
  });

  it('toggles a bulleted list on the lines in the selection', async () => {
    await openNote();
    const body = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    body.setSelectionRange(0, 25);
    fireEvent.click(screen.getByRole('button', { name: 'Bulleted list' }));
    expect(body).toHaveValue('- the quick brown fox jumps');
  });

  it('unwraps instead of stacking when the selection is already wrapped', async () => {
    vi.mocked(notesList).mockResolvedValue([
      note({ id: noteId('note-1'), body: 'a **bold** word' }),
    ]);
    useNotes.setState({ notes: [note({ id: noteId('note-1'), body: 'a **bold** word' })] });
    await openNote();
    const body = screen.getByLabelText('Note body') as HTMLTextAreaElement;
    body.setSelectionRange(2, 10);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(body).toHaveValue('a bold word');
  });
});

describe('reminders (feature 533)', () => {
  it('shows an honest empty state when no reminder is set', async () => {
    await openNote();
    expect(screen.getByText(/No reminders set/)).toBeInTheDocument();
  });

  it('sets a reminder from the editor and persists it locally', async () => {
    await openNote();
    const input = screen.getByLabelText('Reminder for this note');
    fireEvent.change(input, { target: { value: '2027-01-15T09:30' } });

    await waitFor(() => {
      expect(useNotes.getState().reminders).toHaveLength(1);
    });
    expect(useNotes.getState().reminders[0].noteId).toBe('note-1');

    const stored = window.localStorage.getItem(REMINDERS_STORAGE_KEY);
    expect(stored).not.toBeNull();
    const parsed = JSON.parse(stored as string) as { noteId: string; remindAt: string }[];
    expect(parsed[0].noteId).toBe('note-1');
    expect(Number.isNaN(Date.parse(parsed[0].remindAt))).toBe(false);
  });

  it('lists a reminder and clears it from the list', async () => {
    seedReminder('note-1', new Date(Date.now() - 60_000).toISOString());
    useNotes.setState({
      reminders: [{ noteId: 'note-1', remindAt: new Date(Date.now() - 60_000).toISOString() }],
    });
    const user = userEvent.setup();
    render(<NotesPanel />);

    const clear = await screen.findByRole('button', { name: 'Clear reminder for First note' });
    expect(screen.getByText(/Overdue/)).toBeInTheDocument();
    await user.click(clear);

    await waitFor(() => {
      expect(useNotes.getState().reminders).toHaveLength(0);
    });
    expect(window.localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe('[]');
  });

  it('drops the reminder when the note is deleted', async () => {
    vi.mocked(notesDelete).mockResolvedValue(undefined);
    const remindAt = new Date(Date.now() + 86_400_000).toISOString();
    seedReminder('note-1', remindAt);
    useNotes.setState({
      notes: [note({ id: noteId('note-1') })],
      reminders: [{ noteId: 'note-1', remindAt }],
    });

    await useNotes.getState().remove(noteId('note-1'));

    expect(useNotes.getState().reminders).toHaveLength(0);
    expect(window.localStorage.getItem(REMINDERS_STORAGE_KEY)).toBe('[]');
  });
});
