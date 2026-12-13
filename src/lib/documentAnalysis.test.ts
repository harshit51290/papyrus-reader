/**
 * The pure half of the document analysis: the table detector, the code
 * detector, the CSV writer and the citation formatters.
 *
 * The expected values are derived from the requirement, not from a run of the
 * code under test. A table's cells are the text that was put at those
 * coordinates; a CSV cell is the text that was quoted; a citation is the
 * fields that were given.
 */

import { describe, expect, it } from 'vitest';
import {
  detectCodeBlocks,
  detectTables,
  toApa,
  toBibtex,
  toCsv,
  toMla,
} from '@/lib/documentAnalysis';
import type { Citation, Table, TableCell } from '@/lib/documentAnalysis';

/**
 * One positioned text run, as PDF.js reports it.
 *
 * The transform is the PDF text matrix: the first four numbers scale the
 * text and the last two place it, so `[1, 0, 0, 1, x, y]` puts a run of
 * height 1 at `(x, y)`.
 */
function run(text: string, x: number, y: number, width: number, fontName = 'Helvetica'): unknown {
  return {
    str: text,
    transform: [1, 0, 0, 1, x, y],
    width,
    fontName,
    pageNumber: 1,
  };
}

/** A cell at a place, for the CSV tests. */
function cell(text: string, x = 0, y = 0, width = 10): TableCell {
  return { text, x, y, width };
}

/** A table of cells, for the CSV tests. */
function table(rows: TableCell[][]): Table {
  return { page_number: 1, rows };
}

/**
 * A CSV reader, so the round trip can be checked rather than assumed.
 *
 * It follows the same rules the writer does: a quoted cell keeps its commas
 * and newlines, and a doubled quote inside a quoted cell is one quote.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = '';
  let quoted = false;
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          current += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      current += ch;
      index += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      index += 1;
      continue;
    }
    if (ch === ',') {
      row.push(current);
      current = '';
      index += 1;
      continue;
    }
    if (ch === '\n') {
      row.push(current);
      rows.push(row);
      row = [];
      current = '';
      index += 1;
      continue;
    }
    current += ch;
    index += 1;
  }
  if (current !== '' || row.length > 0) {
    row.push(current);
    rows.push(row);
  }
  return rows;
}

// ── The table detector ────────────────────────────────────────────────

describe('detectTables', () => {
  it('detects a table whose cells share columns', () => {
    const items = [
      run('Name', 50, 700, 40),
      run('Value', 200, 700, 50),
      run('Entropy', 50, 680, 70),
      run('42', 200, 680, 20),
    ];

    const tables = detectTables(items);

    expect(tables).toHaveLength(1);
    const found = tables[0];
    expect(found.page_number).toBe(1);
    expect(found.rows).toHaveLength(2);
    expect(found.rows[0].map((entry) => entry.text)).toEqual(['Name', 'Value']);
    expect(found.rows[1].map((entry) => entry.text)).toEqual(['Entropy', '42']);
  });

  it('does not detect a paragraph of prose as a table', () => {
    const items = [
      run('The theory of relativity changed the way physicists think about space.', 50, 700, 400),
      run('It was published in 1925 and changed everything that came after it.', 50, 680, 380),
      run('Two prose lines share one band, and one band is not two columns.', 50, 660, 400),
    ];

    expect(detectTables(items)).toEqual([]);
  });

  it('does not detect a table from a pipe character', () => {
    const items = [
      run('const total = a | b;', 50, 700, 200, 'CourierNew'),
      run('const other = c | d;', 50, 680, 200, 'CourierNew'),
    ];

    expect(detectTables(items)).toEqual([]);
  });

  it('keeps the cell positions, because the positions are what make the columns', () => {
    const items = [
      run('Name', 50, 700, 40),
      run('Value', 200, 700, 50),
      run('Entropy', 50, 680, 70),
      run('42', 200, 680, 20),
    ];

    const found = detectTables(items)[0];
    const first = found.rows[0][0];

    expect(first.x).toBe(50);
    expect(first.y).toBe(700);
    expect(first.width).toBe(40);
  });

  it('reports a page number taken from the items', () => {
    const items = [
      { ...(run('Name', 50, 700, 40) as Record<string, unknown>), pageNumber: 7 },
      { ...(run('Value', 200, 700, 50) as Record<string, unknown>), pageNumber: 7 },
      { ...(run('Entropy', 50, 680, 70) as Record<string, unknown>), pageNumber: 7 },
      { ...(run('42', 200, 680, 20) as Record<string, unknown>), pageNumber: 7 },
    ];

    expect(detectTables(items)[0].page_number).toBe(7);
  });

  it('finds nothing in a page with no positioned text', () => {
    expect(detectTables([])).toEqual([]);
    expect(detectTables([{ str: 'no transform' }])).toEqual([]);
  });
});

// ── The CSV writer ────────────────────────────────────────────────────

describe('toCsv', () => {
  it('keeps a cell with a comma and a quote as one cell', () => {
    const csv = toCsv(table([[cell('a,b'), cell('He said "hi"')]]));

    expect(parseCsv(csv)[0]).toEqual(['a,b', 'He said "hi"']);
    expect(parseCsv(csv)[0]).toHaveLength(2);
  });

  it('keeps a cell with a newline in it as one cell', () => {
    const csv = toCsv(table([[cell('first line\nsecond line'), cell('plain')]]));

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(2);
    expect(rows[0][0]).toBe('first line\nsecond line');
  });

  it('writes every row with the same number of cells', () => {
    const csv = toCsv(
      table([
        [cell('Name'), cell('Value'), cell('Note')],
        [cell('Entropy'), cell('42'), cell('a, b')],
      ]),
    );

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveLength(3);
    expect(rows[1]).toHaveLength(3);
    expect(rows[1][2]).toBe('a, b');
  });

  it('leaves an ordinary cell unquoted', () => {
    expect(toCsv(table([[cell('plain')]]))).toBe('plain');
  });
});

// ── The code detector ─────────────────────────────────────────────────

describe('detectCodeBlocks', () => {
  it('finds a monospaced block and the functions it defines', () => {
    const items = [
      run('function greet(name) {', 50, 700, 200, 'CourierNew'),
      run('  console.log(name);', 50, 685, 200, 'CourierNew'),
      run('This paragraph is set in an ordinary face.', 50, 660, 300, 'Helvetica'),
    ];

    const blocks = detectCodeBlocks(items);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].functions).toEqual(['greet']);
    expect(blocks[0].lines).toHaveLength(2);
    expect(blocks[0].text).toContain('function greet(name) {');
  });

  it('reports no code blocks for a document with no monospaced text', () => {
    const items = [
      run('The cat sat on the mat.', 50, 700, 200, 'Helvetica'),
      run('The dog sat on the log.', 50, 680, 200, 'Helvetica'),
    ];

    expect(detectCodeBlocks(items)).toEqual([]);
  });

  it('finds the definitions of several languages', () => {
    const items = [
      run('def parse(text):', 50, 700, 200, 'LiberationMono'),
      run('    return text', 50, 685, 200, 'LiberationMono'),
      run('fn render(state) {', 50, 670, 200, 'LiberationMono'),
      run('}', 50, 655, 200, 'LiberationMono'),
    ];

    const blocks = detectCodeBlocks(items);

    expect(blocks).toHaveLength(1);
    expect(blocks[0].functions).toEqual(['parse', 'render']);
  });
});

// ── The citation formats ──────────────────────────────────────────────

const CITATION: Citation = {
  key: 'smith2020',
  authors: ['Smith, J.', 'Doe, A.'],
  year: 2020,
  title: 'The title of the paper',
  raw: 'Smith, J., & Doe, A. (2020). The title of the paper.',
  page_number: 12,
};

describe('the citation formats', () => {
  it('writes a BibTeX entry', () => {
    expect(toBibtex(CITATION)).toBe(
      '@article{smith2020,\n' +
        '  author = {Smith, J. and Doe, A.},\n' +
        '  title = {The title of the paper},\n' +
        '  year = {2020},\n' +
        '}',
    );
  });

  it('writes an APA reference', () => {
    expect(toApa(CITATION)).toBe('Smith, J., & Doe, A. (2020). The title of the paper.');
  });

  it('writes an MLA reference', () => {
    expect(toMla(CITATION)).toBe('Smith, J., and Doe, A. "The title of the paper" 2020.');
  });

  it('says "n.d." for a reference with no year', () => {
    const undated: Citation = { ...CITATION, year: null };
    expect(toApa(undated)).toBe('Smith, J., & Doe, A. (n.d.). The title of the paper.');
  });

  it('escapes the braces that would break a BibTeX entry', () => {
    const braced: Citation = { ...CITATION, title: 'A {nested} title' };
    expect(toBibtex(braced)).toContain('title = {A \\{nested\\} title}');
  });
});
