import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DictionaryCard } from '@/components/DictionaryCard';
import { useDictionary, useSavedWords } from '@/store/dictionary';
import { useKnownWords } from '@/store/knownWords';
import * as dictionaryApi from '@/lib/dictionaryApi';
import type { LookupResult, SavedWord } from '@/lib/dictionary';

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

function makeResult(overrides: Partial<LookupResult> = {}): LookupResult {
  return {
    query: 'present',
    lemma: 'present',
    definitions: [],
    suggestions: [],
    found: true,
    ...overrides,
  };
}

function savedWord(overrides: Partial<SavedWord> = {}): SavedWord {
  return {
    id: 'w1',
    headword: 'present',
    lemma: 'present',
    language: 'en',
    context: '',
    document_id: 'doc-1',
    page_number: 1,
    note: '',
    starred: false,
    created_at: '2026-01-01T00:00:00Z',
    last_reviewed_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useDictionary.setState({
    result: null,
    packs: [],
    history: [],
    favorites: new Set<string>(),
    isLoading: false,
    error: null,
  });
  useSavedWords.setState({ words: [], filter: 'all', isLoading: false, error: null });
  useKnownWords.setState({
    myWords: new Set<string>(),
    knownEnabled: true,
    rareEnabled: false,
    rareThresholdRank: 10_000,
    rareTable: null,
  });
});

describe('DictionaryCard', () => {
  it('renders a single entry with IPA, frequency and senses', () => {
    const result = makeResult({
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: 'prez-nt',
            phonetic: '',
            audio_key: 'audio-1',
            syllables: 2,
            stress_index: 1,
            frequency_rank: 500,
            homograph: 0,
          },
          senses: [
            {
              id: 's1',
              entry_id: 'e1',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: 'a birthday present',
              synonyms: 'gift\noffering',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: 'from Latin praesens',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result, isLoading: false, error: null });

    render(<DictionaryCard />);

    expect(screen.getByRole('heading', { name: 'present' })).toBeInTheDocument();
    expect(screen.getByText('/prez-nt/')).toBeInTheDocument();
    expect(screen.getByText('Common')).toBeInTheDocument();
    expect(screen.getByText('1.')).toBeInTheDocument();
    // The gloss renders as click-to-define words (feature 437).
    expect(screen.getByRole('button', { name: 'Look up a' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Look up gift' })).toBeInTheDocument();
    expect(screen.getByText(/Examples:/)).toBeInTheDocument();
    expect(screen.getByText('a birthday present')).toBeInTheDocument();
    expect(screen.getByText(/Synonyms:/)).toBeInTheDocument();
    expect(screen.getByText('gift, offering')).toBeInTheDocument();
    expect(screen.getByText('from Latin praesens')).toBeInTheDocument();
  });

  it('renders a homograph with two independent numbered runs', () => {
    const result = makeResult({
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [
            {
              id: 's1',
              entry_id: 'e1',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
            {
              id: 's2',
              entry_id: 'e1',
              sense_index: 2,
              pos: 'noun',
              gloss: 'the present time',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
        {
          entry: {
            id: 'e2',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'verb',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 1,
          },
          senses: [
            {
              id: 's3',
              entry_id: 'e2',
              sense_index: 1,
              pos: 'verb',
              gloss: 'to show',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result, isLoading: false, error: null });

    render(<DictionaryCard />);

    expect(screen.getByText('noun')).toBeInTheDocument();
    expect(screen.getByText('verb')).toBeInTheDocument();
    // noun run 1,2
    expect(screen.getByText('2.')).toBeInTheDocument();
    // verb run restarts at 1
    const ones = screen.getAllByText('1.');
    expect(ones.length).toBeGreaterThanOrEqual(2);
  });

  it('renders found:false with suggestions as lookup buttons', async () => {
    const result = makeResult({ found: false, suggestions: ['present', 'presence'] });
    useDictionary.setState({ result, isLoading: false, error: null });

    render(<DictionaryCard />);

    expect(screen.getByText(/No entry for/)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'present' });
    expect(btn).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(btn);
    expect(dictionaryApi.dictionaryLookup).toHaveBeenCalled();
  });

  it('renders found:false with no suggestions without suggestion buttons', () => {
    const result = makeResult({ found: false, suggestions: [] });
    useDictionary.setState({ result, isLoading: false, error: null });

    render(<DictionaryCard />);

    expect(screen.getByText(/No entry for/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /present/ })).toBeNull();
  });

  it('save button reflects saved state', () => {
    const result = makeResult({
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [
            {
              id: 's1',
              entry_id: 'e1',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result, isLoading: false, error: null });
    useSavedWords.setState({ words: [savedWord()], filter: 'all', isLoading: false, error: null });

    render(<DictionaryCard />);

    expect(screen.getByRole('button', { name: 'Saved' })).toBeDisabled();
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  it('frequency badge reads unknown differently from rare', () => {
    const unknownResult = makeResult({
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [
            {
              id: 's1',
              entry_id: 'e1',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result: unknownResult, isLoading: false, error: null });
    const { unmount } = render(<DictionaryCard />);
    expect(screen.getByText('No frequency data in this pack')).toBeInTheDocument();
    unmount();

    const rareResult = makeResult({
      definitions: [
        {
          entry: {
            id: 'e2',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 50000,
            homograph: 0,
          },
          senses: [
            {
              id: 's2',
              entry_id: 'e2',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result: rareResult, isLoading: false, error: null });
    render(<DictionaryCard />);
    expect(screen.getByText('Rare')).toBeInTheDocument();
  });

  it('pronunciation button is unavailable when audio_key is empty', () => {
    const result = makeResult({
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'present',
            lemma: 'present',
            pos: 'noun',
            ipa: '',
            phonetic: '',
            audio_key: '',
            syllables: 0,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [
            {
              id: 's1',
              entry_id: 'e1',
              sense_index: 1,
              pos: 'noun',
              gloss: 'a gift',
              examples: '',
              synonyms: '',
              antonyms: '',
              hypernyms: '',
              hyponyms: '',
              labels: '',
              etymology: '',
            },
          ],
        },
      ],
    });
    useDictionary.setState({ result, isLoading: false, error: null });
    render(<DictionaryCard />);
    const btn = screen.getByRole('button', { name: /voice pack/i });
    expect(btn).toBeDisabled();
  });

  it('shows loading and error states', () => {
    useDictionary.setState({ result: null, isLoading: true, error: null });
    const { unmount } = render(<DictionaryCard />);
    expect(screen.getByText(/Looking up/)).toBeInTheDocument();
    unmount();
    useDictionary.setState({ result: null, isLoading: false, error: 'boom' });
    render(<DictionaryCard />);
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
  });
});

function phoneticResult(ipa: string, phonetic = ''): LookupResult {
  return makeResult({
    found: true,
    definitions: [
      {
        entry: {
          id: 'e1',
          pack_id: 'p',
          headword: 'elephant',
          lemma: 'elephant',
          pos: 'noun',
          ipa,
          phonetic,
          audio_key: 'audio-1',
          syllables: 3,
          stress_index: 1,
          frequency_rank: 0,
          homograph: 0,
        },
        senses: [
          {
            id: 's1',
            entry_id: 'e1',
            sense_index: 1,
            pos: 'noun',
            gloss: 'a very large animal',
            examples: '',
            synonyms: '',
            antonyms: '',
            hypernyms: '',
            hyponyms: '',
            labels: '',
            etymology: '',
          },
        ],
      },
    ],
  });
}

describe('DictionaryCard pronunciation display (features 383-390)', () => {
  it('renders the phonetic respelling beside the IPA (feature 384)', () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt', 'EL-ə-fənt'),
      isLoading: false,
      error: null,
    });
    render(<DictionaryCard />);
    expect(screen.getByText('/ˈɛlɪfənt/')).toBeInTheDocument();
    expect(screen.getByText('EL-ə-fənt')).toBeInTheDocument();
  });

  it('renders syllable dots and the stressed syllable index (features 388, 389)', () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    render(<DictionaryCard />);
    expect(screen.getByText('ˈɛ·lɪ·fənt')).toBeInTheDocument();
    expect(screen.getByText(/stress 1 of 3/)).toBeInTheDocument();
  });

  it('says so when the pack ships no stress markers (feature 389)', () => {
    useDictionary.setState({
      result: phoneticResult('ɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    render(<DictionaryCard />);
    expect(screen.getByText(/no stress markers in this pack/)).toBeInTheDocument();
  });

  it('accent toggle swaps the displayed IPA (feature 386)', async () => {
    useDictionary.setState({
      result: phoneticResult('ˈlɒt'),
      isLoading: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<DictionaryCard />);
    expect(screen.getByText('/ˈlɒt/')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'US' }));
    expect(screen.getByText('/ˈlɑt/')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'GB' }));
    expect(screen.getByText('/ˈlɒt/')).toBeInTheDocument();
  });

  it('clicking the pack-audio button lands on the honest voice-pack note (feature 385)', async () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<DictionaryCard />);
    await user.click(screen.getByRole('button', { name: /pack audio/i }));
    expect(screen.getByRole('status')).toHaveTextContent(/voice pack/i);
  });
});

describe('DictionaryCard actions (features 437, 439, 435, 447)', () => {
  it('favorite star toggles and reflects state (feature 439)', async () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<DictionaryCard />);
    const star = screen.getByRole('button', { name: 'Add to favorites' });
    await user.click(star);
    expect(useDictionary.getState().favorites.has('elephant')).toBe(true);
    expect(screen.getByRole('button', { name: 'Remove from favorites' })).toBeInTheDocument();
  });

  it('known toggle marks the headword in the known-words store (feature 435)', async () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<DictionaryCard />);
    await user.click(screen.getByRole('button', { name: 'Mark as known word' }));
    expect(useKnownWords.getState().myWords.has('elephant')).toBe(true);
  });

  it('word family chips are rendered and clickable (feature 447)', () => {
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    render(<DictionaryCard />);
    expect(screen.getByText(/Word family:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'elephants' })).toBeInTheDocument();
  });

  it('clicking a word in the gloss looks it up (feature 437)', async () => {
    const lookup = vi.spyOn(useDictionary.getState(), 'lookup');
    useDictionary.setState({
      result: phoneticResult('ˈɛlɪfənt'),
      isLoading: false,
      error: null,
    });
    const user = userEvent.setup();
    render(<DictionaryCard />);
    await user.click(screen.getByRole('button', { name: 'Look up very' }));
    expect(lookup).toHaveBeenCalled();
    lookup.mockRestore();
  });

  it('renders pack synonyms as clickable thesaurus chips (feature 446)', () => {
    const result = phoneticResult('ˈɛlɪfənt');
    result.definitions[0].senses[0].synonyms = 'creature\npachyderm';
    useDictionary.setState({ result, isLoading: false, error: null });
    render(<DictionaryCard />);
    expect(screen.getByRole('button', { name: 'pachyderm' })).toBeInTheDocument();
  });

  it('shows a sounds-like row when distinct headwords share an IPA key (feature 390)', () => {
    const result = makeResult({
      found: true,
      definitions: [
        {
          entry: {
            id: 'e1',
            pack_id: 'p',
            headword: 'bare',
            lemma: 'bare',
            pos: 'adjective',
            ipa: 'bɛə',
            phonetic: '',
            audio_key: '',
            syllables: 1,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [],
        },
        {
          entry: {
            id: 'e2',
            pack_id: 'p',
            headword: 'bear',
            lemma: 'bear',
            pos: 'noun',
            ipa: 'ˈbɛə',
            phonetic: '',
            audio_key: '',
            syllables: 1,
            stress_index: 0,
            frequency_rank: 0,
            homograph: 0,
          },
          senses: [],
        },
      ],
    });
    useDictionary.setState({ result, isLoading: false, error: null });
    render(<DictionaryCard />);
    expect(screen.getByText(/Sounds like:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'bear' })).toBeInTheDocument();
  });
});
