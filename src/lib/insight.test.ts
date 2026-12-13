import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  cefrLabel,
  confidenceLabel,
  formatReadingTime,
  formatTag,
  glossaryMarkdown,
  insightValue,
  isCefrBand,
  isSummaryLength,
  pageLabel,
  quizToMarkdown,
  readingLevelBand,
  readingLevelLabel,
  summaryLengthLabel,
  uniqueTags,
} from '@/lib/insight';
import type { GlossaryEntry, QuizQuestion } from '@/lib/insight';
import { insightKeyTerms, insightQuiz, insightSummarize } from '@/lib/insightApi';

// The IPC layer is mocked; everything else runs for real.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('summaryLengthLabel', () => {
  it('names each of the three lengths', () => {
    expect(summaryLengthLabel('brief')).toBe('Brief');
    expect(summaryLengthLabel('detailed')).toBe('Detailed');
    expect(summaryLengthLabel('outline')).toBe('Outline');
  });
});

describe('isSummaryLength', () => {
  it('accepts the three lengths and refuses anything else', () => {
    expect(isSummaryLength('brief')).toBe(true);
    expect(isSummaryLength('detailed')).toBe(true);
    expect(isSummaryLength('outline')).toBe(true);
    expect(isSummaryLength('gigantic')).toBe(false);
    expect(isSummaryLength(3)).toBe(false);
    expect(isSummaryLength(null)).toBe(false);
  });
});

describe('readingLevelBand', () => {
  // The thresholds are named in the module: easy at or below grade 8,
  // moderate at or below 12, difficult at or below 16.
  it('bands a grade at the thresholds', () => {
    expect(readingLevelBand(8)).toBe('easy');
    expect(readingLevelBand(8.1)).toBe('moderate');
    expect(readingLevelBand(12)).toBe('moderate');
    expect(readingLevelBand(12.1)).toBe('difficult');
    expect(readingLevelBand(16)).toBe('difficult');
    expect(readingLevelBand(16.1)).toBe('very difficult');
  });

  it('treats a negative grade as easy rather than as an error', () => {
    // The Flesch-Kincaid formula reports a negative grade for text simpler
    // than grade one, and that is a real answer.
    expect(readingLevelBand(-4)).toBe('easy');
  });
});

describe('readingLevelLabel', () => {
  it('says what the number is a number of', () => {
    expect(readingLevelLabel(11.4)).toBe('Grade 11.4 (US school year)');
  });
});

describe('cefrLabel', () => {
  it('names the band and what it means', () => {
    expect(cefrLabel('b2')).toBe('B2 (upper intermediate)');
    expect(cefrLabel('a1')).toBe('A1 (beginner)');
  });
});

describe('isCefrBand', () => {
  it('accepts the six bands and refuses anything else', () => {
    expect(isCefrBand('a1')).toBe(true);
    expect(isCefrBand('c2')).toBe(true);
    expect(isCefrBand('c3')).toBe(false);
    expect(isCefrBand('B2')).toBe(false);
  });
});

describe('confidenceLabel', () => {
  it('reports a percentage the reader can judge a proposal by', () => {
    expect(confidenceLabel(0.85)).toBe('85% confidence');
    expect(confidenceLabel(0)).toBe('0% confidence');
  });
});

describe('pageLabel', () => {
  it('says what the number is', () => {
    expect(pageLabel(12)).toBe('p. 12');
    expect(pageLabel(0)).toBe('unknown page');
  });
});

describe('formatReadingTime', () => {
  it('says "about", because an estimate that reads as a promise is a lie', () => {
    expect(formatReadingTime(12)).toBe('about 12 min');
    expect(formatReadingTime(12.4)).toBe('about 12 min');
    expect(formatReadingTime(60)).toBe('about 1 h');
    expect(formatReadingTime(90)).toBe('about 1 h 30 min');
    expect(formatReadingTime(0)).toBe('about 0 min');
  });
});

describe('insightValue', () => {
  it('separates "nothing found" from "nothing to analyse"', () => {
    expect(insightValue({ status: 'analysed', value: [1, 2] })).toEqual([1, 2]);
    expect(insightValue({ status: 'no_text' })).toBeNull();
  });
});

describe('glossaryMarkdown', () => {
  const entries: GlossaryEntry[] = [
    {
      term: 'entropy',
      definition: 'Entropy measures disorder in a closed system.',
      page_number: 3,
    },
  ];

  it('writes the term, its definition and where it was found', () => {
    const markdown = glossaryMarkdown(entries);
    expect(markdown).toContain('# Glossary');
    expect(markdown).toContain('**entropy**');
    expect(markdown).toContain('Entropy measures disorder in a closed system.');
    expect(markdown).toContain('p. 3');
  });

  it('says so when there are no terms', () => {
    expect(glossaryMarkdown([])).toContain('No terms found');
  });
});

describe('quizToMarkdown', () => {
  const questions: QuizQuestion[] = [
    {
      stem: 'Entropy measures ____ in a closed system.',
      answer: 'disorder',
      distractors: ['energy', 'entropy'],
      options: ['disorder', 'energy', 'entropy'],
      page_number: 4,
    },
  ];

  it('prints the stems, the options and an answer key', () => {
    const markdown = quizToMarkdown(questions);
    expect(markdown).toContain('# Quiz');
    expect(markdown).toContain('Entropy measures ____ in a closed system.');
    expect(markdown).toContain('A. disorder');
    expect(markdown).toContain('## Answer key');
    expect(markdown).toContain('disorder (p. 4)');
  });

  it('says so when there are no questions', () => {
    expect(quizToMarkdown([])).toContain('No questions generated');
  });
});

describe('formatTag', () => {
  it('joins the tags with commas, deduplicated and sorted', () => {
    expect(formatTag(['beta', 'Alpha', 'alpha'])).toBe('Alpha, beta');
  });

  it('drops blank tags', () => {
    expect(formatTag(['  ', 'one', ''])).toBe('one');
  });

  it('is empty for no tags', () => {
    expect(formatTag([])).toBe('');
  });
});

describe('uniqueTags', () => {
  it('removes a repeated tag whatever its case, keeping the first spelling', () => {
    expect(uniqueTags(['Entropy', 'entropy', 'thermodynamics'])).toEqual([
      'Entropy',
      'thermodynamics',
    ]);
  });

  it('drops blank tags', () => {
    expect(uniqueTags(['  ', 'one'])).toEqual(['one']);
  });
});

// ── The IPC boundary ───────────────────────────────────────────────────

/**
 * Pretends the Tauri bridge is present, so the real command path runs.
 *
 * `Object.defineProperty` rather than a cast: the bridge is an `unknown`
 * thing on `window` until something says otherwise.
 */
function withTauriBridge(): void {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
});

describe('insightApi', () => {
  it('reports no text in the browser rather than inventing a summary', async () => {
    // jsdom has no Tauri bridge, so this is the browser-preview path.
    const summary = await insightSummarize({ documentId: 'doc-1', length: 'detailed' });

    expect(summary).toEqual({ status: 'no_text' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('parses a summary the core sent', async () => {
    withTauriBridge();
    vi.mocked(invoke).mockResolvedValue({
      status: 'analysed',
      value: [{ page_number: 3, text: 'Entropy measures disorder.', score: 1.5 }],
    });

    const summary = await insightSummarize({ documentId: 'doc-1', length: 'detailed' });

    expect(summary).toEqual({
      status: 'analysed',
      value: [{ page_number: 3, text: 'Entropy measures disorder.', score: 1.5 }],
    });
  });

  it('refuses a payload whose shape is wrong', async () => {
    withTauriBridge();
    vi.mocked(invoke).mockResolvedValue({
      status: 'analysed',
      value: [{ page_number: 'three', text: 'Entropy measures disorder.', score: 1.5 }],
    });

    await expect(insightSummarize({ documentId: 'doc-1', length: 'detailed' })).rejects.toThrow(
      /page_number/,
    );
  });

  it('refuses a quiz question that offers its own answer as a distractor', async () => {
    withTauriBridge();
    vi.mocked(invoke).mockResolvedValue({
      status: 'analysed',
      value: [
        {
          stem: 'Entropy measures ____ in a closed system.',
          answer: 'disorder',
          distractors: ['disorder', 'energy'],
          options: ['disorder', 'energy'],
          page_number: 4,
        },
      ],
    });

    await expect(insightQuiz({ documentId: 'doc-1', count: 1 })).rejects.toThrow(/distractors/);
  });

  it('reads the key terms the core sent', async () => {
    withTauriBridge();
    vi.mocked(invoke).mockResolvedValue({
      status: 'analysed',
      value: [{ term: 'entropy', score: 2.2, pages: [1, 4] }],
    });

    const terms = await insightKeyTerms({ documentId: 'doc-1', limit: 5 });

    expect(terms).toEqual({
      status: 'analysed',
      value: [{ term: 'entropy', score: 2.2, pages: [1, 4] }],
    });
  });
});
