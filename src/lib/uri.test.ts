import { describe, expect, it } from 'vitest';
import { describeUri, parsePapyrusUri } from '@/lib/uri';

describe('parsePapyrusUri', () => {
  it('reads a link that names an absolute file', () => {
    const uri = parsePapyrusUri('papyrus://open?file=/home/reader/book.pdf');
    expect(uri).toEqual({ kind: 'open_document', path: '/home/reader/book.pdf' });
  });

  it('reads a link that names a Windows path', () => {
    const uri = parsePapyrusUri('papyrus://open?file=C:/books/book.pdf');
    expect(uri).toEqual({ kind: 'open_document', path: 'C:/books/book.pdf' });
  });

  it('refuses a link that tries to leave the library, and names the traversal', () => {
    const uri = parsePapyrusUri('papyrus://open?file=../../etc/passwd');
    expect(uri.kind).toBe('unknown');
    if (uri.kind !== 'unknown') throw new Error('the link must be refused');
    expect(uri.reason).toContain('..');
  });

  it('refuses a link whose file is not an absolute path', () => {
    const uri = parsePapyrusUri('papyrus://open?file=books/book.pdf');
    expect(uri.kind).toBe('unknown');
    if (uri.kind !== 'unknown') throw new Error('the link must be refused');
    expect(uri.reason).toContain('absolute');
  });

  it('refuses a link with no file', () => {
    const uri = parsePapyrusUri('papyrus://open');
    expect(uri.kind).toBe('unknown');
    if (uri.kind !== 'unknown') throw new Error('the link must be refused');
    expect(uri.reason).toContain('file');
  });

  it('refuses another scheme', () => {
    const uri = parsePapyrusUri('https://example.invalid/book.pdf');
    expect(uri.kind).toBe('unknown');
    if (uri.kind !== 'unknown') throw new Error('the link must be refused');
    expect(uri.reason).toContain('papyrus');
  });

  it('refuses another action', () => {
    const uri = parsePapyrusUri('papyrus://delete?file=/books/book.pdf');
    expect(uri.kind).toBe('unknown');
    if (uri.kind !== 'unknown') throw new Error('the link must be refused');
    expect(uri.reason).toContain('delete');
  });

  it('refuses a link it cannot read at all', () => {
    expect(parsePapyrusUri('not a link at all').kind).toBe('unknown');
  });

  it('reads a file whose name has a space in it', () => {
    const uri = parsePapyrusUri('papyrus://open?file=/books/my%20book.pdf');
    expect(uri).toEqual({ kind: 'open_document', path: '/books/my book.pdf' });
  });

  it('accepts the scheme in any case', () => {
    expect(parsePapyrusUri('PAPYRUS://open?file=/books/book.pdf')).toEqual({
      kind: 'open_document',
      path: '/books/book.pdf',
    });
  });
});

describe('describeUri', () => {
  it('says what the link does', () => {
    expect(describeUri({ kind: 'open_document', path: '/books/book.pdf' })).toBe(
      'Open the document at /books/book.pdf',
    );
  });

  it('says why a link cannot be opened', () => {
    const described = describeUri({ kind: 'unknown', reason: 'the link does not name a file' });
    expect(described).toContain('cannot be opened');
    expect(described).toContain('does not name a file');
  });
});
