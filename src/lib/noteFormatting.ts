/**
 * Markdown formatting actions for the note editor (feature 523).
 *
 * The note body is a textarea, so "rich text" here means Markdown shortcuts
 * with honest behaviour: wrap the selection in emphasis markers, or
 * toggle a bulleted list on the lines the selection covers. No contenteditable
 * and no hidden state — what the reader sees in the textarea is what is
 * stored.
 *
 * Everything is pure: position in, position out. The panel owns the textarea;
 * this module owns the text arithmetic.
 *
 * Two decisions carry the design.
 *
 * - **Toggle, never stack.** Applying bold to an already-bolded selection
 *   removes the markers; applying a list to a listed block removes the
 *   markers. An editor that wraps twice surprises the reader.
 * - **The selection survives the edit.** The returned range is exactly the
 *   text the reader had selected, re-pointed at its new location, so a
 *   follow-up Shift+Arrow does what they expect.
 */

export interface TextEdit {
  /** The new body text. */
  body: string;
  /** Where the selection starts after the edit. */
  selectionStart: number;
  /** Where the selection ends after the edit. */
  selectionEnd: number;
}

/**
 * Wraps the selection in `marker`, or unwraps it when the markers are already
 * there.
 *
 * `marker` is `**` for bold and `*` for italic. An empty selection inserts a
 * marker pair and puts the caret between them.
 */
export function toggleInline(
  body: string,
  selectionStart: number,
  selectionEnd: number,
  marker: '**' | '*',
): TextEdit {
  const start = Math.max(0, Math.min(selectionStart, body.length));
  const end = Math.max(start, Math.min(selectionEnd, body.length));
  const width = marker.length;

  // Case 1: the selection itself carries the markers — unwrap inside it.
  if (
    body.slice(start, end).startsWith(marker) &&
    body.slice(start, end).endsWith(marker) &&
    end - start >= width * 2
  ) {
    const inner = body.slice(start + width, end - width);
    return {
      body: body.slice(0, start) + inner + body.slice(end),
      selectionStart: start,
      selectionEnd: start + inner.length,
    };
  }

  // Case 2: the markers sit just outside the selection — unwrap there.
  if (body.slice(start - width, start) === marker && body.slice(end, end + width) === marker) {
    return {
      body: body.slice(0, start - width) + body.slice(start, end) + body.slice(end + width),
      selectionStart: start - width,
      selectionEnd: end - width,
    };
  }

  // Case 3: nothing to unwrap — wrap.
  const selected = body.slice(start, end);
  return {
    body: body.slice(0, start) + marker + selected + marker + body.slice(end),
    selectionStart: start + width,
    selectionEnd: start + width + selected.length,
  };
}

/** Where the line containing `index` starts. */
function lineStart(body: string, index: number): number {
  const lastBreak = body.lastIndexOf('\n', index - 1);
  return lastBreak === -1 ? 0 : lastBreak + 1;
}

/** Where the line containing `index` ends (exclusive of the newline). */
function lineEnd(body: string, index: number): number {
  const nextBreak = body.indexOf('\n', index);
  return nextBreak === -1 ? body.length : nextBreak;
}

/**
 * Toggles a bulleted list (`- `) on the lines covered by the selection.
 *
 * Every non-empty line in scope gains or loses the marker. Blank lines in
 * the middle of a list are left alone — they are paragraph breaks, not list
 * items. The returned selection covers the edited block.
 */
export function toggleBulletList(
  body: string,
  selectionStart: number,
  selectionEnd: number,
): TextEdit {
  const start = Math.max(0, Math.min(selectionStart, body.length));
  const end = Math.max(start, Math.min(selectionEnd, body.length));
  const blockStart = lineStart(body, start);
  const blockEnd = lineEnd(body, end);

  const block = body.slice(blockStart, blockEnd);
  const lines = block.split('\n');
  const nonEmpty = lines.filter((line) => line.trim() !== '');
  const allListed = nonEmpty.length > 0 && nonEmpty.every((line) => line.startsWith('- '));

  const next = lines.map((line) => {
    if (line.trim() === '') return line;
    return allListed ? line.replace(/^- /, '') : `- ${line}`;
  });
  const nextBlock = next.join('\n');
  return {
    body: body.slice(0, blockStart) + nextBlock + body.slice(blockEnd),
    selectionStart: blockStart,
    selectionEnd: blockStart + nextBlock.length,
  };
}
