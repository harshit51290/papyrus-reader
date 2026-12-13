/**
 * Feature 57. Copy as plain text, preserving line breaks.
 *
 * The default copy path normalises whitespace (`\s+` → one space), which turns
 * a page of prose into one unbroken run and destroys the structure that made
 * it readable — the exact complaint readers have with PDF copy.
 *
 * `toPlainText` keeps the line structure the browser reported:
 *
 * 1. `\r\n` and `\r` normalise to `\n`.
 * 2. Trailing whitespace on each line is dropped (PDF runs often end with a
 *    space from the advance width).
 * 3. Runs of three or more newlines collapse to two, so page-break gaps do
 *    not paste as walls of blank lines.
 * 4. Leading and trailing blank lines are removed.
 * 5. Tabs are expanded to two spaces; nothing else is rewritten — single
 *    spaces, hyphens and arrows survive untouched.
 */

export function toPlainText(raw: string): string {
  if (!raw) return '';

  const normalised = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, '  ');

  const lines = normalised.split('\n').map((line) => line.replace(/\s+$/u, ''));

  const out: string[] = [];
  let blankRun = 0;
  for (const line of lines) {
    if (line === '') {
      blankRun += 1;
      // At most one blank line survives, i.e. paragraph breaks paste as a
      // single empty line.
      if (blankRun > 1) continue;
      out.push('');
      continue;
    }
    blankRun = 0;
    out.push(line);
  }

  // Trim leading and trailing blank lines.
  while (out.length > 0 && out[0] === '') out.shift();
  while (out.length > 0 && out[out.length - 1] === '') out.pop();

  return out.join('\n');
}

/**
 * The plain-text form of the current selection, or null when nothing is
 * selected. Normalises through `toPlainText`, so callers never have to
 * remember to.
 */
export function selectionToPlainText(rawSelection: string | null | undefined): string | null {
  if (!rawSelection) return null;
  const text = toPlainText(rawSelection);
  return text.length > 0 ? text : null;
}
