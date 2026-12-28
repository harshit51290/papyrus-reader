import { Star, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useDictionary } from '@/store/dictionary';
import { useSavedWords } from '@/store/dictionary';
import { useKnownWords } from '@/store/knownWords';
import {
  accentIpa,
  hasStressMarkers,
  homophoneGroups,
  syllabify,
  syllableDots,
  stressIndex,
  type Accent,
} from '@/lib/pronunciation';
import { PACK_AUDIO_UNAVAILABLE_NOTE, pronunciationButtonLabel } from '@/lib/pronunciationPlayback';
import { isTauri } from '@/lib/tauriEnv';
import { speakNarrationWord } from '@/lib/narration';
import { synonymTerms } from '@/lib/thesaurus';
import { wordFamily } from '@/lib/wordFamily';
import { matchKey } from '@/lib/knownWords';
import { GlossLookup } from '@/components/GlossLookup';
import {
  frequencyBucket,
  parseRelationList,
  relationPreview,
  senseNumbers,
  type Definition,
  type FrequencyBucket,
  type LookupResult,
} from '@/lib/dictionary';

export interface DictionaryCardProps {
  result?: LookupResult | null;
  context?: string;
  documentId?: string;
  pageNumber?: number;
  onDismiss?: () => void;
  onSaved?: () => void;
}

const RELATION_LIMIT = 6;

function frequencyLabel(bucket: FrequencyBucket): string {
  if (bucket === 'unknown') return 'No frequency data in this pack';
  if (bucket === 'common') return 'Common';
  if (bucket === 'uncommon') return 'Uncommon';
  return 'Rare';
}

function isAlreadySaved(
  result: LookupResult,
  words: ReturnType<typeof useSavedWords.getState>['words'],
): boolean {
  const lemma = result.lemma;
  const query = result.query;
  for (const word of words) {
    if (word.lemma === lemma || word.headword === query) return true;
  }
  return false;
}

export function DictionaryCard({
  result: resultProp,
  context = '',
  documentId = '',
  pageNumber = 0,
  onDismiss,
}: DictionaryCardProps) {
  const storeResult = useDictionary((state) => state.result);
  const isLoading = useDictionary((state) => state.isLoading);
  const error = useDictionary((state) => state.error);
  const result = resultProp !== undefined ? resultProp : storeResult;

  const savedWords = useSavedWords((state) => state.words);
  const save = useSavedWords((state) => state.save);

  const handleSave = async () => {
    if (result === null || result.found === false) return;
    const firstEntry = result.definitions.length > 0 ? result.definitions[0].entry : null;
    const headword = firstEntry !== null ? firstEntry.headword : result.query;
    try {
      await save({
        headword,
        lemma: result.lemma,
        language: 'en',
        context,
        document_id: documentId,
        page_number: pageNumber,
      });
    } catch {
      // Swallow; the store already records the error.
    }
  };

  const saved = result !== null && result.found && isAlreadySaved(result, savedWords);

  const details = new Map<string, Definition['senses'][number]>();
  if (result !== null && result.found) {
    const counters = new Map<string, number>();
    for (const definition of result.definitions) {
      for (const sense of definition.senses) {
        const pos = sense.pos.trim() !== '' ? sense.pos.trim() : definition.entry.pos.trim();
        const index = (counters.get(pos) ?? 0) + 1;
        counters.set(pos, index);
        details.set(pos + '\u0000' + index, sense);
      }
    }
  }

  const groups = result !== null && result.found ? senseNumbers(result.definitions) : [];
  const firstEntry =
    result !== null && Array.isArray(result.definitions) && result.definitions.length > 0
      ? result.definitions[0].entry
      : null;
  const frequencyRank = firstEntry !== null ? firstEntry.frequency_rank : 0;
  const bucket = frequencyBucket(frequencyRank);
  const audioKey = firstEntry !== null ? firstEntry.audio_key : '';
  const ipa = firstEntry !== null ? firstEntry.ipa : '';
  const phonetic = firstEntry !== null ? firstEntry.phonetic : '';
  const headword =
    firstEntry !== null ? firstEntry.headword : result !== null ? (result.query ?? '') : '';

  // Features 386-389: accent display, syllable dots, stress markers - all
  // derived from the pack's own IPA, never invented.
  const [accent, setAccent] = useState<Accent>('en-gb');
  const [pronunciationNote, setPronunciationNote] = useState<string | null>(null);
  useEffect(() => {
    // A new lookup resets the playback note; stale notes mislead.
    setPronunciationNote(null);
  }, [result]);
  const displayIpa = accentIpa(ipa, accent);
  const syllableCount = ipa !== '' ? syllabify(displayIpa).length : 0;
  const stressedSyllable = ipa !== '' ? stressIndex(displayIpa) : 0;
  const words = useKnownWords((state) => state.myWords);
  const toggleMyWord = useKnownWords((state) => state.toggleMyWord);
  const knownWord = headword !== '' && words.has(matchKey(headword));
  // Subscribing to the favorites Set itself (not the isFavorite function,
  // whose reference never changes) is what re-renders the star on toggle.
  const favorites = useDictionary((state) => state.favorites);
  const toggleFavorite = useDictionary((state) => state.toggleFavorite);
  const favorite = headword !== '' && favorites.has(headword.trim().toLowerCase());
  const homophoneHeadwords =
    result !== null && result.found
      ? homophoneGroups(result.definitions).flatMap((group) => {
          const distinct = [...new Set(group.definitions.map((d) => d.entry.headword))];
          return distinct.length > 1 ? distinct.filter((h) => h !== headword) : [];
        })
      : [];
  const thesaurusTerms =
    result !== null && result.found ? synonymTerms(result.definitions, result.query) : [];
  const familyTerms = headword !== '' ? wordFamily(headword) : [];

  return (
    <section aria-label="Definition" className="space-y-3">
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-medium text-foreground">
            {headword !== '' ? headword : result !== null ? result.query : '—'}
          </h3>
          {ipa !== '' && (
            <p className="text-xs text-muted-foreground">
              <span>/{displayIpa}/</span>
              {phonetic !== '' && (
                <span className="ml-2 italic" title="Respelling (feature 384)">
                  {phonetic}
                </span>
              )}
            </p>
          )}
          {ipa !== '' && (
            // Features 388-389: syllable dots and stress position, read out of
            // the pack's own IPA. A pack with no stress markers says so.
            <p className="text-[11px] leading-tight text-muted-foreground">
              <span title="Syllables (feature 388)">{syllableDots(displayIpa)}</span>
              {hasStressMarkers(displayIpa) ? (
                <span className="ml-2" title="Primary stress (feature 389)">
                  stress {stressedSyllable} of {syllableCount}
                </span>
              ) : (
                <span className="ml-2">no stress markers in this pack</span>
              )}
            </p>
          )}
          {ipa !== '' && (
            // Feature 386: accent toggle. The pack ships one IPA; this renders
            // a documented vowel-contrast heuristic, never a second recording.
            <div
              role="group"
              aria-label="IPA accent"
              className="mt-1 inline-flex overflow-hidden rounded border border-border text-[10px]"
              title="Accent rendering is a heuristic - the pack ships one IPA reading."
            >
              {(['en-gb', 'en-us'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={accent === option}
                  onClick={() => setAccent(option)}
                  className={
                    accent === option
                      ? 'bg-accent px-1.5 py-0.5 text-accent-foreground'
                      : 'px-1.5 py-0.5 text-muted-foreground hover:bg-muted'
                  }
                >
                  {option === 'en-gb' ? 'GB' : 'US'}
                </button>
              ))}
            </div>
          )}
          {result !== null && result.found && (
            <span
              className="mt-1 ml-2 inline-block rounded bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground"
              title={
                bucket === 'unknown'
                  ? 'This pack carries no frequency data for this entry.'
                  : undefined
              }
            >
              {frequencyLabel(bucket)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={audioKey === '' && !(isTauri() && headword !== '')}
            aria-label={
              isTauri() && headword !== ''
                ? `Pronounce ${headword} (${accent === 'en-gb' ? 'UK' : 'US'})`
                : pronunciationButtonLabel(audioKey)
            }
            title={
              isTauri() && headword !== ''
                ? `Pronounce ${headword} using local TTS (${accent === 'en-gb' ? 'UK' : 'US'})`
                : pronunciationButtonLabel(audioKey)
            }
            onClick={() => {
              if (isTauri() && headword !== '') {
                const voice = accent === 'en-gb' ? 'bf_isabella' : 'af_heart';
                void speakNarrationWord(headword, voice).catch((err: unknown) => {
                  setPronunciationNote(
                    err instanceof Error ? err.message : PACK_AUDIO_UNAVAILABLE_NOTE,
                  );
                });
                return;
              }
              setPronunciationNote(PACK_AUDIO_UNAVAILABLE_NOTE);
            }}
            className="rounded-md border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            {audioKey === '' && !(isTauri() && headword !== '') ? (
              <VolumeX className="h-4 w-4" aria-hidden />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden />
            )}
          </button>
          <button
            type="button"
            onClick={() => headword !== '' && toggleFavorite(headword)}
            aria-pressed={favorite}
            aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
            title={
              favorite ? 'Remove from favorites (feature 439)' : 'Add to favorites (feature 439)'
            }
            className="rounded-md border border-border p-1 text-muted-foreground hover:text-foreground"
          >
            <Star className="h-4 w-4" aria-hidden fill={favorite ? 'currentColor' : 'none'} />
          </button>
          {onDismiss !== undefined && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Clear lookup"
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <span aria-hidden>x</span>
            </button>
          )}
        </div>
      </header>

      {pronunciationNote !== null && (
        <p role="status" className="text-xs text-muted-foreground">
          {pronunciationNote}
        </p>
      )}

      {homophoneHeadwords.length > 0 && (
        // Feature 390: entries in THIS lookup that share an IPA token.
        // A cross-dictionary homophone index does not exist in the IPC
        // surface, so this row never claims more than the current result.
        <p className="text-[11px] text-muted-foreground">
          Sounds like:{' '}
          {homophoneHeadwords.map((word) => (
            <button
              key={word}
              type="button"
              onClick={() => void useDictionary.getState().lookup(word)}
              className="mr-1.5 rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-muted"
            >
              {word}
            </button>
          ))}
        </p>
      )}

      {isLoading && <p className="text-xs text-muted-foreground">Looking up...</p>}

      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {result !== null && result.found === false && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            No entry for "{result.query}" in this pack.
          </p>
          {result.suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <span className="text-xs text-muted-foreground">Did you mean:</span>
              {result.suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void useDictionary.getState().lookup(suggestion)}
                  className="rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-muted"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {result !== null && result.found && groups.length === 0 && (
        <p className="text-xs text-muted-foreground">This entry has no senses.</p>
      )}

      {result !== null && result.found && groups.length > 0 && (
        <div className="space-y-3">
          {groups.map((group) => (
            <div key={group.pos}>
              <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {group.pos !== '' ? group.pos : 'Sense'}
              </h4>
              <ol className="mt-1 space-y-2">
                {group.senses.map((sense) => {
                  const full = details.get(group.pos + '\u0000' + sense.index);
                  const examples = full !== undefined ? parseRelationList(full.examples) : [];
                  const synonyms = full !== undefined ? parseRelationList(full.synonyms) : [];
                  const examplePreview = relationPreview(examples, RELATION_LIMIT);
                  const synonymPreview = relationPreview(synonyms, RELATION_LIMIT);
                  const etymology = full !== undefined ? full.etymology : '';
                  return (
                    <li key={group.pos + '-' + sense.index} className="text-sm">
                      <p>
                        <span className="mr-1.5 font-medium text-muted-foreground">
                          {sense.index}.
                        </span>
                        <span className="text-foreground">
                          {/* Feature 437: clicking a defined word looks it up. */}
                          <GlossLookup
                            text={sense.gloss}
                            onTerm={(term) => void useDictionary.getState().lookup(term)}
                          />
                        </span>
                      </p>
                      {examplePreview.shown.length > 0 && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          <span className="font-medium">Examples: </span>
                          {examplePreview.shown.join('; ')}
                          {examplePreview.hiddenCount > 0 && (
                            <span> (+{examplePreview.hiddenCount} more)</span>
                          )}
                        </p>
                      )}
                      {synonymPreview.shown.length > 0 && (
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          <span className="font-medium">Synonyms: </span>
                          {synonymPreview.shown.join(', ')}
                          {synonymPreview.hiddenCount > 0 && (
                            <span> (+{synonymPreview.hiddenCount} more)</span>
                          )}
                        </p>
                      )}
                      {etymology !== '' && (
                        <p className="mt-0.5 text-xs italic text-muted-foreground">{etymology}</p>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      )}

      {result !== null && result.found && (
        <div className="space-y-1.5">
          {thesaurusTerms.length > 0 && (
            // Feature 446: the pack's own synonym column, one level deep.
            <p className="text-[11px] text-muted-foreground">
              <span className="font-medium">Synonyms (pack): </span>
              {thesaurusTerms.slice(0, 12).map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => void useDictionary.getState().lookup(term)}
                  className="mb-0.5 mr-1.5 rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-muted"
                >
                  {term}
                </button>
              ))}
            </p>
          )}
          {familyTerms.length > 1 && (
            // Feature 447: regular inflections of the root, not a lexicon.
            <p className="text-[11px] text-muted-foreground">
              <span className="font-medium" title="Regular inflections of the word root">
                Word family:
              </span>{' '}
              {familyTerms.slice(0, 8).map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => void useDictionary.getState().lookup(term)}
                  className="mb-0.5 mr-1.5 rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-muted"
                >
                  {term}
                </button>
              ))}
            </p>
          )}
        </div>
      )}

      {result !== null && result.found && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saved}
            aria-pressed={saved}
            className={[
              'rounded-md border px-3 py-1 text-xs',
              saved
                ? 'border-border bg-muted text-muted-foreground'
                : 'border-accent bg-accent text-accent-foreground',
            ].join(' ')}
          >
            {saved ? 'Saved' : 'Save word'}
          </button>
          {headword !== '' && (
            // Feature 435: mark the headword as one the reader knows; running
            // text dims it. In-memory by design - see the store.
            <button
              type="button"
              onClick={() => toggleMyWord(headword)}
              aria-pressed={knownWord}
              aria-label={knownWord ? 'Unmark as known word' : 'Mark as known word'}
              title={
                knownWord ? 'Unmark as known word' : 'Mark as known word (dims it in the reader)'
              }
              className={[
                'rounded-md border px-3 py-1 text-xs',
                knownWord
                  ? 'border-border bg-muted text-muted-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
              ].join(' ')}
            >
              {knownWord ? 'Known ✓' : 'Known?'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
