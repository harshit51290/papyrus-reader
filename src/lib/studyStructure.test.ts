/**
 * Tests for deterministic study structure (features 679, 680, 692, 698, 699,
 * 703, 796 and 819).
 *
 * These functions arrange material the reader already supplied. The tests
 * therefore check the refusals as well as the happy paths: an empty chat must
 * not export a header that implies a conversation, a duplicate highlight must
 * not become two cards, and a concept seen in one document must not be
 * presented as a cross-document link.
 */

import { describe, expect, it } from 'vitest';
import {
  appendTurn,
  audioNoteSpeedLabel,
  AUDIO_NOTE_SPEEDS,
  CHAT_HISTORY_LIMIT,
  chatToMarkdown,
  clampAudioNoteSpeed,
  conceptLinks,
  flashcardsFromHighlights,
  historyForDocument,
  mergeGroupHighlights,
  outlineFromHeadings,
  quizReviewLabel,
  scoreQuiz,
  type ChatHistory,
} from '@/lib/studyStructure';

const history = (documentId: string): ChatHistory => ({ documentId, turns: [] });

describe('per-document chat history (feature 679)', () => {
  it('appends turns in order and ignores empty ones', () => {
    const first = appendTurn(history('doc-1'), { role: 'user', text: 'Hi', at: 1 });
    const second = appendTurn(first, { role: 'assistant', text: 'Hello', at: 2 });
    expect(appendTurn(second, { role: 'user', text: '  ', at: 3 }).turns).toHaveLength(2);
    expect(second.turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
  });

  it('bounds the history', () => {
    let chat = history('doc-1');
    for (let index = 0; index < CHAT_HISTORY_LIMIT + 5; index += 1) {
      chat = appendTurn(chat, { role: 'user', text: `Question ${index}`, at: index });
    }
    expect(chat.turns).toHaveLength(CHAT_HISTORY_LIMIT);
    expect(chat.turns[0].text).toBe('Question 5');
  });

  it('keeps documents separate', () => {
    const chat = appendTurn(history('doc-1'), { role: 'user', text: 'A', at: 1 });
    expect(appendTurn(chat, { role: 'user', text: 'B', at: 2 }).documentId).toBe('doc-1');
    expect(historyForDocument([chat], 'doc-2')).toEqual(history('doc-2'));
    expect(historyForDocument([chat], 'doc-1')).toBe(chat);
  });
});

describe('chat export (feature 680)', () => {
  it('renders each turn under its speaker', () => {
    const chat = appendTurn(
      appendTurn(history('doc-1'), { role: 'user', text: '  What is this?  ', at: 1 }),
      { role: 'assistant', text: 'A diagram.', at: 2 },
    );
    expect(chatToMarkdown(chat)).toBe(
      '# Chat — doc-1\n\n**You:**\nWhat is this?\n\n**Assistant:**\nA diagram.\n',
    );
  });

  it('does not invent a conversation', () => {
    expect(chatToMarkdown(history('doc-1'))).toBe('# Chat — doc-1\n');
  });
});

describe('quiz scoring (feature 692)', () => {
  it('scores and passes at the threshold', () => {
    expect(
      scoreQuiz([
        { questionId: 'a', correct: true },
        { questionId: 'b', correct: true },
        { questionId: 'c', correct: false },
      ]),
    ).toEqual({ correct: 2, total: 3, percent: 67 });
    expect(quizReviewLabel({ correct: 7, total: 10, percent: 70 })).toContain('Passed');
    expect(quizReviewLabel({ correct: 6, total: 10, percent: 60 })).toContain('review');
  });

  it('has an honest empty state', () => {
    expect(scoreQuiz([])).toEqual({ correct: 0, total: 0, percent: 0 });
    expect(quizReviewLabel(scoreQuiz([]))).toContain('No questions');
  });
});

describe('outline from real headings (feature 698)', () => {
  it('nests by heading level and keeps the page', () => {
    expect(
      outlineFromHeadings([
        { level: 1, text: 'Part I', page: 1 },
        { level: 2, text: 'Chapter 1', page: 3 },
        { level: 3, text: 'Intro', page: 3 },
      ]),
    ).toBe('- Part I (p1)\n  - Chapter 1 (p3)\n    - Intro (p3)');
  });

  it('drops blank headings and clamps depth', () => {
    expect(
      outlineFromHeadings([
        { level: 12, text: 'Deep', page: 0 },
        { level: 1, text: ' ', page: 1 },
      ]),
    ).toBe('          - Deep (p1)');
  });
});

describe('flashcards from highlights (feature 699)', () => {
  it('uses the note as the prompt and the passage as the answer', () => {
    expect(
      flashcardsFromHighlights([
        { passage: '  Mitosis has four phases. ', note: '  Phases? ', page: 4 },
      ]),
    ).toEqual([{ front: 'Phases?', back: 'Mitosis has four phases.', page: 4 }]);
  });

  it('falls back to a page prompt when there is no note', () => {
    expect(flashcardsFromHighlights([{ passage: 'A fact.', page: 9 }])[0].front).toBe(
      'What does page 9 say?',
    );
  });

  it('deduplicates a passage regardless of whitespace or case', () => {
    expect(
      flashcardsFromHighlights([
        { passage: 'Same words here', page: 1 },
        { passage: '  same   words here ', page: 2 },
      ]),
    ).toHaveLength(1);
  });

  it('drops empty passages', () => {
    expect(flashcardsFromHighlights([{ passage: '   ', page: 1 }])).toEqual([]);
  });
});

describe('cross-document concept links (feature 703)', () => {
  it('links a concept across documents with its first page in each', () => {
    expect(
      conceptLinks([
        { documentId: 'a', concept: 'entropy', page: 7 },
        { documentId: 'a', concept: 'entropy', page: 3 },
        { documentId: 'b', concept: 'entropy', page: 12 },
      ]),
    ).toEqual([{ concept: 'entropy', documents: ['a', 'b'], pages: [3, 12] }]);
  });

  it('does not link a concept seen in only one document', () => {
    expect(conceptLinks([{ documentId: 'a', concept: 'entropy', page: 1 }])).toEqual([]);
    expect(conceptLinks([{ documentId: 'a', concept: '   ', page: 1 }])).toEqual([]);
  });
});

describe('reading-group highlight merge (feature 796)', () => {
  it('unions readers who marked the same passage', () => {
    expect(
      mergeGroupHighlights([
        { reader: 'Bo', passage: 'A shared line' },
        { reader: 'Ada', passage: '  A   shared line ' },
        { reader: 'Bo', passage: 'Another line' },
      ]),
    ).toEqual([
      { passage: 'A shared line', readers: ['Ada', 'Bo'] },
      { passage: 'Another line', readers: ['Bo'] },
    ]);
  });

  it('drops empty rows', () => {
    expect(
      mergeGroupHighlights([
        { reader: '', passage: 'A' },
        { reader: 'Bo', passage: ' ' },
      ]),
    ).toEqual([]);
  });
});

describe('audio note speed (feature 819)', () => {
  it('offers the standard steps', () => {
    expect(AUDIO_NOTE_SPEEDS).toEqual([0.75, 1, 1.25, 1.5, 2]);
    expect(clampAudioNoteSpeed(1.3)).toBe(1.25);
    expect(clampAudioNoteSpeed(99)).toBe(2);
  });

  it('falls back on corrupt values', () => {
    expect(clampAudioNoteSpeed(Number.NaN)).toBe(1);
    expect(audioNoteSpeedLabel(1.5)).toBe('1.5x');
  });
});
