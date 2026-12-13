import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PropertiesPanel } from '@/components/PropertiesPanel';
import {
  documentPermissions,
  documentProperties,
  documentUpdateMetadata,
} from '@/lib/readerToolsApi';

/**
 * The document properties panel.
 *
 * Driven against a mocked IPC layer — the repo's rule is to mock the
 * boundary and run the rest, so these assertions are about the panel's own
 * behaviour rather than about the transport.
 */

vi.mock('@/lib/readerToolsApi', () => ({
  documentProperties: vi.fn(),
  documentPermissions: vi.fn(),
  documentUpdateMetadata: vi.fn(),
}));

const mockedProperties = vi.mocked(documentProperties);
const mockedPermissions = vi.mocked(documentPermissions);
const mockedUpdate = vi.mocked(documentUpdateMetadata);

/** A document with one of everything, and one field deliberately empty. */
const PROPERTIES = {
  title: 'On the Ubiquity of Sausages',
  author: '',
  subject: 'Philosophy',
  keywords: 'sausages, thought',
  creator: 'Acme Writer',
  producer: 'Acme PDF 3.1',
  version: '1.7',
  file_size: 2_400_000,
  pages: 12,
  page_dimensions: { width: 595, height: 842 },
  restricted: false,
};

const PERMISSIONS = {
  encrypted: false,
  owner_password: false,
  raw: null,
  forbidden: [],
};

beforeEach(() => {
  mockedProperties.mockResolvedValue(PROPERTIES);
  mockedPermissions.mockResolvedValue(PERMISSIONS);
  mockedUpdate.mockResolvedValue({
    id: 'doc-1',
    title: 'Renamed',
    author: '',
    path: '/doc.pdf',
    hash: 'hash',
    pages: 12,
    file_size: 2_400_000,
    cover_path: null,
    created_at: '2026-01-01',
    updated_at: '2026-01-02',
    last_read_at: null,
    progress: 0,
    current_page: 1,
    rating: 0,
    read_status: 'unread',
    favorite: false,
    subject: 'Philosophy',
    keywords: 'sausages, thought',
    creator: 'Acme Writer',
    producer: 'Acme PDF 3.1',
  });
  vi.clearAllMocks();
});

function renderPanel() {
  return render(<PropertiesPanel documentId="doc-1" />);
}

describe('PropertiesPanel', () => {
  it('shows every property, including the fields that are empty', async () => {
    renderPanel();

    expect(await screen.findByLabelText('Title')).toHaveValue('On the Ubiquity of Sausages');
    // An anonymous document still has an author field; it is empty, not
    // hidden. A reader looking for the author needs to see that there is one.
    expect(screen.getByLabelText('Author')).toHaveValue('');
    expect(screen.getByLabelText('Subject')).toHaveValue('Philosophy');
    expect(screen.getByLabelText('Keywords')).toHaveValue('sausages, thought');
    expect(screen.getByLabelText('Creator')).toHaveValue('Acme Writer');
    expect(screen.getByLabelText('Producer')).toHaveValue('Acme PDF 3.1');
  });

  it('shows the file facts with their units', async () => {
    renderPanel();

    expect(await screen.findByText('1.7')).toBeInTheDocument();
    expect(screen.getByText('2.3 MB')).toBeInTheDocument();
    expect(screen.getByText('12 pages')).toBeInTheDocument();
    expect(screen.getByText('595 × 842 pt (A4)')).toBeInTheDocument();
  });

  it('sends only the fields the reader changed', async () => {
    renderPanel();
    const title = await screen.findByLabelText('Title');

    await userEvent.clear(title);
    await userEvent.type(title, 'A Better Title');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockedUpdate).toHaveBeenCalled());
    expect(mockedUpdate).toHaveBeenCalledWith({
      documentId: 'doc-1',
      metadata: { title: 'A Better Title' },
    });
  });

  it('says that the file itself is not changed', async () => {
    renderPanel();

    expect(await screen.findByText(/The PDF file on disk is not changed/)).toBeInTheDocument();
  });

  it('refuses to save a blank title', async () => {
    renderPanel();
    const title = await screen.findByLabelText('Title');

    await userEvent.clear(title);

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByText('A document needs a title.')).toBeInTheDocument();
  });

  it('reports what the file forbids', async () => {
    mockedPermissions.mockResolvedValue({
      encrypted: true,
      owner_password: true,
      raw: -5,
      forbidden: ['print'],
    });
    renderPanel();

    expect(await screen.findByText(/This file is encrypted/)).toBeInTheDocument();
    expect(screen.getByText(/Printing is forbidden/)).toBeInTheDocument();
  });

  it('shows the reason the properties could not be read', async () => {
    mockedProperties.mockRejectedValue(
      new Error('Not found: the file for this document has moved: /doc.pdf'),
    );
    renderPanel();

    expect(await screen.findByRole('alert')).toHaveTextContent(/has moved/);
  });
});
