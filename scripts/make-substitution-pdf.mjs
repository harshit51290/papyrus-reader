/**
 * Generates a fixture PDF whose only font is not embedded, so PDF.js has to
 * substitute one and apply its `scaleX` correction to the text layer.
 *
 * The demo PDF uses Helvetica, a base-14 font PDF.js ships metrics for, so the
 * text layer it feeds is never corrected — it lines up because nothing has to
 * be substituted. This file exists to cover the branch where a font *is*
 * substituted, which is the one most likely to leave the transparent text
 * drifting off the painted glyphs.
 *
 * The font is `/PapyrusSubstitutionTest`: not a base-14 name, not an embedded
 * program (there is no `/FontFile`), and not a font any machine is going to
 * have. The advances are deliberately 78% of Helvetica's, so the substitute's
 * measured glyphs and the PDF's declared advances disagree and the `scaleX`
 * correction has real work to do — a fixture whose widths happened to match
 * Arial would pass the alignment assertions while exercising nothing.
 *
 * Run: node scripts/make-substitution-pdf.mjs [outputPath]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

const args = process.argv.slice(2);
const OUT = args.find((a) => !a.startsWith('--')) ?? join(tmpdir(), 'papyrus-substitution.pdf');

const PAGE_COUNT = 3;

/**
 * Helvetica's advances, chars 32..126, scaled to make a narrow corporate face.
 *
 * Kept as a literal table rather than derived at run time so the fixture is
 * byte-for-byte reproducible.
 */
const NARROWING = 0.78;
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const FIRST_CHAR = 32;
const LAST_CHAR = FIRST_CHAR + HELVETICA_WIDTHS.length - 1;
const WIDTHS = HELVETICA_WIDTHS.map((w) => Math.round(w * NARROWING));

/** Parenthesised PDF string literal: `(`, `)` and `\` are the only escapes. */
const pdfString = (text) => `(${text.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[\r\n]/g, ' ')})`;

// Object layout, allocated sequentially so no two blocks overlap:
//   1 Catalog, 2 Pages, 3 Font, 4 Info, 5 FontDescriptor,
//   6..8 content streams, then 9..11 page objects.
const CATALOG = 1;
const PAGES = 2;
const FONT = 3;
const INFO = 4;
const DESCRIPTOR = 5;
const CONTENT_FIRST = 6;
const FIRST_PAGE = CONTENT_FIRST + PAGE_COUNT;

const objects = [];

objects.push(`<< /Type /Catalog /Pages ${PAGES} 0 R /Info ${INFO} 0 R >>`);

objects.push(
  `<< /Type /Pages /Count ${PAGE_COUNT} /Kids [${Array.from(
    { length: PAGE_COUNT },
    (_, i) => `${FIRST_PAGE + i} 0 R`,
  ).join(' ')}] >>`,
);

// No `/FontFile` anywhere in the descriptor below: this is the whole point.
objects.push(
  `<< /Type /Font /Subtype /Type1 /BaseFont /PapyrusSubstitutionTest ` +
    `/FirstChar ${FIRST_CHAR} /LastChar ${LAST_CHAR} ` +
    `/Widths [${WIDTHS.join(' ')}] /Encoding /WinAnsiEncoding ` +
    `/FontDescriptor ${DESCRIPTOR} 0 R >>`,
);

objects.push(
  '<< /Title (Papyrus Reader substitution fixture) /Author (Papyrus Team) ' +
    '/Producer (make-substitution-pdf.mjs) ' +
    '/Keywords (substitution, text layer, scaleX, e2e) >>',
);

// `/Flags 32` is Nonsymbolic, so PDF.js picks `sans-serif` as the fallback
// family deterministically rather than something machine-dependent.
objects.push(
  `<< /Type /FontDescriptor /FontName /PapyrusSubstitutionTest /Flags 32 ` +
    `/FontBBox [-120 -210 980 910] /ItalicAngle 0 /Ascent 900 /Descent -210 ` +
    `/CapHeight 700 /StemV 80 /MissingWidth 500 >>`,
);

// ── Content streams ────────────────────────────────────────────────────
// Two portrait pages and one landscape, each with a long varied line. Page 3's
// text is drawn through a rotated text matrix, so it also covers the `rotate()`
// half of the transform PDF.js writes per run.
const BODY = [
  'The quick brown fox jumps over the lazy dog, twice, while a substitution test watches; is it still legible?',
  'A narrow corporate face never embedded: check that the transparent text, not the painted glyphs, decides where a word ends.',
  'Rotated ninety degrees so that the correction runs along the other axis entirely.',
];

/** One page: a heading plus a body line, both in the substituted font. */
function contentStream(index) {
  const landscape = index === 1;
  // The landscape box is 595 tall, so its heading has to sit lower or it falls
  // off the page and never reaches the text layer at all.
  const headingY = landscape ? 500 : 760;
  const top = landscape ? 440 : 700;
  const heading = `Substitution fixture, page ${index + 1}.`;
  const body = BODY[index];
  const prologue = `BT /F1 20 Tf 64 ${headingY} Td ${pdfString(heading)} Tj ET `;

  if (!landscape) {
    return (
      prologue +
      `BT /F1 11 Tf 64 ${top} Td ${pdfString(body)} Tj ET ` +
      // A second line, so the layer has more than one run per page to place.
      `BT /F1 11 Tf 64 ${top - 18} Td ${pdfString(
        `Second line, page ${index + 1}: mixed CASE, digits 0123456789, and punctuation -- dashes, semicolons; commas.`,
      )} Tj ET`
    );
  }

  // The rotated run lives on the portrait page 3, below.
  return (
    prologue +
    `BT /F1 11 Tf 64 ${top} Td ${pdfString(body)} Tj ET ` +
    `BT /F1 11 Tf 64 ${top - 18} Td ${pdfString(
      `Landscape line two: the wider box must not change how a run is corrected.`,
    )} Tj ET`
  );
}

for (let i = 0; i < PAGE_COUNT; i++) {
  const text = contentStream(i);
  if (i === 2) {
    // Rotated text matrix: the baseline runs down the page, so PDF.js emits
    // `rotate(...)` alongside the `scaleX(...)`.
    const rotated = `BT /F1 12 Tf 0 -1 1 0 120 700 Tm ${pdfString('Rotated ninety degrees, so the correction runs along the other axis: vertical, sideways, and still selectable.')} Tj ET`;
    objects.push(`<< /Length ${(text + rotated).length} >>\nstream\n${text}${rotated}\nendstream`);
    continue;
  }
  objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
}

// ── Page objects ───────────────────────────────────────────────────────
// Two portrait pages and one landscape page.
const MEDIA_BOXES = ['0 0 595 842', '0 0 842 595', '0 0 595 842'];
for (let i = 0; i < PAGE_COUNT; i++) {
  objects[FIRST_PAGE - 1 + i] =
    `<< /Type /Page /Parent ${PAGES} 0 R /MediaBox [${MEDIA_BOXES[i]}] ` +
    `/Resources << /Font << /F1 ${FONT} 0 R >> >> /Contents ${CONTENT_FIRST + i} 0 R >>`;
}

// ── Serialise ──────────────────────────────────────────────────────────
// Deterministic: no /CreationDate, no /ID, no randomness. The demo generator
// has the same property, so re-running either script is a no-op on the bytes.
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

console.log(`Wrote ${PAGE_COUNT}-page substitution PDF to ${OUT}`);
console.log(
  `Font: /PapyrusSubstitutionTest, not embedded, ${WIDTHS.length} advances at ${NARROWING}x Helvetica`,
);
