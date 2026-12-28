import type { Document as PdfDocument } from '@/lib/api';

/**
 * Builds a valid in-memory `Document` record for a local PDF picked or dropped
 * in browser-only preview mode (no SQLite library row behind it).
 */
export function makeBrowserDocument(file: File, prefix = 'browser'): PdfDocument {
  const now = new Date().toISOString();
  return {
    id: `${prefix}:${file.name}:${file.size}:${file.lastModified}`,
    title: file.name.replace(/\.pdf$/i, ''),
    author: '',
    path: file.name,
    hash: '',
    pages: 0,
    file_size: file.size,
    cover_path: null,
    created_at: now,
    updated_at: now,
    last_read_at: now,
    progress: 0,
    current_page: 1,
    rating: 0,
    read_status: 'unread',
    favorite: false,
    subject: '',
    keywords: '',
    creator: '',
    producer: '',
  };
}
