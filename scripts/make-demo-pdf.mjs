/**
 * Generates a demo PDF with a nested outline (table of contents).
 *
 * Not a test fixture — the Rust suite builds its own PDFs inline so it stays
 * hermetic. This exists so a human can open the app, import a file, and check
 * that the contents panel, breadcrumb, and section navigation work.
 *
 * Run: node scripts/make-demo-pdf.mjs [outputPath] [--no-outline]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const withOutline = !args.includes('--no-outline');
const OUT = args.find((a) => !a.startsWith('--')) ?? join(tmpdir(), 'papyrus-demo.pdf');

const PAGE_COUNT = 12;

/**
 * Document outline as `[title, firstPage, level]`.
 *
 * `firstPage` is 1-based and must be non-decreasing, which is what a real
 * generated outline looks like.
 */
const OUTLINE = [
  ['Front Matter', 1, 0],
  ['Preface', 1, 1],
  ['Introduction', 2, 0],
  ['The Problem', 2, 1],
  ['Prior Work', 3, 1],
  ['Methods', 5, 0],
  ['Data Collection', 5, 1],
  ['Analysis', 6, 1],
  ['Results', 8, 0],
  ['Quantitative', 8, 1],
  ['Qualitative', 9, 1],
  ['Discussion', 10, 0],
  ['Limitations', 11, 1],
  ['Conclusion', 12, 0],
];

// Object layout, allocated sequentially so no two blocks overlap:
//   1 Catalog, 2 Pages, 3 Font, 4 Info,
//   5 Outlines root (omitted with --no-outline),
//   6..(5+n) outline items,
//   then one content stream per page,
//   then the page objects, each pointing at its own stream.
const CATALOG = 1;
const PAGES = 2;
const FONT = 3;
const INFO = 4;
const OUTLINES_ROOT = 5;
const FIRST_ITEM = OUTLINES_ROOT + 1;
const LAST_ITEM = FIRST_ITEM + OUTLINE.length - 1;
const CONTENT_FIRST = LAST_ITEM + 1;
const FIRST_PAGE = CONTENT_FIRST + PAGE_COUNT;

const objects = [];

objects.push(
  `<< /Type /Catalog /Pages ${PAGES} 0 R${withOutline ? ` /Outlines ${OUTLINES_ROOT} 0 R` : ''} /Info ${INFO} 0 R >>`,
);

objects.push(
  `<< /Type /Pages /Count ${PAGE_COUNT} /Kids [${Array.from(
    { length: PAGE_COUNT },
    (_, i) => `${FIRST_PAGE + i} 0 R`,
  ).join(' ')}] >>`,
);

objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

objects.push(
  '<< /Title (Papyrus Reader demo document) /Author (Papyrus Team) ' +
    '/Producer (make-demo-pdf.mjs) /Keywords (demo, outline, search) >>',
);

if (withOutline) {
  objects.push(''); // Outlines root, patched below.
  for (const _ of OUTLINE) objects.push(''); // items, patched below
}

// ── Content streams ────────────────────────────────────────────────────
// One stream per page; page 1 additionally carries a display title.
const pageText = (n) => {
  const heading = n === 1 ? 'Papyrus Reader' : `Page ${n}`;
  const body =
    n === 1
      ? 'A demo document with a table of contents.'
      : `The quick brown fox jumps over the lazy dog. Section body for page ${n}.`;
  const tail =
    n === 1
      ? 'Search for fox to test full-text indexing.'
      : 'Mentioned here: fox, dog, and lazy for search.';
  return (
    `BT /F1 24 Tf 72 700 Td (${heading}) Tj ET ` +
    `BT /F1 12 Tf 72 660 Td (${body}) Tj ET ` +
    `BT /F1 12 Tf 72 640 Td (${tail}) Tj ET`
  );
};

// One content stream per page, emitted right after the outline block.
for (let i = 0; i < PAGE_COUNT; i++) {
  const text = pageText(i + 1);
  objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
}

// ── Outline tree ───────────────────────────────────────────────────────
// Build a real tree from the flat (title, page, level) list first. Linking by
// flat index instead would chain every level-1 entry to the next level-1 entry
// regardless of parent, which is not what a PDF outline means.
const nodes = OUTLINE.map(([title, page, level], index) => ({
  title,
  page,
  level,
  index,
  parent: null,
  children: [],
}));

// A node's parent is the most recent node one level shallower.
const byLevel = [];
for (const node of nodes) {
  byLevel[node.level] = node;
  const parentLevel = node.level - 1;
  const parent = parentLevel >= 0 ? byLevel[parentLevel] : null;
  if (parent && parent !== node) {
    node.parent = parent;
    parent.children.push(node);
  }
}

const roots = nodes.filter((n) => !n.parent);
const ref = (node) => FIRST_ITEM + node.index;

/** Total visible descendants, as /Count requires. */
function countDescendants(node) {
  return node.children.reduce((sum, c) => sum + 1 + countDescendants(c), 0);
}

const lastItem = ref(
  roots[roots.length - 1].children.length ? roots[roots.length - 1] : roots[roots.length - 1],
);

// Walk the tree depth-first, assigning /Prev, /Next, /First to every node.
function assign(node, parentRef) {
  const siblings = node.parent ? node.parent.children : roots;
  const pos = siblings.indexOf(node);
  const prev = pos > 0 ? siblings[pos - 1] : null;
  const next = pos < siblings.length - 1 ? siblings[pos + 1] : null;

  const target = FIRST_PAGE + node.page - 1;
  let dict =
    `<< /Title (${node.title}) /Parent ${parentRef} 0 R ` +
    `/Dest [${target} 0 R /XYZ null null null]`;
  if (prev) dict += ` /Prev ${ref(prev)} 0 R`;
  if (next) dict += ` /Next ${ref(next)} 0 R`;
  if (node.children.length) {
    dict += ` /First ${ref(node.children[0])} 0 R /Count ${countDescendants(node)}`;
  }
  dict += ' >>';
  objects[ref(node) - 1] = dict;

  for (const child of node.children) assign(child, ref(node));
}

const firstRoot = roots[0];
objects[OUTLINES_ROOT - 1] =
  `<< /Type /Outlines /First ${ref(firstRoot)} 0 R /Count ${nodes.length} >>`;
for (const root of roots) assign(root, OUTLINES_ROOT);
const veryLast = lastNode(roots);
if (veryLast) {
  objects[OUTLINES_ROOT - 1] =
    `<< /Type /Outlines /First ${ref(firstRoot)} 0 R /Last ${ref(veryLast)} 0 R ` +
    `/Count ${nodes.length} >>`;
}

/** Deepest last node in document order — what /Last on the root refers to. */
function lastNode(list) {
  let node = list[list.length - 1];
  while (node && node.children.length) node = node.children[node.children.length - 1];
  return node;
}

// ── Page objects ───────────────────────────────────────────────────────
for (let i = 0; i < PAGE_COUNT; i++) {
  objects[FIRST_PAGE - 1 + i] =
    `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [0 0 595 842] ` +
    `/Resources << /Font << /F1 ${FONT} 0 R >> >> /Contents ${CONTENT_FIRST + i} 0 R >>`;
}

// ── Serialise ──────────────────────────────────────────────────────────
let out = '%PDF-1.7\n';
const offsets = [];
objects.forEach((body, i) => {
  offsets.push(out.length);
  out += `${i + 1} 0 obj\n${body}\nendobj\n`;
});

const startxref = out.length;
out += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
out += `trailer\n<< /Size ${offsets.length + 1} /Root ${CATALOG} 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, out, 'latin1');

console.log(`Wrote ${PAGE_COUNT}-page demo PDF to ${OUT}`);
console.log(withOutline ? `Outline: ${OUTLINE.length} entries` : 'Outline: none');
