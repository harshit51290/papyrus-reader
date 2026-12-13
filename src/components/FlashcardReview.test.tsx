import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FlashcardReview } from '@/components/FlashcardReview';
import { useStudy } from '@/store/dictionary';
import * as dictionaryApi from '@/lib/dictionaryApi';
import type { Card } from '@/lib/dictionary';

vi.mock('@/lib/dictionaryApi', () => ({
  dictionaryLookup: vi.fn(async () => ({})),
  dictionaryListPacks: vi.fn(async () => []),
  dictionaryListHistory: vi.fn(async () => []),
  dictionaryRecordLookup: vi.fn(async () => {}),
  dictionaryListDecks: vi.fn(async () => []),
  dictionaryDueCards: vi.fn(async () => []),
  dictionaryDeckStats: vi.fn(async () => null),
  dictionaryReviewCard: vi.fn(),
  dictionaryExportAnki: vi.fn(async () => ''),
  dictionaryImportAnki: vi.fn(async () => 0),
  dictionaryCreateDeck: vi.fn(),
  dictionaryDeleteDeck: vi.fn(async () => {}),
  dictionaryCreateCard: vi.fn(),
  dictionaryMakeCardFromWord: vi.fn(),
  dictionaryListSavedWords: vi.fn(async () => []),
  dictionarySaveWord: vi.fn(),
  dictionaryDeleteSavedWord: vi.fn(async () => {}),
  dictionarySetSavedWordStarred: vi.fn(),
  dictionarySetSavedWordNote: vi.fn(),
  dictionarySetCardSuspended: vi.fn(),
}));

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    deck_id: 'deck-1',
    saved_word_id: 'word-1',
    front: 'present',
    back: 'a gift',
    kind: 'basic',
    audio_key: '',
    image_ref: '',
    tags: '',
    ease: 2.5,
    interval_days: 0,
    repetitions: 0,
    lapses: 0,
    due_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    suspended: false,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function stats(dueNow: number) {
  return {
    deck_id: 'deck-1',
    total: 2,
    due_now: dueNow,
    new_cards: 1,
    learning: 1,
    mature: 0,
    suspended: 0,
    seen: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useStudy.setState({
    decks: [],
    activeDeckId: 'deck-1',
    dueCards: [card()],
    stats: stats(1),
    reviewSession: card(),
    isLoading: false,
    error: null,
  });
});

describe('FlashcardReview', () => {
  it('shows front then back for a basic card', async () => {
    render(<FlashcardReview />);
    expect(screen.getByText('present')).toBeInTheDocument();
    expect(screen.queryByText('a gift')).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show answer' }));
    expect(screen.getByText('a gift')).toBeInTheDocument();
  });

  it('renders cloze blanks from renderCloze', () => {
    useStudy.setState({
      decks: [],
      activeDeckId: 'deck-1',
      dueCards: [card({ kind: 'cloze', front: 'The {{c1::cat}} sat.' })],
      stats: stats(1),
      reviewSession: card({ kind: 'cloze', front: 'The {{c1::cat}} sat.' }),
      isLoading: false,
      error: null,
    });
    render(<FlashcardReview />);
    expect(screen.getByLabelText('Blank 1')).toBeInTheDocument();
    expect(screen.getByText(/The/)).toBeInTheDocument();
  });

  it('grade button calls gradeCard with the promised grade', async () => {
    vi.mocked(dictionaryApi.dictionaryReviewCard).mockResolvedValue(card({ repetitions: 1 }));
    vi.mocked(dictionaryApi.dictionaryDueCards).mockResolvedValue([]);
    vi.mocked(dictionaryApi.dictionaryDeckStats).mockResolvedValue(stats(0));
    render(<FlashcardReview />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show answer' }));
    await user.click(screen.getByRole('button', { name: 'Good' }));
    expect(dictionaryApi.dictionaryReviewCard).toHaveBeenCalledWith({ params: { card_id: 'card-1', grade: 4 } });
  });

  it('finished state when queue empties', () => {
    useStudy.setState({
      decks: [],
      activeDeckId: 'deck-1',
      dueCards: [],
      stats: stats(0),
      reviewSession: null,
      isLoading: false,
      error: null,
    });
    render(<FlashcardReview />);
    expect(screen.getByText('Session complete')).toBeInTheDocument();
  });

  it('grader is keyboard reachable', async () => {
    render(<FlashcardReview />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Show answer' }));
    const btn = screen.getByRole('button', { name: 'Again' });
    btn.focus();
    expect(document.activeElement).toBe(btn);
  });
});