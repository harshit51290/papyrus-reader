/**
 * The study tools: the templates, the exercises, the focus timer, the
 * assessment builders and the trackers (features 765, 768–794, 797–805, 811,
 * 816–818, 826, 827, 830).
 *
 * The dashboard answers "what is due?". This panel answers "what do I do
 * with the material I have marked down?" — the notes the reader wrote, the
 * passages they highlighted, the words they saved.
 *
 * Three decisions shape what is on screen:
 *
 * - **The answer is hidden by default.** A recall question shows its prompt
 *   and nothing else; the reveal is a deliberate act, because a reveal the
 *   reader did not choose is not a recall at all.
 * - **A number carries its unit.** "12" on its own is not a number a reader
 *   can act on; "12 questions" and "25 min" are.
 * - **The panel is honest about what it cannot do.** A tool that needs the
 *   desktop app says so, and a tracker that is not yet persisted says that
 *   too, rather than pretending a click saved something.
 *
 * The API layer is mocked in the tests; everything drawn here is the real
 * component.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Brain,
  CalendarDays,
  Check,
  CircleAlert,
  Download,
  Eye,
  EyeOff,
  GraduationCap,
  Lightbulb,
  ListChecks,
  MessageSquare,
  Palette,
  Pause,
  Play,
  Printer,
  Shuffle,
  Square,
  Timer,
  Users,
} from 'lucide-react';
import {
  listAnnotations,
  listDocuments,
  setAnnotationColor,
  type Annotation,
  type Document,
} from '@/lib/api';
import { notesList } from '@/lib/notesApi';
import type { Note } from '@/lib/notes';
import {
  buildMnemonic,
  conceptMapFromHeadings,
  expectedBlank,
  formatFocusDuration,
  matchingPairs,
  memoryPalaceHooks,
  noteTableOfContents,
  shuffleExercises,
  splitNoteAtHeading,
  templateSkeleton,
  COLOUR_PRESETS,
  SOURCE_CHECKLIST,
  type Assessment,
  type CalendarEvent,
  type ConceptMap,
  type Exercise,
  type ExerciseKind,
  type ExerciseSource,
  type FocusSession,
  type MatrixRow,
  type StudyPlan,
  type StudyTemplate,
} from '@/lib/studyTools';
import {
  studyToolsCalendarIcs,
  studyToolsFocusFinish,
  studyToolsFocusLog,
  studyToolsFocusStart,
  studyToolsGenerateExercises,
  studyToolsGrade,
  studyToolsLiteratureMatrix,
  studyToolsPracticeExam,
  studyToolsQuizletImport,
  studyToolsShuffle,
  studyToolsStudyPlan,
  studyToolsTemplates,
} from '@/lib/studyToolsApi';

/** The tabs the panel carries. */
type ToolTab = 'templates' | 'recall' | 'focus' | 'assess' | 'plan' | 'review';

const TABS: { id: ToolTab; label: string }[] = [
  { id: 'templates', label: 'Templates' },
  { id: 'recall', label: 'Recall' },
  { id: 'focus', label: 'Focus' },
  { id: 'assess', label: 'Assess' },
  { id: 'plan', label: 'Plan' },
  { id: 'review', label: 'Review' },
];

export interface StudyToolsPanelProps {
  /** The document the reader is on, when one is open. */
  documentId?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The plain button the panel uses everywhere. */
const BUTTON =
  'rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted disabled:opacity-50';

export function StudyToolsPanel({ documentId = '' }: StudyToolsPanelProps) {
  const [tab, setTab] = useState<ToolTab>('recall');
  const [documents, setDocuments] = useState<Document[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [marks, setMarks] = useState<Annotation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [docs, allNotes] = await Promise.all([listDocuments(), notesList({})]);
      setDocuments(docs);
      setNotes(allNotes);
      if (documentId !== '') {
        setMarks(await listAnnotations(documentId));
      } else {
        setMarks([]);
      }
      setError(null);
    } catch (e) {
      setError(message(e));
    }
  }, [documentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const currentDocument = documents.find((doc) => doc.id === documentId) ?? null;

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === tab);
    if (idx < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const targetTab = TABS[next].id;
    setTab(targetTab);
    window.document.getElementById(`study-tools-tab-${targetTab}`)?.focus();
  };

  return (
    <section aria-label="Study tools" className="flex flex-col gap-3 text-foreground">
      <div
        role="tablist"
        aria-label="Study tools"
        onKeyDown={onTabKeyDown}
        className="flex flex-wrap gap-1"
      >
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`study-tools-tab-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            aria-selected={tab === entry.id}
            aria-controls={`study-tools-panel-${entry.id}`}
            onClick={() => setTab(entry.id)}
            className={`rounded-md px-2 py-1 text-xs ${
              tab === entry.id
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {error !== null && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}

      <div
        role="tabpanel"
        id={`study-tools-panel-${tab}`}
        aria-labelledby={`study-tools-tab-${tab}`}
        className="flex flex-col gap-3"
      >
        {tab === 'templates' && <TemplatesTab notes={notes} onError={setError} />}
        {tab === 'recall' && (
          <RecallTab
            documentId={documentId}
            documentTitle={currentDocument?.title ?? 'this document'}
            notes={notes}
            marks={marks}
            onError={setError}
          />
        )}
        {tab === 'focus' && <FocusTab onError={setError} />}
        {tab === 'assess' && <AssessTab documents={documents} marks={marks} onError={setError} />}
        {tab === 'plan' && <PlanTab documents={documents} notes={notes} onError={setError} />}
        {tab === 'review' && (
          <ReviewTab
            documents={documents}
            documentId={documentId}
            marks={marks}
            onError={setError}
            onMarks={setMarks}
          />
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// The templates
// ---------------------------------------------------------------------------

interface TemplatesTabProps {
  notes: Note[];
  onError: (message: string | null) => void;
}

/**
 * The template picker and the note's own structure (features 773–780, 826, 827).
 *
 * A template is a shape, and the panel shows the shape rather than offering
 * a button that produces something the reader cannot see.
 */
function TemplatesTab({ notes, onError }: TemplatesTabProps) {
  const [templates, setTemplates] = useState<StudyTemplate[]>([]);
  const [selected, setSelected] = useState('');
  const [noteId, setNoteId] = useState('');

  useEffect(() => {
    studyToolsTemplates()
      .then((loaded) => {
        setTemplates(loaded);
        setSelected((current) => current || (loaded[0]?.id ?? ''));
      })
      .catch((e: unknown) => onError(message(e)));
  }, [onError]);

  const template = templates.find((entry) => entry.id === selected) ?? null;
  const note = notes.find((entry) => entry.id === noteId) ?? null;
  const outline = note ? noteTableOfContents(note.body) : [];
  const map: ConceptMap | null = note ? conceptMapFromHeadings(note.body, note.id) : null;

  const split = (heading: string) => {
    if (!note) return;
    const parts = splitNoteAtHeading(note.body, heading);
    if (parts === null) {
      onError(`there is no heading called “${heading}” in that note`);
      return;
    }
    onError(
      `Split preview — the first part is ${parts.before.split('\n').filter((l) => l.trim() !== '').length} lines and the second is ${
        parts.after.split('\n').filter((l) => l.trim() !== '').length
      } lines.`,
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <BookOpen className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Note templates
        </p>
        {templates.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            The templates are available in the desktop app.
          </p>
        ) : (
          <>
            <label htmlFor="study-template" className="mt-2 block text-xs text-muted-foreground">
              Template
            </label>
            <select
              id="study-template"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            >
              {templates.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>

            {template !== null && (
              <>
                <ul className="mt-2 space-y-1">
                  {template.sections.map((section) => (
                    <li key={section.id} className="text-xs">
                      <span className="font-medium">{section.title}</span>
                      <span className="block text-muted-foreground">{section.hint}</span>
                    </li>
                  ))}
                </ul>
                <pre className="study-printable mt-2 overflow-x-auto rounded-md border border-border bg-muted/40 p-2 text-xs">
                  {templateSkeleton(template)}
                </pre>
              </>
            )}
          </>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <ListChecks className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          The note's structure
        </p>
        {notes.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No notes yet.</p>
        ) : (
          <>
            <label
              htmlFor="study-structure-note"
              className="mt-2 block text-xs text-muted-foreground"
            >
              Note
            </label>
            <select
              id="study-structure-note"
              value={noteId}
              onChange={(event) => setNoteId(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            >
              <option value="">Choose a note</option>
              {notes.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title === '' ? 'Untitled' : entry.title}
                </option>
              ))}
            </select>

            {note !== null && (
              <>
                <p className="mt-2 text-xs text-muted-foreground">
                  {outline.length} {outline.length === 1 ? 'heading' : 'headings'} in this note
                </p>
                {outline.length > 0 && (
                  <ul className="mt-1 space-y-1">
                    {outline.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex items-center justify-between gap-2 text-xs"
                        style={{ paddingLeft: `${(entry.level - 1) * 12}px` }}
                      >
                        <span>
                          {entry.title}{' '}
                          <span className="text-muted-foreground">(level {entry.level})</span>
                        </span>
                        <button type="button" onClick={() => split(entry.title)} className={BUTTON}>
                          Split here
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {map !== null && map.nodes.length > 0 && (
                  <div className="mt-3">
                    <p className="text-xs font-medium">Concept map</p>
                    <p className="text-xs text-muted-foreground">
                      {map.nodes.length} {map.nodes.length === 1 ? 'node' : 'nodes'} and{' '}
                      {map.edges.length} {map.edges.length === 1 ? 'edge' : 'edges'} from the
                      headings
                    </p>
                    <ul className="study-concept-map mt-1 space-y-1">
                      {map.edges.map((edge) => {
                        const from = map.nodes.find((node) => node.id === edge.from);
                        const to = map.nodes.find((node) => node.id === edge.to);
                        return (
                          <li key={`${edge.from}-${edge.to}`} className="text-xs">
                            <span className="font-medium">{from?.label ?? edge.from}</span>
                            <span className="text-muted-foreground"> — {edge.label} — </span>
                            <span>{to?.label ?? edge.to}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Recall: the exercises
// ---------------------------------------------------------------------------

interface RecallTabProps {
  documentId: string;
  documentTitle: string;
  notes: Note[];
  marks: Annotation[];
  onError: (message: string | null) => void;
}

/**
 * The exercise runner (features 768–771, 803–805).
 *
 * The answer is hidden until the reader asks for it. A reveal that happens
 * by itself is not a recall, and the whole point of the mode is that the
 * reader has to do the work first.
 */
function RecallTab({ documentId, documentTitle, notes, marks, onError }: RecallTabProps) {
  const [kind, setKind] = useState<ExerciseKind>('recall');
  const [sourceScope, setSourceScope] = useState<'highlights' | 'note' | 'saved_words'>(
    'highlights',
  );
  const [noteId, setNoteId] = useState('');
  const [count, setCount] = useState(5);
  const [seed, setSeed] = useState(1);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [typed, setTyped] = useState('');
  const [verdict, setVerdict] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [blurOpen, setBlurOpen] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  const source: ExerciseSource | null = useMemo(() => {
    if (sourceScope === 'highlights') {
      if (documentId === '') return null;
      return {
        scope: 'highlights',
        document_id: documentId,
        page_number: null,
        label: documentTitle,
      };
    }
    if (sourceScope === 'note') {
      const note = notes.find((entry) => entry.id === noteId);
      if (!note) return null;
      return { scope: 'note', note_id: note.id, label: note.title || 'Untitled' };
    }
    return {
      scope: 'saved_words',
      document_id: documentId === '' ? null : documentId,
      label: 'Saved words',
    };
  }, [sourceScope, documentId, documentTitle, noteId, notes]);

  const exercise = exercises[index] ?? null;
  const pairs = useMemo(() => (exercise !== null ? matchingPairs(exercise) : []), [exercise]);
  const shuffledRights = useMemo(
    () =>
      shuffleExercises(
        pairs.map((pair) => pair.right),
        seed,
      ),
    [pairs, seed],
  );

  const generate = async () => {
    if (source === null) {
      onError('choose what the questions should come from first');
      return;
    }
    setBusy(true);
    try {
      const built = await studyToolsGenerateExercises({ source, kind, count });
      const order = await studyToolsShuffle({
        exerciseIds: built.map((entry) => entry.id),
        seed,
      });
      const byId = new Map(built.map((entry) => [entry.id, entry]));
      const arranged = order
        .map((id) => byId.get(id))
        .filter((entry): entry is Exercise => entry !== undefined);
      setExercises(arranged);
      setIndex(0);
      setRevealed(false);
      setTyped('');
      setVerdict(null);
      setAnswers({});
      onError(null);
    } catch (e) {
      onError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const check = async () => {
    if (exercise === null) return;
    if (exercise.kind === 'fill_blank') {
      try {
        const result = await studyToolsGrade({
          request: { kind: 'fill_blank', exercise, answer: typed },
        });
        if (result.kind !== 'fill_blank') return;
        setVerdict(result.correct ? 'Right.' : `Not quite — the answer is “${result.expected}”.`);
        setRevealed(true);
      } catch (e) {
        onError(message(e));
      }
      return;
    }
    if (exercise.kind === 'matching') {
      const chosen = pairs.map((pair) => [pair.left, answers[pair.left] ?? ''] as [string, string]);
      try {
        const result = await studyToolsGrade({
          request: { kind: 'matching', exercise, answers: chosen },
        });
        if (result.kind !== 'matching') return;
        setVerdict(
          `${result.correct_pairs} of ${result.total_pairs} pairs right (${Math.round(
            result.score * 100,
          )}%).`,
        );
        setRevealed(true);
      } catch (e) {
        onError(message(e));
      }
    }
  };

  const passage = marks
    .filter((mark) => mark.selected_text.trim() !== '')
    .slice(0, 3)
    .map((mark) => mark.selected_text.trim());

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <ListChecks className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Build an exercise set
        </p>

        <div className="mt-2 grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="study-ex-kind" className="text-xs text-muted-foreground">
              Kind
            </label>
            <select
              id="study-ex-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value as ExerciseKind)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            >
              <option value="fill_blank">Fill in the blank</option>
              <option value="matching">Matching</option>
              <option value="recall">Recall</option>
              <option value="essay">Essay</option>
            </select>
          </div>
          <div>
            <label htmlFor="study-ex-source" className="text-xs text-muted-foreground">
              From
            </label>
            <select
              id="study-ex-source"
              value={sourceScope}
              onChange={(event) => setSourceScope(event.target.value as typeof sourceScope)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            >
              <option value="highlights">The highlights</option>
              <option value="note">A note</option>
              <option value="saved_words">The saved words</option>
            </select>
          </div>
        </div>

        {sourceScope === 'note' && (
          <div className="mt-2">
            <label htmlFor="study-ex-note" className="text-xs text-muted-foreground">
              Note
            </label>
            <select
              id="study-ex-note"
              value={noteId}
              onChange={(event) => setNoteId(event.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            >
              <option value="">Choose a note</option>
              {notes.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title === '' ? 'Untitled' : entry.title}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="mt-2 grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="study-ex-count" className="text-xs text-muted-foreground">
              How many questions
            </label>
            <input
              id="study-ex-count"
              type="number"
              min={1}
              max={50}
              value={count}
              onChange={(event) => setCount(Number(event.target.value))}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
          </div>
          <div>
            <label htmlFor="study-ex-seed" className="text-xs text-muted-foreground">
              Paper seed
            </label>
            <input
              id="study-ex-seed"
              type="number"
              min={0}
              value={seed}
              onChange={(event) => setSeed(Number(event.target.value))}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
          </div>
        </div>

        <p className="mt-1 text-xs text-muted-foreground">
          The seed fixes the order: the same seed prints the same paper, and a different seed prints
          a different one.
        </p>

        <button
          type="button"
          onClick={() => void generate()}
          disabled={busy}
          className={`${BUTTON} mt-2`}
        >
          {busy ? 'Building…' : 'Build the questions'}
        </button>
      </div>

      {exercise !== null && (
        <div className="rounded-lg border border-border bg-surface p-3">
          <p className="text-xs text-muted-foreground">
            Question {index + 1} of {exercises.length}
          </p>
          <p className="mt-1 text-sm">{exercise.prompt}</p>

          {exercise.kind === 'fill_blank' && (
            <>
              <label htmlFor="study-answer" className="mt-2 block text-xs text-muted-foreground">
                The missing word
              </label>
              <input
                id="study-answer"
                type="text"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                The word is checked against the exercise's own answer, letter for letter.
              </p>
            </>
          )}

          {exercise.kind === 'matching' && (
            <ul className="mt-2 space-y-1">
              {pairs.map((pair) => (
                <li key={pair.left} className="flex items-center gap-2 text-xs">
                  <span className="w-32 shrink-0 truncate">{pair.left}</span>
                  <select
                    aria-label={`The definition for ${pair.left}`}
                    value={answers[pair.left] ?? ''}
                    onChange={(event) =>
                      setAnswers((current) => ({ ...current, [pair.left]: event.target.value }))
                    }
                    className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
                  >
                    <option value="">Choose</option>
                    {shuffledRights.map((right) => (
                      <option key={right} value={right}>
                        {right}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-2 flex flex-wrap gap-2">
            {exercise.kind !== 'matching' && exercise.kind !== 'fill_blank' && (
              <button
                type="button"
                onClick={() => setRevealed((current) => !current)}
                aria-label={revealed ? 'Hide the answer' : 'Reveal the answer'}
                className={BUTTON}
              >
                {revealed ? (
                  <>
                    <EyeOff className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                    Hide the answer
                  </>
                ) : (
                  <>
                    <Eye className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                    Reveal the answer
                  </>
                )}
              </button>
            )}
            {(exercise.kind === 'fill_blank' || exercise.kind === 'matching') && (
              <button type="button" onClick={() => void check()} className={BUTTON}>
                <Check className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                Check my answer
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setIndex((current) => Math.max(0, current - 1));
                setRevealed(false);
                setVerdict(null);
              }}
              disabled={index === 0}
              className={BUTTON}
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => {
                setIndex((current) => Math.min(exercises.length - 1, current + 1));
                setRevealed(false);
                setVerdict(null);
                setTyped('');
              }}
              disabled={index >= exercises.length - 1}
              className={BUTTON}
            >
              Next
            </button>
            <button type="button" onClick={() => window.print()} className={BUTTON}>
              <Printer className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Print the quiz
            </button>
          </div>

          {verdict !== null && (
            <p className="mt-2 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs">
              {verdict}
            </p>
          )}

          {revealed && (
            <p className="mt-2 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs">
              <span className="text-muted-foreground">The answer: </span>
              {exercise.answer}
            </p>
          )}

          {exercise.kind === 'fill_blank' && expectedBlank(exercise) !== null && (
            <p className="mt-1 text-xs text-muted-foreground">
              The blank sits at word {exercise.blank_index ?? 0} of the answer.
            </p>
          )}
        </div>
      )}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Eye className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Blur-text self-test
        </p>
        {passage.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Highlight something in this document to test yourself on it.
          </p>
        ) : (
          <>
            <p className="mt-1 text-xs text-muted-foreground">
              The passage stays blurred until you say you know it.
            </p>
            <div
              className={`study-blur mt-2 rounded-md border border-border p-2 text-xs ${blurOpen ? 'study-blur-open' : ''}`}
            >
              {passage.map((text) => (
                <p key={text} className="mb-1 last:mb-0">
                  {text}
                </p>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setBlurOpen((current) => !current)}
              aria-label={blurOpen ? 'Blur the passage again' : 'Reveal the passage'}
              className={`${BUTTON} mt-2`}
            >
              {blurOpen ? 'Blur it again' : 'I know this — show it'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The focus timer
// ---------------------------------------------------------------------------

interface FocusTabProps {
  onError: (message: string | null) => void;
}

/**
 * The Pomodoro timer, the focus log and the distraction blocker (features 789,
 * 790, 791, 830).
 *
 * The planned length and the focused time are different numbers on purpose:
 * a session that was cut short is a fact worth keeping, and a log that only
 * recorded the plan would not say whether the reader actually worked.
 */
function FocusTab({ onError }: FocusTabProps) {
  const [planned, setPlanned] = useState(25);
  const [session, setSession] = useState<FocusSession | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [log, setLog] = useState<FocusSession[]>([]);

  const refresh = useCallback(() => {
    studyToolsFocusLog()
      .then(setLog)
      .catch((e: unknown) => onError(message(e)));
  }, [onError]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!running) return;
    const handle = window.setInterval(() => {
      setElapsed((seconds) => seconds + 1);
    }, 1000);
    return () => window.clearInterval(handle);
  }, [running]);

  const plannedSeconds = Math.max(1, planned) * 60;
  const remaining = Math.max(0, plannedSeconds - elapsed);

  const finish = useCallback(
    async (interrupted: boolean) => {
      if (session === null) return;
      try {
        await studyToolsFocusFinish({
          id: session.id,
          focusedSeconds: Math.min(elapsed, plannedSeconds),
          interrupted,
        });
        setSession(null);
        setRunning(false);
        setBlocked(false);
        setElapsed(0);
        refresh();
      } catch (e) {
        onError(message(e));
      }
    },
    [session, elapsed, plannedSeconds, refresh, onError],
  );

  useEffect(() => {
    if (running && session !== null && elapsed >= plannedSeconds) {
      void finish(false);
    }
  }, [running, session, elapsed, plannedSeconds, finish]);

  const start = async () => {
    try {
      const started = await studyToolsFocusStart({ plannedMinutes: planned });
      setSession(started);
      setElapsed(0);
      setRunning(true);
      setBlocked(true);
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  const totalFocused = log.reduce((sum, entry) => sum + entry.focused_seconds, 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Timer className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Focus session
        </p>

        {session === null ? (
          <>
            <label
              htmlFor="study-focus-minutes"
              className="mt-2 block text-xs text-muted-foreground"
            >
              Planned minutes
            </label>
            <input
              id="study-focus-minutes"
              type="number"
              min={1}
              max={240}
              value={planned}
              onChange={(event) => setPlanned(Number(event.target.value))}
              className="mt-1 w-24 rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
            <button type="button" onClick={() => void start()} className={`${BUTTON} mt-2`}>
              <Play className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Start a session
            </button>
          </>
        ) : (
          <>
            <p className="mt-2 font-mono text-2xl">{formatFocusDuration(remaining)}</p>
            <p className="text-xs text-muted-foreground">
              {formatFocusDuration(elapsed)} focused of {planned} min planned
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => setRunning((current) => !current)}
                aria-label={running ? 'Pause the focus session' : 'Resume the focus session'}
                className={BUTTON}
              >
                {running ? (
                  <>
                    <Pause className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                    Resume
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void finish(elapsed < plannedSeconds)}
                className={BUTTON}
              >
                <Square className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                Finish
              </button>
            </div>
          </>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Focus log</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {log.length} {log.length === 1 ? 'session' : 'sessions'} ·{' '}
          {formatFocusDuration(totalFocused)} focused in total
        </p>
        {log.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No sessions yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {log.slice(0, 8).map((entry) => (
              <li key={entry.id} className="flex justify-between gap-2 text-xs">
                <span className="truncate text-muted-foreground">{entry.started_at}</span>
                <span className="shrink-0">
                  {formatFocusDuration(entry.focused_seconds)} of {entry.planned_minutes} min
                  planned
                  {entry.interrupted ? ' · interrupted' : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {blocked && session !== null && (
        <div className="study-focus-overlay" role="dialog" aria-label="Focus session running">
          <div className="rounded-lg border border-border bg-surface p-4 text-center">
            <p className="text-sm font-medium">Focus session running</p>
            <p className="mt-1 font-mono text-3xl">{formatFocusDuration(remaining)}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {formatFocusDuration(elapsed)} focused of {planned} min planned. The rest of the panel
              is blocked until you end the session.
            </p>
            <div className="mt-3 flex justify-center gap-2">
              <button type="button" onClick={() => setBlocked(false)} className={BUTTON}>
                Keep going
              </button>
              <button type="button" onClick={() => void finish(true)} className={BUTTON}>
                End the session
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The assessments
// ---------------------------------------------------------------------------

interface AssessTabProps {
  documents: Document[];
  marks: Annotation[];
  onError: (message: string | null) => void;
}

/** One comment a reader left on a question, with its status. */
interface PeerComment {
  id: string;
  exerciseId: string;
  text: string;
  status: 'open' | 'resolved';
}

/** One graded paper in the grade tracker. */
interface GradedPaper {
  id: string;
  title: string;
  score: number;
  total: number;
}

/**
 * The practice exam, the rubric, the teacher's and student's question sets,
 * the peer review and the grade tracker (features 781, 782, 793, 794, 798,
 * 799).
 */
function AssessTab({ documents, marks, onError }: AssessTabProps) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [count, setCount] = useState(8);
  const [exam, setExam] = useState<Assessment | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<PeerComment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [commentOn, setCommentOn] = useState('');
  const [papers, setPapers] = useState<GradedPaper[]>([]);
  const [busy, setBusy] = useState(false);

  const build = async () => {
    if (chosen.length === 0) {
      onError('choose at least one document for the exam');
      return;
    }
    setBusy(true);
    try {
      const built = await studyToolsPracticeExam({ documentIds: chosen, count });
      setExam(built);
      setAnswers({});
      onError(null);
    } catch (e) {
      onError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleDocument = (id: string) => {
    setChosen((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  };

  const totalPoints = exam?.rubric.reduce((sum, row) => sum + row.points, 0) ?? 0;
  const earned = exam
    ? exam.exercises.reduce((sum, entry, index) => {
        // The rubric has one row per question, in the same order, so the
        // points of a question are the points of its row.
        const row = exam.rubric[index];
        const answer = answers[entry.id] ?? '';
        const correct =
          entry.kind === 'fill_blank'
            ? answer.trim() === expectedBlank(entry)
            : answer.trim() !== '';
        return sum + (correct && row !== undefined ? row.points : 0);
      }, 0)
    : 0;

  const record = () => {
    if (exam === null) return;
    setPapers((current) => [
      { id: exam.id, title: exam.title, score: earned, total: totalPoints },
      ...current,
    ]);
  };

  const openComments = comments.filter((comment) => comment.status === 'open').length;

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <GraduationCap className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Practice exam
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The questions come from the highlights and the notes of the documents you choose.
        </p>

        <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
          {documents.map((doc) => (
            <li key={doc.id}>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={chosen.includes(doc.id)}
                  onChange={() => toggleDocument(doc.id)}
                />
                <span className="truncate">{doc.title}</span>
                <span className="text-muted-foreground">
                  {marks.filter((mark) => mark.document_id === doc.id).length} highlights
                </span>
              </label>
            </li>
          ))}
        </ul>

        <label htmlFor="study-exam-count" className="mt-2 block text-xs text-muted-foreground">
          How many questions
        </label>
        <input
          id="study-exam-count"
          type="number"
          min={1}
          max={50}
          value={count}
          onChange={(event) => setCount(Number(event.target.value))}
          className="mt-1 w-24 rounded-md border border-border bg-background px-2 py-1 text-xs"
        />

        <button
          type="button"
          onClick={() => void build()}
          disabled={busy}
          className={`${BUTTON} mt-2`}
        >
          {busy ? 'Building…' : 'Build the exam'}
        </button>
      </div>

      {exam !== null && (
        <div className="rounded-lg border border-border bg-surface p-3">
          <p className="text-xs font-medium">{exam.title}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {exam.exercises.length} questions · {totalPoints} points in total
          </p>

          <ol className="mt-2 space-y-2">
            {exam.exercises.map((entry) => (
              <li key={entry.id} className="text-xs">
                <p>{entry.prompt}</p>
                <label htmlFor={`answer-${entry.id}`} className="mt-1 block text-muted-foreground">
                  Your answer
                </label>
                <input
                  id={`answer-${entry.id}`}
                  type="text"
                  value={answers[entry.id] ?? ''}
                  onChange={(event) =>
                    setAnswers((current) => ({ ...current, [entry.id]: event.target.value }))
                  }
                  className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setCommentOn(entry.id)}
                  className={`${BUTTON} mt-1`}
                >
                  <MessageSquare
                    className="mr-1 inline h-3.5 w-3.5"
                    strokeWidth={1.5}
                    aria-hidden
                  />
                  Comment on this
                </button>
              </li>
            ))}
          </ol>

          <div className="study-printable mt-3">
            <p className="text-xs font-medium">The rubric</p>
            <ul className="mt-1 space-y-1">
              {exam.rubric.map((row) => (
                <li key={row.criterion} className="flex justify-between text-xs">
                  <span>{row.criterion}</span>
                  <span className="text-muted-foreground">{row.points} points</span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs">
              You have {earned} of {totalPoints} points so far.
            </p>
          </div>

          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={record} className={BUTTON}>
              <Check className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Record the grade
            </button>
            <button type="button" onClick={() => window.print()} className={BUTTON}>
              <Printer className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              Print the paper
            </button>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Users className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Teacher's and student's question set
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The teacher's set carries the answers; the student's set does not.
        </p>
        {exam === null ? (
          <p className="mt-1 text-xs text-muted-foreground">Build an exam first.</p>
        ) : (
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-md border border-border p-2">
              <p className="text-xs font-medium">Teacher's set</p>
              <ol className="mt-1 list-decimal space-y-1 pl-4 text-xs">
                {exam.exercises.map((entry) => (
                  <li key={entry.id}>
                    {entry.prompt}
                    <span className="block text-muted-foreground">{entry.answer}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="rounded-md border border-border p-2">
              <p className="text-xs font-medium">Student's set</p>
              <ol className="mt-1 list-decimal space-y-1 pl-4 text-xs">
                {exam.exercises.map((entry) => (
                  <li key={entry.id}>
                    {entry.prompt}
                    <span className="block text-muted-foreground">__________</span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Peer review</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {openComments} {openComments === 1 ? 'comment' : 'comments'} still open
        </p>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            aria-label="The comment"
            placeholder="A comment on the question"
            value={commentText}
            onChange={(event) => setCommentText(event.target.value)}
            className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              if (commentOn === '' || commentText.trim() === '') return;
              setComments((current) => [
                ...current,
                {
                  id: `${current.length + 1}`,
                  exerciseId: commentOn,
                  text: commentText.trim(),
                  status: 'open',
                },
              ]);
              setCommentText('');
            }}
            className={BUTTON}
          >
            Add
          </button>
        </div>
        {comments.length > 0 && (
          <ul className="mt-2 space-y-1">
            {comments.map((comment) => (
              <li key={comment.id} className="flex items-start justify-between gap-2 text-xs">
                <span>{comment.text}</span>
                <button
                  type="button"
                  onClick={() =>
                    setComments((current) =>
                      current.map((entry) =>
                        entry.id === comment.id
                          ? { ...entry, status: entry.status === 'open' ? 'resolved' : 'open' }
                          : entry,
                      ),
                    )
                  }
                  className="shrink-0 text-muted-foreground underline"
                >
                  {comment.status === 'open' ? 'Resolve' : 'Reopen'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Grade tracker</p>
        {papers.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No grades recorded yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {papers.map((paper) => (
              <li key={`${paper.id}-${paper.score}`} className="flex justify-between gap-2 text-xs">
                <span className="truncate">{paper.title}</span>
                <span className="shrink-0 text-muted-foreground">
                  {paper.score} of {paper.total} points
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          The tracker is kept in this panel for now; it is not written to the database yet.
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

interface PlanTabProps {
  documents: Document[];
  notes: Note[];
  onError: (message: string | null) => void;
}

/** One deadline the reader set. */
interface Deadline {
  id: string;
  title: string;
  date: string;
}

/** One topic of the syllabus planner. */
interface Topic {
  id: string;
  title: string;
  done: boolean;
}

/**
 * The study plan, the syllabus planner, the deadlines and the calendar export
 * (features 800, 801, 802, 811).
 */
function PlanTab({ documents, notes, onError }: PlanTabProps) {
  const [examDate, setExamDate] = useState('');
  const [sessions, setSessions] = useState(12);
  const [minutes, setMinutes] = useState(30);
  const [plan, setPlan] = useState<StudyPlan | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topicTitle, setTopicTitle] = useState('');
  const [deadlines, setDeadlines] = useState<Deadline[]>([]);
  const [deadlineTitle, setDeadlineTitle] = useState('');
  const [deadlineDate, setDeadlineDate] = useState('');

  const build = async () => {
    try {
      setPlan(
        await studyToolsStudyPlan({
          examDate,
          sessionsAvailable: sessions,
          minutesPerSession: minutes,
        }),
      );
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  const events: CalendarEvent[] = [
    ...(plan?.days ?? []).flatMap((day) =>
      day.sessions === 0
        ? []
        : [
            {
              uid: `study-${day.date}`,
              start: `${day.date}T09:00:00Z`,
              duration_minutes: day.minutes,
              summary: `Study session (${day.sessions} × ${minutes} min)`,
              description: 'Planned by the study plan.',
            },
          ],
    ),
    ...deadlines.map((deadline) => ({
      uid: `deadline-${deadline.id}`,
      start: `${deadline.date}T09:00:00Z`,
      duration_minutes: 60,
      summary: deadline.title,
      description: 'A deadline from the study tools.',
    })),
  ];

  const download = async () => {
    try {
      const ics = await studyToolsCalendarIcs({ events });
      const blob = new Blob([ics], { type: 'text/calendar' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'study-plan.ics';
      anchor.click();
      URL.revokeObjectURL(url);
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <CalendarDays className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Study plan
        </p>
        <label htmlFor="study-exam-date" className="mt-2 block text-xs text-muted-foreground">
          The exam is on
        </label>
        <input
          id="study-exam-date"
          type="date"
          value={examDate}
          onChange={(event) => setExamDate(event.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="study-plan-sessions" className="text-xs text-muted-foreground">
              Sessions in all
            </label>
            <input
              id="study-plan-sessions"
              type="number"
              min={0}
              value={sessions}
              onChange={(event) => setSessions(Number(event.target.value))}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
          </div>
          <div>
            <label htmlFor="study-plan-minutes" className="text-xs text-muted-foreground">
              Minutes a session
            </label>
            <input
              id="study-plan-minutes"
              type="number"
              min={0}
              value={minutes}
              onChange={(event) => setMinutes(Number(event.target.value))}
              className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
            />
          </div>
        </div>
        <button type="button" onClick={() => void build()} className={`${BUTTON} mt-2`}>
          Work out the plan
        </button>

        {plan !== null && (
          <>
            <p className="mt-2 text-xs">
              {plan.days_remaining} {plan.days_remaining === 1 ? 'day' : 'days'} to the exam ·{' '}
              {plan.sessions_per_day} {plan.sessions_per_day === 1 ? 'session' : 'sessions'} a day ·{' '}
              {plan.minutes_per_day} min a day · {plan.total_minutes} min in all
            </p>
            {!plan.feasible && (
              <p className="mt-1 flex items-center gap-1 text-xs text-destructive">
                <CircleAlert className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                There is no time left for {plan.sessions_available} sessions.
              </p>
            )}
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {plan.days.map((day) => (
                <li key={day.date} className="flex justify-between gap-2 text-xs">
                  <span>{day.date}</span>
                  <span className="text-muted-foreground">
                    {day.sessions} {day.sessions === 1 ? 'session' : 'sessions'} · {day.minutes} min
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Syllabus planner</p>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            aria-label="A topic of the syllabus"
            placeholder="A topic"
            value={topicTitle}
            onChange={(event) => setTopicTitle(event.target.value)}
            className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              if (topicTitle.trim() === '') return;
              setTopics((current) => [
                ...current,
                { id: `${current.length + 1}`, title: topicTitle.trim(), done: false },
              ]);
              setTopicTitle('');
            }}
            className={BUTTON}
          >
            Add
          </button>
        </div>
        {topics.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No topics yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {topics.map((topic) => (
              <li key={topic.id} className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={topic.done}
                  aria-label={`${topic.title} is done`}
                  onChange={() =>
                    setTopics((current) =>
                      current.map((entry) =>
                        entry.id === topic.id ? { ...entry, done: !entry.done } : entry,
                      ),
                    )
                  }
                />
                <span className={topic.done ? 'line-through text-muted-foreground' : ''}>
                  {topic.title}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          {topics.filter((topic) => topic.done).length} of {topics.length} topics done. The planner
          is kept in this panel for now; it is not written to the database yet.
        </p>
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Deadlines</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            type="text"
            aria-label="The deadline"
            placeholder="What is due"
            value={deadlineTitle}
            onChange={(event) => setDeadlineTitle(event.target.value)}
            className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
          />
          <input
            type="date"
            aria-label="The date it is due"
            value={deadlineDate}
            onChange={(event) => setDeadlineDate(event.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              if (deadlineTitle.trim() === '' || deadlineDate === '') return;
              setDeadlines((current) => [
                ...current,
                { id: `${current.length + 1}`, title: deadlineTitle.trim(), date: deadlineDate },
              ]);
              setDeadlineTitle('');
              setDeadlineDate('');
            }}
            className={BUTTON}
          >
            Add
          </button>
        </div>
        {deadlines.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No deadlines yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {deadlines.map((deadline) => (
              <li key={deadline.id} className="flex justify-between gap-2 text-xs">
                <span className="truncate">{deadline.title}</span>
                <span className="shrink-0 text-muted-foreground">{deadline.date}</span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" onClick={() => void download()} className={`${BUTTON} mt-2`}>
          <Download className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Export the calendar ({events.length} events)
        </button>
      </div>

      {documents.length > 0 && notes.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {documents.length} {documents.length === 1 ? 'document' : 'documents'} and {notes.length}{' '}
          {notes.length === 1 ? 'note' : 'notes'} in the library.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The review
// ---------------------------------------------------------------------------

interface ReviewTabProps {
  documents: Document[];
  documentId: string;
  marks: Annotation[];
  onError: (message: string | null) => void;
  onMarks: (marks: Annotation[]) => void;
}

/** One comment a reader left on a highlight. */
interface HighlightComment {
  id: string;
  annotationId: string;
  text: string;
}

/**
 * The literature matrix, the source checklist, the colour-coding presets, the
 * memory palace, the mnemonics, the study playlist and the Quizlet import
 * (features 784–788, 792, 816).
 */
function ReviewTab({ documents, documentId, marks, onError, onMarks }: ReviewTabProps) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [rows, setRows] = useState<MatrixRow[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [places, setPlaces] = useState('Hallway, Kitchen, Garden, Attic');
  const [term, setTerm] = useState('');
  const [csv, setCsv] = useState('');
  const [imported, setImported] = useState<{
    imported: number;
    skipped: number;
    reasons: string[];
  } | null>(null);
  const [comments, setComments] = useState<HighlightComment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [commentOn, setCommentOn] = useState('');

  const matrix = async () => {
    if (chosen.length === 0) {
      onError('choose at least one document for the matrix');
      return;
    }
    try {
      setRows(await studyToolsLiteratureMatrix({ documentIds: chosen }));
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  const applyPreset = async (presetId: string) => {
    const preset = COLOUR_PRESETS.find((entry) => entry.id === presetId);
    if (preset === undefined || marks.length === 0) return;
    // The marks are dealt out in reading order, one colour per meaning, so
    // the scheme is a labelling of what the reader already marked down.
    const buckets = preset.meanings.map((meaning) => ({ meaning, ids: [] as string[] }));
    marks.forEach((mark, index) => {
      buckets[index % buckets.length].ids.push(mark.id);
    });
    try {
      for (const bucket of buckets) {
        if (bucket.ids.length === 0) continue;
        await setAnnotationColor(bucket.ids, bucket.meaning.color);
      }
      onMarks(await listAnnotations(documentId));
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  const runImport = async () => {
    try {
      const report = await studyToolsQuizletImport({ csv });
      setImported({
        imported: report.imported,
        skipped: report.skipped,
        reasons: report.skips.map((skip) => `Line ${skip.line}: ${skip.reason}`),
      });
      onError(null);
    } catch (e) {
      onError(message(e));
    }
  };

  const hooks = memoryPalaceHooks(
    places
      .split(',')
      .map((place) => place.trim())
      .filter((place) => place !== ''),
  );
  const mnemonic = term.trim() === '' ? null : buildMnemonic(term.trim());
  const playlist = marks.filter((mark) => mark.selected_text.trim() !== '');

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Literature review matrix</p>
        <p className="mt-1 text-xs text-muted-foreground">
          One row per source. The findings and the notes are the reader's own; the year, the method
          and the quality are for the reviewer to fill in.
        </p>
        <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto">
          {documents.map((doc) => (
            <li key={doc.id}>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={chosen.includes(doc.id)}
                  onChange={() =>
                    setChosen((current) =>
                      current.includes(doc.id)
                        ? current.filter((entry) => entry !== doc.id)
                        : [...current, doc.id],
                    )
                  }
                />
                <span className="truncate">{doc.title}</span>
              </label>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => void matrix()} className={`${BUTTON} mt-2`}>
          Build the matrix
        </button>

        {rows.length > 0 && (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-muted-foreground">
                  <th className="pr-2 font-normal">Source</th>
                  <th className="pr-2 font-normal">Year</th>
                  <th className="pr-2 font-normal">Method</th>
                  <th className="pr-2 font-normal">Findings</th>
                  <th className="pr-2 font-normal">Quality</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.document_id} className="align-top">
                    <td className="pr-2">
                      {row.title}
                      <span className="block text-muted-foreground">{row.author}</span>
                    </td>
                    <td className="pr-2">
                      <input
                        aria-label={`The year of ${row.title}`}
                        value={row.year}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry) =>
                              entry.document_id === row.document_id
                                ? { ...entry, year: event.target.value }
                                : entry,
                            ),
                          )
                        }
                        className="w-16 rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                      />
                    </td>
                    <td className="pr-2">
                      <input
                        aria-label={`The method of ${row.title}`}
                        value={row.method}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry) =>
                              entry.document_id === row.document_id
                                ? { ...entry, method: event.target.value }
                                : entry,
                            ),
                          )
                        }
                        className="w-24 rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                      />
                    </td>
                    <td className="pr-2">{row.key_findings}</td>
                    <td className="pr-2">
                      <input
                        aria-label={`The quality of ${row.title}`}
                        value={row.quality}
                        onChange={(event) =>
                          setRows((current) =>
                            current.map((entry) =>
                              entry.document_id === row.document_id
                                ? { ...entry, quality: event.target.value }
                                : entry,
                            ),
                          )
                        }
                        className="w-24 rounded-md border border-border bg-background px-1 py-0.5 text-xs"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Source evaluation checklist</p>
        <ul className="mt-2 space-y-1">
          {SOURCE_CHECKLIST.map((item) => (
            <li key={item.id} className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                checked={checked.includes(item.id)}
                aria-label={item.label}
                onChange={() =>
                  setChecked((current) =>
                    current.includes(item.id)
                      ? current.filter((entry) => entry !== item.id)
                      : [...current, item.id],
                  )
                }
              />
              <span>
                {item.label}
                <span className="block text-muted-foreground">{item.hint}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-muted-foreground">
          {checked.length} of {SOURCE_CHECKLIST.length} questions answered. The checklist is kept in
          this panel for now; it is not written to the database yet.
        </p>
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Palette className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Colour-coding presets
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The annotation colours, re-mapped onto a study method. The highlights of this document are
          dealt out in reading order, one colour per meaning.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {COLOUR_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => void applyPreset(preset.id)}
              className={BUTTON}
            >
              {preset.name}
            </button>
          ))}
        </div>
        <ul className="mt-2 space-y-1">
          {COLOUR_PRESETS[0].meanings.map((meaning) => (
            <li key={meaning.label} className="flex items-center gap-2 text-xs">
              <span
                aria-hidden
                className="inline-block h-3 w-3 rounded-sm border border-border"
                style={{ backgroundColor: meaning.color }}
              />
              {meaning.label}
            </li>
          ))}
        </ul>
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Brain className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Memory palace and mnemonics
        </p>
        <label htmlFor="study-palace" className="mt-2 block text-xs text-muted-foreground">
          The places, in order
        </label>
        <input
          id="study-palace"
          type="text"
          value={places}
          onChange={(event) => setPlaces(event.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
        />
        <ul className="mt-2 space-y-1">
          {hooks.map((hook) => (
            <li key={hook.place} className="text-xs">
              <span className="font-medium">{hook.place}</span>
              <span className="block text-muted-foreground">{hook.hook}</span>
            </li>
          ))}
        </ul>

        <label htmlFor="study-term" className="mt-3 block text-xs text-muted-foreground">
          A term to remember
        </label>
        <input
          id="study-term"
          type="text"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
        />
        {mnemonic !== null && (
          <p className="mt-1 text-xs">
            <span className="text-muted-foreground">Mnemonic: </span>
            {mnemonic.reading}
          </p>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="text-xs font-medium">Study playlist</p>
        <p className="mt-1 text-xs text-muted-foreground">
          The reader's own highlights, in page order. The narration of the playlist belongs to the
          read-aloud surface; this is the order it would play in.
        </p>
        {playlist.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No highlights in this document yet.</p>
        ) : (
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs">
            {playlist.map((mark) => (
              <li key={mark.id}>
                <span className="text-muted-foreground">Page {mark.page_number}: </span>
                {mark.selected_text.trim()}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Quizlet import
        </p>
        <label htmlFor="study-quizlet" className="mt-2 block text-xs text-muted-foreground">
          Paste a Quizlet export — one card per line, term then definition
        </label>
        <textarea
          id="study-quizlet"
          rows={4}
          value={csv}
          onChange={(event) => setCsv(event.target.value)}
          className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
        />
        <button type="button" onClick={() => void runImport()} className={`${BUTTON} mt-2`}>
          Read the cards
        </button>
        {imported !== null && (
          <div className="mt-2 text-xs">
            <p>
              {imported.imported} {imported.imported === 1 ? 'card' : 'cards'} read ·{' '}
              {imported.skipped} {imported.skipped === 1 ? 'line' : 'lines'} skipped
            </p>
            {imported.reasons.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-muted-foreground">
                {imported.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Annotation discussion
        </p>
        {marks.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No highlights to discuss yet.</p>
        ) : (
          <>
            <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
              {marks.map((mark) => (
                <li key={mark.id} className="text-xs">
                  <button
                    type="button"
                    onClick={() => setCommentOn(mark.id)}
                    className="truncate text-left underline"
                  >
                    {mark.selected_text.trim() === ''
                      ? `Page ${mark.page_number}`
                      : mark.selected_text.trim()}
                  </button>
                  <span className="ml-1 text-muted-foreground">
                    {comments.filter((comment) => comment.annotationId === mark.id).length}{' '}
                    {comments.filter((comment) => comment.annotationId === mark.id).length === 1
                      ? 'comment'
                      : 'comments'}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex gap-2">
              <input
                type="text"
                aria-label="The comment"
                placeholder="A comment on the highlight"
                value={commentText}
                onChange={(event) => setCommentText(event.target.value)}
                className="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (commentOn === '' || commentText.trim() === '') return;
                  setComments((current) => [
                    ...current,
                    {
                      id: `${current.length + 1}`,
                      annotationId: commentOn,
                      text: commentText.trim(),
                    },
                  ]);
                  setCommentText('');
                }}
                className={BUTTON}
              >
                Add
              </button>
            </div>
            {comments.length > 0 && (
              <ul className="mt-2 space-y-1">
                {comments.map((comment) => (
                  <li key={comment.id} className="text-xs text-muted-foreground">
                    {comment.text}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <div className="rounded-lg border border-border bg-surface p-3">
        <p className="flex items-center gap-1 text-xs font-medium">
          <Lightbulb className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Flashcards, printed
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The print layout puts four cards to a page, each with a line to write the answer on.
        </p>
        <div className="study-flashcard-grid mt-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="study-flashcard">
              <p className="text-xs font-medium">Card {index + 1}</p>
              <p className="mt-1 text-xs text-muted-foreground">Term</p>
              <div className="study-flashcard-rule" />
            </div>
          ))}
        </div>
        <button type="button" onClick={() => window.print()} className={`${BUTTON} mt-2`}>
          <Printer className="mr-1 inline h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          Print the cards
        </button>
      </div>
    </div>
  );
}
