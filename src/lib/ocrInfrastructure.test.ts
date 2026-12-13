/**
 * Tests for OCR infrastructure (features 603, 604, 605, 606, 628, 634, 646,
 * 647, 650, 659 and 660).
 *
 * No OCR engine is involved: these tests pin the queue, the progress math and
 * the refusals, which are the parts that would otherwise fail silently while
 * the reader waited for pages that never arrive.
 */

import { describe, expect, it } from 'vitest';
import {
  appendOcrError,
  EMPTY_OCR_QUEUE,
  enqueueOcrPages,
  finishOcrJob,
  looksScanned,
  nextOcrJob,
  OCR_ERROR_LIMIT,
  ocrAccuracy,
  ocrClipboardText,
  ocrLayerVisible,
  ocrOnlyFilter,
  ocrProgress,
  ocrSearchMetadata,
  parseOcrPlugin,
  registerOcrPlugin,
  selectedOcrPages,
  type OcrError,
} from '@/lib/ocrInfrastructure';

describe('scanned page detection (feature 603)', () => {
  it('spots an image-heavy page with almost no text', () => {
    expect(looksScanned({ textChars: 3, imageCoverage: 0.95, pageCount: 1 })).toBe(true);
    expect(looksScanned({ textChars: 500, imageCoverage: 0.95, pageCount: 1 })).toBe(false);
    expect(looksScanned({ textChars: 3, imageCoverage: 0.4, pageCount: 1 })).toBe(false);
  });
});

describe('background OCR queue (feature 604)', () => {
  it('queues valid pages once and runs them in order', () => {
    const queued = enqueueOcrPages(EMPTY_OCR_QUEUE, [2, 2, 0, 3]);
    expect(queued.map((job) => job.page)).toEqual([2, 3]);
    const first = nextOcrJob(queued);
    expect(first.job).toEqual({ page: 2, state: 'running' });
    expect(nextOcrJob(first.queue).job?.page).toBe(3);
    expect(nextOcrJob(finishOcrJob(first.queue, 2, true)).job?.page).toBe(3);
  });

  it('marks failures without rerunning them', () => {
    const queued = enqueueOcrPages([], [1]);
    const started = nextOcrJob(queued);
    expect(finishOcrJob(started.queue, 1, false)[0].state).toBe('failed');
    expect(nextOcrJob(finishOcrJob(started.queue, 1, false)).job).toBeNull();
  });
});

describe('per-page progress (feature 605)', () => {
  it('clamps the count and rounds the percent', () => {
    expect(ocrProgress(1, 4)).toMatchObject({ percent: 25, label: '1 of 4 pages' });
    expect(ocrProgress(9, 4).done).toBe(4);
    expect(ocrProgress(-1, 4).done).toBe(0);
    expect(ocrProgress(3, 0)).toMatchObject({ percent: 0, done: 0, total: 0 });
  });
});

describe('selected pages only (feature 606)', () => {
  it('keeps the intersection, sorted and unique', () => {
    expect(selectedOcrPages([1, 2, 3, 4], [4, 2, 2, 99])).toEqual([2, 4]);
    expect(selectedOcrPages([], [1])).toEqual([]);
  });
});

describe('copying recognised text (feature 628)', () => {
  const pages = [
    { page: 1, text: '  Hello world.  ' },
    { page: 2, text: '' },
    { page: 3, text: 'More text.' },
  ];

  it('joins non-empty pages with their page numbers', () => {
    expect(ocrClipboardText(pages)).toBe('Page 1\nHello world.\n\nPage 3\nMore text.');
  });

  it('can omit page numbers', () => {
    expect(ocrClipboardText(pages, false)).toBe('Hello world.\n\nMore text.');
  });
});

describe('OCR text layer toggle (feature 634)', () => {
  it('shows the layer only when enabled and text exists', () => {
    expect(ocrLayerVisible(true, true)).toBe(true);
    expect(ocrLayerVisible(true, false)).toBe(false);
    expect(ocrLayerVisible(false, true)).toBe(false);
  });
});

describe('search-index metadata (feature 646)', () => {
  it('records a well-formed page', () => {
    expect(ocrSearchMetadata(3, 'tesseract', 0.8, 100)).toEqual({
      page: 3,
      engineId: 'tesseract',
      confidence: 0.8,
      indexedAt: 100,
    });
  });

  it('refuses invalid pages, engines and confidences', () => {
    expect(ocrSearchMetadata(0, 'tesseract', 0.8, 1)).toBeNull();
    expect(ocrSearchMetadata(1, '', 0.8, 1)).toBeNull();
    expect(ocrSearchMetadata(1, 'tesseract', 2, 1)).toBeNull();
  });
});

describe('OCR-only collection filter (feature 647)', () => {
  it('keeps documents that carry recognised text', () => {
    expect(
      ocrOnlyFilter([
        { id: 'a', hasOcrText: true },
        { id: 'b', hasOcrText: false },
        { id: 'c', hasOcrText: true },
      ]),
    ).toEqual(['a', 'c']);
  });
});

describe('OCR error log (feature 650)', () => {
  const error: OcrError = { page: 1, engineId: 'tesseract', message: 'failed', at: 5 };

  it('appends and bounds the log', () => {
    let log: OcrError[] = [];
    for (let index = 0; index < OCR_ERROR_LIMIT + 4; index += 1) {
      log = appendOcrError(log, { ...error, at: index });
    }
    expect(log).toHaveLength(OCR_ERROR_LIMIT);
    expect(log[0].at).toBe(4);
  });
});

describe('OCR text statistics (feature 659)', () => {
  it('estimates confidence and counts low-confidence words', () => {
    const stats = ocrAccuracy([
      { text: 'good', confidence: 0.9 },
      { text: 'bad', confidence: 0.4 },
      { text: '', confidence: 0.1 },
    ]);
    expect(stats.wordCount).toBe(2);
    expect(stats.lowConfidenceWords).toBe(1);
    expect(stats.averageConfidence).toBeCloseTo(0.65, 5);
    expect(stats.estimateLabel).toContain('65%');
  });

  it('has no estimate without words', () => {
    expect(ocrAccuracy([]).estimateLabel).toContain('No words');
  });
});

describe('OCR plugin API (feature 660)', () => {
  const plugin = {
    id: 'my-ocr',
    name: 'My OCR',
    languages: ['en'],
    localOnly: true,
  };

  it('parses a plugin that declares what it can do', () => {
    expect(parseOcrPlugin(plugin)).toEqual(plugin);
    expect(parseOcrPlugin({ ...plugin, languages: [] })).toBeNull();
    expect(parseOcrPlugin({ ...plugin, id: '' })).toBeNull();
  });

  it('registers once and keeps the first declaration', () => {
    const list = registerOcrPlugin([], plugin);
    expect(registerOcrPlugin(list, { ...plugin, name: 'Other' })[0].name).toBe('My OCR');
    expect(registerOcrPlugin(list, { ...plugin, id: 'second' })).toHaveLength(2);
  });
});
