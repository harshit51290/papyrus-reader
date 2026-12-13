import { describe, expect, it } from 'vitest';
import {
  batteryLabel,
  canGoBack,
  canGoForward,
  chromeHidesStatusBar,
  chromeHidesToolbar,
  chromeModeLabel,
  clampZoom,
  clockLabel,
  currentTocEntry,
  destinationPage,
  emptyHistory,
  fitToTextColumn,
  goBack,
  goForward,
  historyFromEntries,
  hitsOnPage,
  HISTORY_LIMIT,
  nextHitIndex,
  pageForFraction,
  pageForSliderPosition,
  pageFromHash,
  previousHitIndex,
  pushLocation,
  searchChips,
  statusRows,
  textColumnBounds,
  zoomLabel,
  zoomPercent,
  zoomStep,
  zoomSteps,
  ZOOM_MAX,
  ZOOM_MIN,
  type HistoryEntry,
  type TextRun,
} from '@/lib/navigation';
import type { OutlineEntry, SearchHit } from '@/lib/api';

/** A hit on a page, for the chip and counter tests. */
function hit(page: number, rank = 0): SearchHit {
  return {
    document_id: 'doc',
    page_number: page,
    snippet: `match on ${page}`,
    rank,
  };
}

/** A place the reader was. */
function place(page: number, documentId = 'doc'): HistoryEntry {
  return { document_id: documentId, page, at: `2026-01-31T09:15:0${page % 10}Z` };
}

describe('the zoom is a scale, and the percentage is derived from it', () => {
  it('reads 100% at a scale of one', () => {
    expect(zoomPercent(1)).toBe(100);
    expect(zoomLabel(1)).toBe('100%');
  });

  it('reads the percentage the reader typed', () => {
    // "137" means 137%, so the scale behind it is 1.37.
    expect(zoomPercent(1.37)).toBe(137);
    expect(zoomLabel(1.37)).toBe('137%');
  });

  it('clamps a scale into the range the reader may choose', () => {
    expect(clampZoom(0.1)).toBe(ZOOM_MIN);
    expect(clampZoom(12)).toBe(ZOOM_MAX);
    expect(clampZoom(1.5)).toBe(1.5);
  });

  it('clamps a scale that is not a number to the page at its natural size', () => {
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('steps by a quarter in each direction', () => {
    const steps = zoomSteps(1);
    expect(steps.zoomIn).toBe(1.25);
    expect(steps.zoomOut).toBe(0.75);
  });

  it('does not step past either end of the range', () => {
    expect(zoomSteps(ZOOM_MAX).zoomIn).toBe(ZOOM_MAX);
    expect(zoomSteps(ZOOM_MIN).zoomOut).toBe(ZOOM_MIN);
  });
});

describe('the zoom animation respects reduced motion (feature 19)', () => {
  it('animates towards the new scale when motion is allowed', () => {
    const step = zoomStep(1, 1.25, false);
    expect(step.scale).toBe(1.25);
    expect(step.animate).toBe(true);
    expect(step.durationMs).toBeGreaterThan(0);
  });

  it('puts the page at the new scale immediately when motion is reduced', () => {
    // Reduced motion is not "arrives faster": the page is at the new scale at
    // once, and there is no animation to wait for.
    const step = zoomStep(1, 1.25, true);
    expect(step.scale).toBe(1.25);
    expect(step.animate).toBe(false);
    expect(step.durationMs).toBe(0);
  });

  it('does not animate a zoom that does not move', () => {
    const step = zoomStep(1, 1, false);
    expect(step.scale).toBe(1);
    expect(step.animate).toBe(false);
    expect(step.durationMs).toBe(0);
  });

  it('clamps the target before deciding how to get there', () => {
    expect(zoomStep(1, 99, true).scale).toBe(ZOOM_MAX);
  });
});

describe('fitting the text column (feature 17)', () => {
  it('scales the text to fill the space available', () => {
    // A 200-unit-wide column in 800 units of space is 4×.
    expect(fitToTextColumn(600, 100, 300, 800)).toBe(4);
  });

  it('ignores the margins the text does not use', () => {
    // The same 200 units of text, but the page is 600 wide and the margins
    // have moved: the scale is the same because the text is the same.
    const wide = fitToTextColumn(600, 50, 250, 400);
    const narrow = fitToTextColumn(600, 100, 300, 400);
    expect(wide).toBe(narrow);
  });

  it('refuses bounds that are not inside the page', () => {
    expect(fitToTextColumn(600, 100, 900, 800)).toBe(1);
    expect(fitToTextColumn(600, -10, 300, 800)).toBe(1);
  });

  it('refuses a column with no width', () => {
    expect(fitToTextColumn(600, 300, 300, 800)).toBe(1);
  });

  it('refuses a space with no width', () => {
    expect(fitToTextColumn(600, 100, 300, 0)).toBe(1);
  });
});

describe('finding the text column on a page', () => {
  /** A run of text on one line, in PDF units. */
  function run(left: number, right: number, top: number): TextRun {
    return { left, right, top, bottom: top + 10 };
  }

  it('finds the text block on a single-column page', () => {
    const runs: TextRun[] = [];
    for (let line = 0; line < 8; line++) {
      runs.push(run(72, 523, 100 + line * 14));
    }

    const column = textColumnBounds(runs);
    expect(column).not.toBeNull();
    expect(column?.left).toBe(72);
    expect(column?.right).toBe(523);
  });

  it('finds one column of a two-column page', () => {
    const runs: TextRun[] = [];
    for (let line = 0; line < 8; line++) {
      runs.push(run(50, 250, 100 + line * 14));
      runs.push(run(300, 500, 100 + line * 14));
    }

    const column = textColumnBounds(runs);
    expect(column).not.toBeNull();
    // One column, not the whole two-column block: 200 units wide, not 450.
    expect((column?.right ?? 0) - (column?.left ?? 0)).toBe(200);
  });

  it('is not fooled by an indented quotation inside the body', () => {
    const runs: TextRun[] = [];
    for (let line = 0; line < 8; line++) {
      runs.push(run(72, 523, 100 + line * 14));
    }
    for (let line = 0; line < 3; line++) {
      runs.push(run(140, 400, 220 + line * 14));
    }

    const column = textColumnBounds(runs);
    // The quotation is inside the body's own span, so the body is the column.
    expect(column?.left).toBe(72);
    expect(column?.right).toBe(523);
  });

  it('is not fooled by a page number in the margin', () => {
    const runs: TextRun[] = [];
    for (let line = 0; line < 8; line++) {
      runs.push(run(72, 523, 100 + line * 14));
    }
    runs.push(run(280, 320, 700));

    const column = textColumnBounds(runs);
    expect(column?.left).toBe(72);
    expect(column?.right).toBe(523);
  });

  it('finds nothing on a page with no text', () => {
    expect(textColumnBounds([])).toBeNull();
  });
});

describe('the page scrubber (features 24, 27)', () => {
  it('reads the page a slider position stands for', () => {
    expect(pageForSliderPosition(7, 40)).toBe(7);
  });

  it('keeps a position inside the document', () => {
    expect(pageForSliderPosition(0, 40)).toBe(1);
    expect(pageForSliderPosition(999, 40)).toBe(40);
  });

  it('reads page one for a document with no pages yet', () => {
    expect(pageForSliderPosition(5, 0)).toBe(1);
  });

  it('spreads the track evenly over the document', () => {
    expect(pageForFraction(0, 40)).toBe(1);
    expect(pageForFraction(1, 40)).toBe(40);
    expect(pageForFraction(0.5, 41)).toBe(21);
  });

  it('keeps a fraction inside the document', () => {
    expect(pageForFraction(-1, 40)).toBe(1);
    expect(pageForFraction(2, 40)).toBe(40);
  });
});

describe('the location history (features 81, 82)', () => {
  it('records where the reader has been', () => {
    const stack = pushLocation(emptyHistory(), place(3));
    expect(stack.entries).toHaveLength(1);
    expect(stack.entries[0].page).toBe(3);
    expect(stack.index).toBe(0);
  });

  it('does not record the page the reader is already on', () => {
    let stack = pushLocation(emptyHistory(), place(3));
    stack = pushLocation(stack, place(3));
    expect(stack.entries).toHaveLength(1);
  });

  it('caps the history and drops the oldest entries', () => {
    let stack = emptyHistory();
    for (let page = 1; page <= HISTORY_LIMIT + 10; page++) {
      stack = pushLocation(stack, place(page));
    }

    expect(stack.entries).toHaveLength(HISTORY_LIMIT);
    // The oldest are the ones that go: the recent past is the part anyone
    // looks at.
    expect(stack.entries[0].page).toBe(11);
    expect(stack.entries[stack.entries.length - 1].page).toBe(HISTORY_LIMIT + 10);
  });

  it('goes back to the page the reader was on', () => {
    let stack = emptyHistory();
    stack = pushLocation(stack, place(3));
    stack = pushLocation(stack, place(9));

    const back = goBack(stack);
    expect(back.entry?.page).toBe(3);
    expect(back.stack.index).toBe(0);
  });

  it('goes forward to where the reader left', () => {
    let stack = emptyHistory();
    stack = pushLocation(stack, place(3));
    stack = pushLocation(stack, place(9));

    const back = goBack(stack);
    const forward = goForward(back.stack);
    expect(forward.entry?.page).toBe(9);
  });

  it('knows when there is nowhere to go', () => {
    let stack = emptyHistory();
    expect(canGoBack(stack)).toBe(false);
    expect(canGoForward(stack)).toBe(false);

    stack = pushLocation(stack, place(3));
    expect(canGoBack(stack)).toBe(false);
    expect(canGoForward(stack)).toBe(false);

    stack = pushLocation(stack, place(9));
    expect(canGoBack(stack)).toBe(true);
  });

  it('abandons the forward entries when the reader goes somewhere new', () => {
    let stack = emptyHistory();
    stack = pushLocation(stack, place(3));
    stack = pushLocation(stack, place(9));
    stack = goBack(stack).stack;
    stack = pushLocation(stack, place(20));

    expect(stack.entries.map((entry) => entry.page)).toEqual([3, 20]);
    expect(canGoForward(stack)).toBe(false);
  });

  it('does not treat a place in another document as somewhere to go back to', () => {
    let stack = emptyHistory();
    stack = pushLocation(stack, place(3, 'first'));
    stack = pushLocation(stack, place(7, 'second'));

    expect(stack.entries).toHaveLength(1);
    expect(stack.entries[0].document_id).toBe('second');
    expect(canGoBack(stack)).toBe(false);
  });

  it('rebuilds a stack from places the reader has already been', () => {
    // The stored history is newest first; a reader who opens a book is at its
    // newest place.
    const stack = historyFromEntries([place(9), place(3)]);

    expect(stack.entries.map((entry) => entry.page)).toEqual([3, 9]);
    expect(stack.index).toBe(1);
    expect(canGoBack(stack)).toBe(true);
    expect(goBack(stack).entry?.page).toBe(3);
  });

  it('rebuilds an empty stack from nothing', () => {
    const stack = historyFromEntries([]);

    expect(stack.entries).toHaveLength(0);
    expect(stack.index).toBe(-1);
    expect(canGoBack(stack)).toBe(false);
  });
});

describe('the URL hash (feature 28)', () => {
  it('reads the page a hash names', () => {
    expect(pageFromHash('#page=12')).toBe(12);
  });

  it('reads the page out of a hash with other things in it', () => {
    expect(pageFromHash('#page=12&zoom=130')).toBe(12);
  });

  it('reads a hash with no leading hash sign', () => {
    expect(pageFromHash('page=12')).toBe(12);
  });

  it('has no page for a hash that names nothing', () => {
    expect(pageFromHash('')).toBeNull();
    expect(pageFromHash('#')).toBeNull();
    expect(pageFromHash('#zoom=130')).toBeNull();
  });

  it('has no page for a hash whose page is not a page', () => {
    expect(pageFromHash('#page=0')).toBeNull();
    expect(pageFromHash('#page=-3')).toBeNull();
    expect(pageFromHash('#page=abc')).toBeNull();
    expect(pageFromHash('#page=')).toBeNull();
  });
});

describe('the table of contents follows the reader (features 86, 87)', () => {
  const entries: OutlineEntry[] = [
    { title: 'Introduction', page_number: 1, level: 0 },
    { title: 'Background', page_number: 10, level: 0 },
    { title: 'Method', page_number: 20, level: 1 },
  ];

  it('names the section the reader is in', () => {
    expect(currentTocEntry(entries, 15)?.title).toBe('Background');
  });

  it('names the subsection when the reader is in one', () => {
    // The last entry at or before the page: on the page a chapter and its
    // first subsection share, the reader is in the subsection.
    expect(currentTocEntry(entries, 20)?.title).toBe('Method');
  });

  it('has no section before the first one', () => {
    expect(currentTocEntry(entries, 0)).toBeNull();
  });

  it('has no section in a document with no outline', () => {
    expect(currentTocEntry([], 5)).toBeNull();
  });
});

describe('the status bar (features 151, 152, 153)', () => {
  const now = new Date('2026-01-31T09:15:00Z');

  it('says which page the reader is on and how many there are', () => {
    const rows = statusRows({
      page: 12,
      pageCount: 40,
      zoom: 1.37,
      now,
      battery: null,
      showClock: false,
      showBattery: false,
    });

    const page = rows.find((row) => row.label === 'Page');
    expect(page?.value).toBe('12 of 40');
  });

  it('says the zoom with its percent sign', () => {
    const rows = statusRows({
      page: 1,
      pageCount: 1,
      zoom: 1.37,
      now,
      battery: null,
      showClock: false,
      showBattery: false,
    });

    const zoom = rows.find((row) => row.label === 'Zoom');
    expect(zoom?.value).toBe('137%');
  });

  it('shows the clock when the reader asked for it', () => {
    const rows = statusRows({
      page: 1,
      pageCount: 1,
      zoom: 1,
      now,
      battery: null,
      showClock: true,
      showBattery: false,
    });

    const time = rows.find((row) => row.label === 'Time');
    expect(time).toBeDefined();
    // The bar reads the reader's own zone, so the exact time depends on the
    // machine: what is pinned here is that it is a time, with a zone.
    expect(time?.value).toMatch(/\d{2}:\d{2}/);
  });

  it('carries the clock’s own timezone', () => {
    expect(clockLabel(now, { timeZone: 'UTC', locale: 'en-GB' })).toContain('09:15');
    expect(clockLabel(now, { timeZone: 'UTC', locale: 'en-GB' })).toContain('UTC');
  });

  it('shows the battery when the reader asked for it', () => {
    const rows = statusRows({
      page: 1,
      pageCount: 1,
      zoom: 1,
      now,
      battery: { level: 0.87, charging: false },
      showClock: false,
      showBattery: true,
    });

    const battery = rows.find((row) => row.label === 'Battery');
    expect(battery?.value).toBe('87%');
  });

  it('says nothing about a battery the browser cannot report', () => {
    // `null` means the browser does not say — not that the battery is empty.
    const rows = statusRows({
      page: 1,
      pageCount: 1,
      zoom: 1,
      now,
      battery: null,
      showClock: false,
      showBattery: true,
    });

    expect(rows.find((row) => row.label === 'Battery')).toBeUndefined();
  });

  it('labels a charging battery as charging', () => {
    expect(batteryLabel({ level: 0.5, charging: true })).toBe('50% charging');
    expect(batteryLabel({ level: 0.5, charging: false })).toBe('50%');
    expect(batteryLabel(null)).toBeNull();
  });
});

describe('the window’s chrome (features 157, 158)', () => {
  it('keeps the toolbar in normal and compact modes', () => {
    expect(chromeHidesToolbar('normal')).toBe(false);
    expect(chromeHidesToolbar('compact')).toBe(false);
  });

  it('hides the toolbar in zen mode', () => {
    expect(chromeHidesToolbar('zen')).toBe(true);
    expect(chromeHidesStatusBar('zen')).toBe(true);
  });

  it('names every mode', () => {
    expect(chromeModeLabel('normal')).toBe('Normal');
    expect(chromeModeLabel('compact')).toBe('Compact');
    expect(chromeModeLabel('zen')).toBe('Zen');
  });
});

describe('the search hits (features 70, 71, 72, 78)', () => {
  it('numbers the chips so the reader can see "9 of 40" without counting', () => {
    const chips = searchChips([hit(3), hit(3), hit(8)], 1);
    expect(chips.map((chip) => chip.index)).toEqual([1, 2, 3]);
    expect(chips[1].active).toBe(true);
    expect(chips[0].active).toBe(false);
  });

  it('marks no chip as active when the reader is on none of them', () => {
    const chips = searchChips([hit(3)], -1);
    expect(chips.every((chip) => !chip.active)).toBe(true);
  });

  it('goes to the next match, wrapping round', () => {
    expect(nextHitIndex(3, 0)).toBe(1);
    expect(nextHitIndex(3, 2)).toBe(0);
  });

  it('goes to the previous match, wrapping round', () => {
    expect(previousHitIndex(3, 1)).toBe(0);
    expect(previousHitIndex(3, 0)).toBe(2);
  });

  it('has no match to go to in an empty result set', () => {
    expect(nextHitIndex(0, -1)).toBe(-1);
    expect(previousHitIndex(0, -1)).toBe(-1);
  });

  it('collects the hits on one page for the page to paint', () => {
    const hits = [hit(3), hit(8), hit(3)];
    expect(hitsOnPage(hits, 3)).toHaveLength(2);
    expect(hitsOnPage(hits, 8)).toHaveLength(1);
    expect(hitsOnPage(hits, 9)).toHaveLength(0);
  });
});

describe('named destinations (feature 88)', () => {
  it('names the page a destination points at', () => {
    const page = destinationPage(['ref-1', { name: 'XYZ' }], (reference) =>
      reference === 'ref-1' ? 11 : null,
    );
    expect(page).toBe(12);
  });

  it('has no page for a destination that points nowhere', () => {
    expect(destinationPage(['ref-1'], () => null)).toBeNull();
    expect(destinationPage([], () => 0)).toBeNull();
    expect(destinationPage('not an array', () => 0)).toBeNull();
    expect(destinationPage(null, () => 0)).toBeNull();
  });
});
