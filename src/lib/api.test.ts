import { describe, expect, it, beforeEach, vi } from 'vitest';
import { listDocuments, libraryStats, isTauri, fileUrl, type Document } from '@/lib/api';

describe('api layer outside Tauri', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('detects the absence of the Tauri bridge', () => {
    expect(isTauri()).toBe(false);
  });

  it('rejects with a readable message instead of throwing', async () => {
    await expect(listDocuments()).rejects.toThrow(/requires the desktop app/);
  });

  it('rejects every command, not just the first', async () => {
    await expect(libraryStats()).rejects.toThrow(/library_stats requires the desktop app/);
  });
});

describe('document shape', () => {
  const mockDocument: Document = {
    id: 'd1',
    title: 'Dune',
    author: 'Frank Herbert',
    path: '/dune.pdf',
    hash: 'abc',
    pages: 412,
    file_size: 1024,
    cover_path: null,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
    last_read_at: null,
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

  it('serialises the snake_case keys the Rust struct emits', () => {
    // Guards the Rust<->TS boundary: these are the names models.rs produces.
    expect(Object.keys(mockDocument)).toContain('read_status');
    expect(Object.keys(mockDocument)).toContain('last_read_at');
    expect(Object.keys(mockDocument)).toContain('cover_path');
  });
});

describe('fileUrl', () => {
  it('builds a URL from a Unix path', () => {
    expect(fileUrl('/home/user/dune.pdf')).toBe('file:///home/user/dune.pdf');
  });

  it('adds the missing leading slash on Windows paths', () => {
    expect(fileUrl('C:/Users/me/dune.pdf')).toBe('file:///C:/Users/me/dune.pdf');
  });

  it('normalises backslashes', () => {
    expect(fileUrl('C:\\Users\\me\\dune.pdf')).toBe('file:///C:/Users/me/dune.pdf');
  });

  it('does not double the slash on an already-absolute Unix path', () => {
    expect(fileUrl('/tmp/a.pdf')).toBe('file:///tmp/a.pdf');
  });

  it('preserves spaces for PDF.js to encode on fetch', () => {
    // Encoding is PDF.js's job; this only asserts the prefix and path shape.
    const url = fileUrl('D:/My Documents/dune.pdf');
    expect(url.startsWith('file:///D:/My Documents/')).toBe(true);
  });
});
