/**
 * The interoperability domain.
 *
 * The tests pin the three things that can go wrong without a human
 * noticing: a file name that turns out to be a path, a payload that arrives
 * half-formed and is read as if it were whole, and a format set that drifts
 * away from the one the Rust core accepts.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPORT_OPTIONS,
  INTEROP_FORMATS,
  exportOptionsToWire,
  formatWritesPdf,
  interopFormatLabel,
  obsidianMarkLink,
  obsidianNoteFileName,
  parseBibEntry,
  parseBibtexImport,
  parseExportReport,
  parseImportReport,
  parseInteropPageRange,
  parsePluginApi,
  safeFileName,
  wikilinkTitle,
  type InteropFormat,
} from '@/lib/interop';

describe('the format set', () => {
  it('holds exactly the seven formats the core accepts', () => {
    expect([...INTEROP_FORMATS]).toEqual([
      'obsidian',
      'enex',
      'bibtex',
      'annotations-sheet',
      'text-to-pdf',
      'markdown-to-pdf',
      'html-to-pdf',
    ]);
  });

  it('gives every format a name the reader would use', () => {
    for (const format of INTEROP_FORMATS) {
      expect(interopFormatLabel(format)).not.toBe('');
    }
  });

  it('knows which three formats write a PDF', () => {
    const writing = INTEROP_FORMATS.filter(formatWritesPdf);
    expect(writing).toEqual(['text-to-pdf', 'markdown-to-pdf', 'html-to-pdf']);
  });

  it('refuses a format it does not have', () => {
    // The label function is exhaustive: a format added to the union without
    // a label is a compile error, not a blank row.
    const exhaustive = (format: InteropFormat): string => {
      switch (format) {
        case 'obsidian':
        case 'enex':
        case 'bibtex':
        case 'annotations-sheet':
        case 'text-to-pdf':
        case 'markdown-to-pdf':
        case 'html-to-pdf':
          return interopFormatLabel(format);
        default: {
          const _exhaustive: never = format;
          return _exhaustive;
        }
      }
    };
    expect(exhaustive('obsidian')).toBe('Obsidian notes');
  });
});

describe('the file name', () => {
  it('turns a title that is a path into a name', () => {
    expect(safeFileName('../../etc/passwd')).toBe('etc passwd');
    expect(safeFileName('C:\\Windows\\System32')).toBe('C Windows System32');
  });

  it('never holds a separator or a traversal', () => {
    for (const title of ['../../etc/passwd', 'a/b', 'a\\b', '..', './x']) {
      const name = safeFileName(title);
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
      expect(name).not.toContain('..');
    }
  });

  it('is never empty', () => {
    expect(safeFileName('')).toBe('document');
    expect(safeFileName('   ')).toBe('document');
    expect(safeFileName('///')).toBe('document');
  });

  it('keeps the letters and the numbers of a title', () => {
    expect(safeFileName('Chapter 1')).toBe('Chapter 1');
    expect(safeFileName('The-Hollow_City')).toBe('The-Hollow_City');
  });

  it('collapses a run of unusable characters into one space', () => {
    expect(safeFileName('a...b')).toBe('a b');
    expect(safeFileName('a   b')).toBe('a b');
  });

  it('refuses a name Windows will not create', () => {
    expect(safeFileName('CON')).toBe('_CON');
    expect(safeFileName('nul')).toBe('_nul');
  });

  it('is trimmed to a length every filesystem accepts', () => {
    const name = safeFileName('x'.repeat(200));
    expect(name.length).toBe(80);
  });

  it('names the note file after the document', () => {
    expect(obsidianNoteFileName('../../etc/passwd')).toBe('etc passwd.md');
    expect(obsidianNoteFileName('The Book')).toBe('The Book.md');
  });
});

describe('the wikilink', () => {
  it('carries the page number', () => {
    expect(obsidianMarkLink('The Book', 3)).toBe('[[The Book#page=3]]');
  });

  it('removes the characters Obsidian reads as its own syntax', () => {
    expect(wikilinkTitle('A|B')).toBe('A B');
    expect(wikilinkTitle('A[B]C')).toBe('A B C');
    expect(wikilinkTitle('  ')).toBe('Untitled');
  });
});

describe('the export plan', () => {
  it('starts with the titles and the tags travelling', () => {
    expect(DEFAULT_EXPORT_OPTIONS.includeTitles).toBe(true);
    expect(DEFAULT_EXPORT_OPTIONS.includeTags).toBe(true);
    expect(DEFAULT_EXPORT_OPTIONS.pageRange).toBeNull();
  });

  it('sends the options under the names the core reads', () => {
    const range = parseInteropPageRange('3-9');
    expect(range).not.toBeNull();
    expect(
      exportOptionsToWire({
        includeTitles: false,
        includeTags: true,
        pageRange: range,
      }),
    ).toEqual({
      includeTitles: false,
      includeTags: true,
      pageRange: { first: 3, last: 9 },
    });
  });

  it('sends no range when every page is in scope', () => {
    expect(exportOptionsToWire({ ...DEFAULT_EXPORT_OPTIONS, pageRange: null })).toEqual({
      includeTitles: true,
      includeTags: true,
      pageRange: null,
    });
  });

  it('refuses a range that could not exist', () => {
    expect(parseInteropPageRange('9-2')).toBeNull();
    expect(parseInteropPageRange('0-2')).toBeNull();
    expect(parseInteropPageRange('nonsense')).toBeNull();
    expect(parseInteropPageRange('')).toBeNull();
  });
});

describe('the export report', () => {
  it('is read as numbers and paths', () => {
    const report = parseExportReport({
      files: ['C:/vault/The Book.md'],
      documents: 1,
      marks: 12,
      skipped: [{ subject: 'Another Book', reason: 'it has no file' }],
    });
    expect(report.files).toEqual(['C:/vault/The Book.md']);
    expect(report.documents).toBe(1);
    expect(report.marks).toBe(12);
    expect(report.skipped[0].reason).toBe('it has no file');
  });

  it('refuses a report that is not one', () => {
    expect(() => parseExportReport('written')).toThrow(/must be an object/);
    expect(() => parseExportReport({ documents: 'one' })).toThrow(/must be a number/);
    expect(() => parseExportReport({ files: [1] })).toThrow(/must be a string/);
  });
});

describe('the import report', () => {
  it('is read as numbers and a path', () => {
    const report = parseImportReport({
      path: 'C:/out/notes.pdf',
      pages: 3,
      lines: 120,
      warnings: ['the Markdown was flattened to its text'],
    });
    expect(report.path).toBe('C:/out/notes.pdf');
    expect(report.pages).toBe(3);
    expect(report.lines).toBe(120);
    expect(report.warnings).toHaveLength(1);
  });

  it('refuses a report that is not one', () => {
    expect(() => parseImportReport(null)).toThrow(/must be an object/);
    expect(() => parseImportReport({ path: 'a.pdf', pages: 'three' })).toThrow(/must be a number/);
  });
});

describe('the BibTeX entries', () => {
  it('reads the good entries and the issues together', () => {
    const parsed = parseBibtexImport({
      entries: [
        {
          key: 'smith2020',
          entry_type: 'article',
          fields: { author: 'Alice Smith', year: '2020' },
        },
      ],
      issues: [{ line: 7, reason: 'the entry has no citation key' }],
    });
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0].key).toBe('smith2020');
    expect(parsed.entries[0].entryType).toBe('article');
    expect(parsed.entries[0].fields.author).toBe('Alice Smith');
    expect(parsed.issues[0].line).toBe(7);
  });

  it('reads an entry with no fields as an entry with no fields', () => {
    const entry = parseBibEntry({ key: 'lonely', entry_type: 'misc', fields: {} });
    expect(entry.fields).toEqual({});
  });

  it('refuses a half-formed entry rather than reading it as whole', () => {
    expect(() => parseBibEntry({ entry_type: 'book' })).toThrow(/must be a string/);
    expect(() => parseBibEntry({ key: 'a', entry_type: 'book', fields: { year: 2020 } })).toThrow(
      /must be a string/,
    );
  });
});

describe('the plugin API', () => {
  it('reads the commands and the example', () => {
    const api = parsePluginApi({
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
        name: 'A sheet',
        summary: 'The first call.',
        code: "await invoke('interop_annotations_sheet', { documentId: 'd1' });",
      },
    });
    expect(api.commands[0].name).toBe('interop_annotations_sheet');
    expect(api.commands[0].arguments[0].required).toBe(true);
    expect(api.sample.code).toContain('interop_annotations_sheet');
  });

  it('refuses a surface it cannot read', () => {
    expect(() => parsePluginApi({ version: '1' })).toThrow(/must be an object/);
    expect(() =>
      parsePluginApi({
        version: '1',
        commands: [],
        sample: { name: 'a', summary: 'b' },
      }),
    ).toThrow(/must be a string/);
  });
});
