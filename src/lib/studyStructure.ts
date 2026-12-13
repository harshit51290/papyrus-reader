/**
 * Study structure that is deterministic, so it does not need a language
 * model: per-document chat history and its export, quiz scoring, an outline
 * built from real headings, flashcards from highlights, cross-document
 * concept links, group highlight merging and audio-note speed (features 679,
 * 680, 692, 698, 699, 703, 796 and 819).
 *
 * "Generation" here means arranging material the reader already has. Nothing
 * in this file invents a question, a summary or a concept — the blueprint
 * features that ask a model to write are still blocked in
 * `OPEN-DECISIONS.md`.
 */

// ---- 679. Chat history per document ---------------------------------------

/** One turn in a document's conversation. */
export interface ChatTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly at: number;
}

/** All turns for one document. */
export interface ChatHistory {
  readonly documentId: string;
  readonly turns: readonly ChatTurn[];
}

/** Bound the history so a long study session cannot grow it without limit. */
export const CHAT_HISTORY_LIMIT = 200;

/** Append a turn, keeping only the newest history. */
export function appendTurn(history: ChatHistory, turn: ChatTurn): ChatHistory {
  if (turn.text.trim() === '') return history;
  return {
    documentId: history.documentId,
    turns: [...history.turns, turn].slice(-CHAT_HISTORY_LIMIT),
  };
}

/** The history for a document, or an empty one before the first question. */
export function historyForDocument(
  histories: readonly ChatHistory[],
  documentId: string,
): ChatHistory {
  return (
    histories.find((history) => history.documentId === documentId) ?? { documentId, turns: [] }
  );
}

// ---- 680. Chat export ------------------------------------------------------

/** The whole conversation as Markdown, with the document named at the top. */
export function chatToMarkdown(history: ChatHistory): string {
  const lines = [`# Chat — ${history.documentId}`, ''];
  for (const turn of history.turns) {
    lines.push(turn.role === 'user' ? '**You:**' : '**Assistant:**', turn.text.trim(), '');
  }
  return lines.join('\n').trimEnd() + '\n';
}

// ---- 692. Quiz scoring and review -----------------------------------------

/** One answered question. */
export interface QuizAnswer {
  readonly questionId: string;
  readonly correct: boolean;
}

/** Score summary the review screen needs, with no rounding surprises. */
export interface QuizScore {
  readonly correct: number;
  readonly total: number;
  readonly percent: number;
}

export const QUIZ_PASS_PERCENT = 70;

export function scoreQuiz(answers: readonly QuizAnswer[]): QuizScore {
  const correct = answers.filter((answer) => answer.correct).length;
  const total = answers.length;
  return { correct, total, percent: total === 0 ? 0 : Math.round((correct / total) * 100) };
}

export function quizReviewLabel(score: QuizScore): string {
  if (score.total === 0) return 'No questions answered';
  const verdict = score.percent >= QUIZ_PASS_PERCENT ? 'Passed' : 'Needs review';
  return `${verdict}: ${score.correct} of ${score.total}`;
}

// ---- 698. Outline from real headings --------------------------------------

/** A heading the document actually contains, never one invented by a model. */
export interface HeadingLine {
  readonly level: number;
  readonly text: string;
  readonly page: number;
}

/** Indented Markdown outline; headings below level six cannot be nested. */
export function outlineFromHeadings(headings: readonly HeadingLine[]): string {
  return headings
    .filter(
      (heading) =>
        heading.text.trim() !== '' && Number.isInteger(heading.level) && heading.level >= 1,
    )
    .map((heading) => {
      const depth = Math.min(6, Math.max(1, heading.level));
      return `${'  '.repeat(depth - 1)}- ${heading.text.trim()} (p${Math.max(1, heading.page)})`;
    })
    .join('\n');
}

// ---- 699. Flashcards from highlights --------------------------------------

/** A card made from a passage the reader marked themselves. */
export interface HighlightCard {
  readonly front: string;
  readonly back: string;
  readonly page: number;
}

/** Build one card per distinct passage; a note becomes the prompt. */
export function flashcardsFromHighlights(
  highlights: readonly { passage: string; note?: string; page: number }[],
): HighlightCard[] {
  const seen = new Set<string>();
  const cards: HighlightCard[] = [];
  for (const highlight of highlights) {
    const passage = highlight.passage.trim();
    if (passage === '') continue;
    const key = passage.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    const note = highlight.note?.trim();
    cards.push({
      front: note && note !== '' ? note : `What does page ${Math.max(1, highlight.page)} say?`,
      back: passage,
      page: Math.max(1, highlight.page),
    });
  }
  return cards;
}

// ---- 703. Cross-document concept links ------------------------------------

/** Where a concept was mentioned in one document. */
export interface ConceptMention {
  readonly documentId: string;
  readonly concept: string;
  readonly page: number;
}

/** A concept found in more than one document, with its first page in each. */
export interface ConceptLink {
  readonly concept: string;
  readonly documents: readonly string[];
  readonly pages: readonly number[];
}

/** Link only concepts that actually span documents — a single hit is noise. */
export function conceptLinks(mentions: readonly ConceptMention[]): ConceptLink[] {
  const byConcept = new Map<string, Map<string, number>>();
  for (const mention of mentions) {
    const concept = mention.concept.trim();
    if (concept === '') continue;
    const documents = byConcept.get(concept) ?? new Map<string, number>();
    const page = Math.max(1, mention.page);
    if (
      !documents.has(mention.documentId) ||
      page < (documents.get(mention.documentId) as number)
    ) {
      documents.set(mention.documentId, page);
    }
    byConcept.set(concept, documents);
  }
  return [...byConcept.entries()]
    .filter(([, documents]) => documents.size > 1)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([concept, documents]) => ({
      concept,
      documents: [...documents.keys()],
      pages: [...documents.values()],
    }));
}

// ---- 796. Reading-group highlight merge -----------------------------------

/** One reader's mark on a passage. */
export interface GroupHighlight {
  readonly reader: string;
  readonly passage: string;
}

/** A passage the group shared, with everyone who marked it. */
export interface MergedHighlight {
  readonly passage: string;
  readonly readers: readonly string[];
}

/** Merge by whitespace-normalised passage, unioning the readers. */
export function mergeGroupHighlights(rows: readonly GroupHighlight[]): MergedHighlight[] {
  const byPassage = new Map<string, Set<string>>();
  for (const row of rows) {
    const passage = row.passage.trim().replace(/\s+/g, ' ');
    if (passage === '' || row.reader.trim() === '') continue;
    const readers = byPassage.get(passage) ?? new Set<string>();
    readers.add(row.reader.trim());
    byPassage.set(passage, readers);
  }
  return [...byPassage.entries()].map(([passage, readers]) => ({
    passage,
    readers: [...readers].sort((a, b) => a.localeCompare(b)),
  }));
}

// ---- 819. Audio note playback speed ---------------------------------------

/** The speeds offered for a recorded note. */
export const AUDIO_NOTE_SPEEDS: readonly number[] = [0.75, 1, 1.25, 1.5, 2];

/** Clamp a requested speed to the offered steps, refusing corrupt values. */
export function clampAudioNoteSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return AUDIO_NOTE_SPEEDS.reduce((best, candidate) =>
    Math.abs(candidate - speed) < Math.abs(best - speed) ? candidate : best,
  );
}

export function audioNoteSpeedLabel(speed: number): string {
  return `${clampAudioNoteSpeed(speed).toFixed(2).replace(/0$/, '')}x`;
}
