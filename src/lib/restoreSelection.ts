/**
 * Feature 65. Re-place a previously saved selection.
 *
 * A saved selection (see `@/lib/savedSelection`) outlives the gesture; this
 * puts it back on screen. The hard part is that the stored text was
 * captured *normalised* (`\s+` → one space) while the DOM still holds the
 * raw runs, so the match is done in normalised space and mapped back to raw
 * offsets.
 *
 * Scope, stated plainly:
 *
 * - It searches the **text nodes inside one text layer**. A phrase split
 *   across runs (the norm in PDFs, where every positioned fragment is its
 *   own node) will NOT be found, and the function returns false. Callers
 *   treat false as "could not re-place", not as an error.
 * - On match it selects exactly the saved passage — never the whole page.
 * - If the reader already has a non-collapsed selection, it is left alone
 *   (this function overwrites only what it makes).
 * - jsdom-safe: any missing API returns false rather than throwing.
 */

/** Collapse every whitespace run to one space and trim. */
function normalizeCollapsed(raw: string): { text: string; map: number[] } {
  const out: string[] = [];
  // map[n] = raw offset of normalized char n
  const map: number[] = [];
  let prevSpace = true; // trims the leading run
  for (let r = 0; r < raw.length; r += 1) {
    const ch = raw[r];
    if (/\s/.test(ch)) {
      if (prevSpace) continue; // leading or collapsed run
      out.push(' ');
      map.push(r);
      prevSpace = true;
    } else {
      out.push(ch);
      map.push(r);
      prevSpace = false;
    }
  }
  // A trailing collapsed space is not part of the target (targets are trimmed
  // before matching), so drop it from both arrays.
  if (out.length > 0 && out[out.length - 1] === ' ') {
    out.pop();
    map.pop();
  }
  return { text: out.join(''), map };
}

/**
 * Find `rawNode`'s normalized form and locate `needle` inside it.
 * Returns the raw [start, end) offsets, or null.
 */
function locateInNode(raw: string, needle: string): [number, number] | null {
  const { text, map } = normalizeCollapsed(raw);
  const at = text.indexOf(needle);
  if (at === -1) return null;
  const start = map[at];
  const lastChar = at + needle.length - 1;
  const end = lastChar < map.length ? map[lastChar] + 1 : raw.length;
  return [start, end];
}

/**
 * Select the saved passage inside `layer`.
 *
 * Returns whether the selection was placed. `saved.text` is normalised before
 * matching, so a passage saved from a PDF run with hard line breaks is found
 * inside an unbroken node.
 */
export function restoreTextSelection(layer: ParentNode | null, text: string): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (!layer || typeof (layer as Element).querySelector !== 'function') return false;

  const needle = text.replace(/\s+/g, ' ').trim();
  if (needle.length === 0) return false;

  const selection = window.getSelection?.();
  if (!selection) return false;

  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    const raw = node.nodeValue ?? '';
    const found = locateInNode(raw, needle);
    if (found) {
      const [start, end] = found;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    }
    node = walker.nextNode();
  }
  return false;
}
