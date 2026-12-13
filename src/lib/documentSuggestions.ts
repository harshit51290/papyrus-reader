/**
 * Suggestions built from material already in the document: a mind map from
 * real headings and its markmap export, a simplification level from a CEFR
 * band, structure cleanup from page statistics, a crop box from ink bounds,
 * chapter split points, merge order and RTL layout decisions (features 695,
 * 697, 722, 745, 746, 747, 748 and 879).
 *
 * "Suggestion" means a deterministic arrangement of facts the reader can
 * inspect. Nothing here asks a model to write, and nothing here changes the
 * document — the caller still has to accept the suggestion.
 */

// ---- 695. Mind map from real headings -------------------------------------

/** A node in the map; children come from deeper headings. */
export interface MindNode {
  readonly label: string;
  readonly children: readonly MindNode[];
}

/**
 * Build a tree from heading levels, never inventing a node.
 *
 * A jump of more than one level is treated as a sibling of the last node at
 * the shallower level, which is how a document with skipped heading levels
 * is normally read.
 */
interface MutableNode {
  label: string;
  children: MutableNode[];
}

export function mindMapFromHeadings(
  headings: readonly { level: number; text: string }[],
): MindNode[] {
  // Mutable while building, then returned once. A stack of the last node
  // at each level avoids rewriting ancestors when a child arrives.
  const roots: MutableNode[] = [];
  const stack: { level: number; node: MutableNode }[] = [];
  for (const heading of headings) {
    const text = heading.text.trim();
    if (text === '' || !Number.isInteger(heading.level) || heading.level < 1) continue;
    const node: MutableNode = { label: text, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop();
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1].node.children.push(node);
    stack.push({ level: heading.level, node });
  }
  return roots as MindNode[];
}

// ---- 697. Markmap export ---------------------------------------------------

/** Serialize a mind map as the heading list markmap understands. */
export function mindMapToMarkmap(nodes: readonly MindNode[]): string {
  const lines: string[] = [];
  const walk = (children: readonly MindNode[], depth: number) => {
    for (const node of children) {
      lines.push(`${'#'.repeat(Math.min(6, Math.max(1, depth)))} ${node.label}`);
      walk(node.children, depth + 1);
    }
  };
  walk(nodes, 1);
  return lines.join('\n');
}

// ---- 722. Text simplification levels --------------------------------------

/** The six CEFR bands the reader can choose from. */
export type CefrBand = 'a1' | 'a2' | 'b1' | 'b2' | 'c1' | 'c2';

/** A level's limits are advice for a rewrite, not a promise about the text. */
export interface SimplificationLevel {
  readonly maxSentenceWords: number;
  readonly maxWordLength: number;
  readonly label: string;
}

export const SIMPLIFICATION_LEVELS: Readonly<Record<CefrBand, SimplificationLevel>> = {
  a1: { maxSentenceWords: 8, maxWordLength: 7, label: 'A1 — beginner' },
  a2: { maxSentenceWords: 12, maxWordLength: 9, label: 'A2 — elementary' },
  b1: { maxSentenceWords: 18, maxWordLength: 11, label: 'B1 — intermediate' },
  b2: { maxSentenceWords: 25, maxWordLength: 13, label: 'B2 — upper intermediate' },
  c1: { maxSentenceWords: 35, maxWordLength: 16, label: 'C1 — advanced' },
  c2: { maxSentenceWords: 45, maxWordLength: 20, label: 'C2 — proficient' },
};

export function simplificationLevel(band: CefrBand): SimplificationLevel {
  return SIMPLIFICATION_LEVELS[band];
}

// ---- 745. PDF structure cleanup suggestions -------------------------------

/** The page facts the suggestion engine is given; it does not render pages. */
export interface PageStats {
  readonly page: number;
  readonly blank: boolean;
  readonly duplicateOf: number | null;
  readonly tinyTextRuns: number;
}

/** One actionable suggestion, with the page it concerns. */
export interface CleanupSuggestion {
  readonly page: number;
  readonly kind: 'blank' | 'duplicate' | 'tiny_text';
  readonly detail: string;
}

export function structureCleanupSuggestions(pages: readonly PageStats[]): CleanupSuggestion[] {
  const suggestions: CleanupSuggestion[] = [];
  for (const page of pages) {
    if (page.blank) {
      suggestions.push({
        page: page.page,
        kind: 'blank',
        detail: 'This page has no visible content.',
      });
      continue;
    }
    if (page.duplicateOf !== null && page.duplicateOf !== page.page) {
      suggestions.push({
        page: page.page,
        kind: 'duplicate',
        detail: `This page duplicates page ${page.duplicateOf}.`,
      });
    }
    if (page.tinyTextRuns > 0) {
      suggestions.push({
        page: page.page,
        kind: 'tiny_text',
        detail: `${page.tinyTextRuns} text run(s) are smaller than 6 pt.`,
      });
    }
  }
  return suggestions;
}

// ---- 746. Smart crop suggestions ------------------------------------------

/** An ink bounding box inside a page, both in the same units. */
export interface InkBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A crop rectangle clamped to the page, in the caller's units. */
export interface CropBox extends InkBox {}

export function smartCrop(
  pageWidth: number,
  pageHeight: number,
  ink: InkBox,
  padding = 0,
): CropBox | null {
  if (
    ![pageWidth, pageHeight, ink.width, ink.height].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  ) {
    return null;
  }
  const pad = Math.max(0, padding);
  const x = Math.max(0, Math.min(pageWidth - 1, ink.x - pad));
  const y = Math.max(0, Math.min(pageHeight - 1, ink.y - pad));
  const x1 = Math.min(pageWidth, Math.max(x + 1, ink.x + ink.width + pad));
  const y1 = Math.min(pageHeight, Math.max(y + 1, ink.y + ink.height + pad));
  return { x, y, width: x1 - x, height: y1 - y };
}

// ---- 747. Split document suggestions --------------------------------------

/** A chapter and the page it begins on. */
export interface ChapterStart {
  readonly title: string;
  readonly page: number;
}

/** A split part, with inclusive page bounds. */
export interface SplitPart {
  readonly fromPage: number;
  readonly toPage: number;
  readonly title: string;
}

/** Suggest parts no longer than `maxPages`, starting at chapter boundaries. */
export function splitSuggestions(
  chapters: readonly ChapterStart[],
  lastPage: number,
  maxPages: number,
): SplitPart[] {
  if (!Number.isInteger(lastPage) || lastPage < 1 || !Number.isInteger(maxPages) || maxPages < 1) {
    return [];
  }
  const starts = chapters
    .filter(
      (chapter) => Number.isInteger(chapter.page) && chapter.page >= 1 && chapter.page <= lastPage,
    )
    .sort((a, b) => a.page - b.page);
  if (starts.length === 0 || starts[0].page !== 1) {
    starts.unshift({ title: 'Front matter', page: 1 });
  }
  const parts: SplitPart[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const nextStart = index + 1 < starts.length ? starts[index + 1].page : lastPage + 1;
    let fromPage = starts[index].page;
    while (nextStart - fromPage > maxPages) {
      const toPage = fromPage + maxPages - 1;
      parts.push({ fromPage, toPage, title: starts[index].title });
      fromPage = toPage + 1;
    }
    parts.push({ fromPage, toPage: nextStart - 1, title: starts[index].title });
  }
  return parts;
}

// ---- 748. Merge order suggestions -----------------------------------------

/** A document candidate for merging. */
export interface MergeCandidate {
  readonly id: string;
  readonly title: string;
  readonly pageCount: number;
}

/** Natural sort so "Part 2" follows "Part 1", not "Part 10". */
export function suggestMergeOrder(documents: readonly MergeCandidate[]): MergeCandidate[] {
  return [...documents].sort((a, b) => {
    const chunks = (value: string) => value.split(/(\d+)/);
    const left = chunks(a.title);
    const right = chunks(b.title);
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const l = left[index] ?? '';
      const r = right[index] ?? '';
      const lNum = /^\d+$/.test(l);
      const rNum = /^\d+$/.test(r);
      let order: number;
      if (lNum && rNum) order = Number(l) - Number(r);
      else if (lNum) order = -1;
      else if (rNum) order = 1;
      else order = l.localeCompare(r);
      if (order !== 0) return order;
    }
    return a.id.localeCompare(b.id);
  });
}

// ---- 879. RTL UI layout ----------------------------------------------------

/** The two layout directions the UI supports. */
export type LayoutDirection = 'ltr' | 'rtl';

/** Scripts that flow right-to-left, matched by their language subtag. */
const RTL_LANGUAGES = new Set(['ar', 'fa', 'he', 'ps', 'sd', 'ur', 'yi']);

export function directionForLocale(locale: string): LayoutDirection {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  return RTL_LANGUAGES.has(language) ? 'rtl' : 'ltr';
}

/** Map a logical side to a physical CSS side for the active direction. */
export function physicalSide(direction: LayoutDirection, side: 'start' | 'end'): 'left' | 'right' {
  if (direction === 'ltr') return side === 'start' ? 'left' : 'right';
  return side === 'start' ? 'right' : 'left';
}
