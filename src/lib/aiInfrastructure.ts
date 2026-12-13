/**
 * The AI features that do not need a model: a saved prompt library, template
 * variables, the system-prompt editor's model, usage accounting, the job
 * queue, cancellation, the offline badge and the admin privacy lock
 * (features 730, 731, 732, 733, 735, 736, 738 and 760).
 *
 * These are deliberately pure. The parts that need weights — summarising,
 * chatting, translating — are recorded as blocked in `OPEN-DECISIONS.md`
 * until a local model is installed. Everything here works on this machine
 * today and is testable without one, so there is no reason to fake it with a
 * button that pretends to think.
 *
 * ## Why the queue is a value
 *
 * A generation job has a state, and "cancel" is only legal in one of them.
 * Keeping the queue as an immutable value makes that rule visible in the type
 * and in the tests, and stops a cancelled job from being started by the next
 * tick of a worker that still holds a stale reference.
 */

// ---- 730. Saved prompt library --------------------------------------------

/** A prompt the reader has named and kept. */
export interface SavedPrompt {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
}

/** Validate one saved prompt from storage or an import. */
export function normalisePrompt(value: unknown): SavedPrompt | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.trim() === '') return null;
  if (typeof record.title !== 'string' || record.title.trim() === '') return null;
  if (typeof record.body !== 'string' || record.body.trim() === '') return null;
  const tags = Array.isArray(record.tags)
    ? record.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
    : [];
  return { id: record.id, title: record.title, body: record.body, tags };
}

/** Add or replace a prompt, keeping the list ordered by title. */
export function upsertPrompt(list: readonly SavedPrompt[], prompt: SavedPrompt): SavedPrompt[] {
  return [...list.filter((entry) => entry.id !== prompt.id), prompt].sort((a, b) =>
    a.title.localeCompare(b.title),
  );
}

/** Prompts carrying a tag, case-insensitive. An empty tag means every prompt. */
export function promptsTagged(list: readonly SavedPrompt[], tag: string): SavedPrompt[] {
  if (tag.trim() === '') return [...list];
  const wanted = tag.trim().toLowerCase();
  return list.filter((prompt) => prompt.tags.some((value) => value.toLowerCase() === wanted));
}

// ---- 731. Prompt templates with variables ---------------------------------

/** Variable names in a template, in first-appearance order without repeats. */
export function templateVariables(template: string): string[] {
  const seen = new Set<string>();
  for (const match of template.matchAll(/\{\{\s*([a-zA-Z_][\w]*)\s*\}\}/g)) {
    seen.add(match[1]);
  }
  return [...seen];
}

/**
 * Feature 731: fill a `{{name}}` template.
 *
 * Missing variables are reported rather than silently left as braces, so a
 * caller can ask the reader for the value instead of sending a prompt with
 * `{{topic}}` still in it to the model.
 */
export function renderPrompt(
  template: string,
  variables: Readonly<Record<string, string | number | boolean>>,
): { text: string; missing: string[] } {
  const missing = templateVariables(template).filter((name) => !(name in variables));
  const text = template.replace(/\{\{\s*([a-zA-Z_][\w]*)\s*\}\}/g, (_whole, name: string) =>
    name in variables ? String(variables[name]) : `{{${name}}}`,
  );
  return { text, missing };
}

// ---- 732. System prompt editor --------------------------------------------

/** Longer than this and the prompt stops fitting in a small local context. */
export const MAX_SYSTEM_PROMPT_CHARS = 4000;

/** Validate an edited system prompt, or null when it is unusable. */
export function normaliseSystemPrompt(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > MAX_SYSTEM_PROMPT_CHARS) return null;
  return trimmed;
}

/** What the editor previews: the two prompts, clearly separated. */
export function composePrompt(system: string, user: string): string {
  return `System:\n${system}\n\nUser:\n${user}`;
}

// ---- 733. Usage accounting -------------------------------------------------

/** One generation's cost, enough for the settings page to show a total. */
export interface AiUsage {
  readonly tokens: number;
  readonly elapsedMs: number;
}

export const NO_USAGE: AiUsage = { tokens: 0, elapsedMs: 0 };

/** Add two usage records, refusing negative or non-finite figures. */
export function addUsage(a: AiUsage, b: AiUsage): AiUsage {
  const safe = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
  return {
    tokens: safe(a.tokens) + safe(b.tokens),
    elapsedMs: safe(a.elapsedMs) + safe(b.elapsedMs),
  };
}

/** A short label for the settings page. */
export function usageLabel(usage: AiUsage): string {
  return `${usage.tokens} tokens · ${(usage.elapsedMs / 1000).toFixed(1)}s`;
}

// ---- 735/736. Processing queue and cancellation ---------------------------

/** The states a generation job passes through, including its two endings. */
export type AiJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** One unit of AI work. */
export interface AiJob {
  readonly id: string;
  readonly kind: string;
  readonly state: AiJobState;
}

/** The queue is a value, so a worker cannot act on a stale copy of it. */
export interface AiQueue {
  readonly jobs: readonly AiJob[];
}

export const EMPTY_QUEUE: AiQueue = { jobs: [] };

/** Append a queued job. A duplicate id is ignored, not run twice. */
export function enqueueJob(queue: AiQueue, id: string, kind: string): AiQueue {
  if (queue.jobs.some((job) => job.id === id)) return queue;
  return { jobs: [...queue.jobs, { id, kind, state: 'queued' }] };
}

/** Take the oldest queued job and mark it running. */
export function startNext(queue: AiQueue): { queue: AiQueue; job: AiJob | null } {
  const index = queue.jobs.findIndex((job) => job.state === 'queued');
  if (index < 0) return { queue, job: null };
  const job = { ...queue.jobs[index], state: 'running' as const };
  const jobs = [...queue.jobs];
  jobs[index] = job;
  return { queue: { jobs }, job };
}

/** Finish a running job. Finishing a queued or cancelled job is a no-op. */
export function finishJob(queue: AiQueue, id: string, succeeded: boolean): AiQueue {
  const state: AiJobState = succeeded ? 'done' : 'failed';
  return {
    jobs: queue.jobs.map((job) =>
      job.id === id && job.state === 'running' ? { ...job, state } : job,
    ),
  };
}

/** Only a queued job can be cancelled; a running generation needs a stop. */
export function cancelJob(queue: AiQueue, id: string): AiQueue {
  return {
    jobs: queue.jobs.map((job) =>
      job.id === id && job.state === 'queued' ? { ...job, state: 'cancelled' as const } : job,
    ),
  };
}

export function isCancellable(job: AiJob): boolean {
  return job.state === 'queued';
}

export function pendingCount(queue: AiQueue): number {
  return queue.jobs.filter((job) => job.state === 'queued' || job.state === 'running').length;
}

// ---- 738. Offline indicator ------------------------------------------------

/** The badge shown by the AI panel, honest about why it is unavailable. */
export function aiStatusLabel(online: boolean, modelReady: boolean): string {
  if (!modelReady) return 'No local model installed';
  if (!online) return 'Working offline';
  return 'Ready — works offline';
}

// ---- 760. Full privacy mode ------------------------------------------------

/** The AI features an administrator can lock independently. */
export type AiFeature = 'summary' | 'chat' | 'translation' | 'embedding' | 'generation';

export const AI_FEATURES: readonly AiFeature[] = [
  'summary',
  'chat',
  'translation',
  'embedding',
  'generation',
];

/** In full privacy mode every AI feature is refused, with no opt-out. */
export function isAiFeatureAllowed(privacyLocked: boolean, _feature: AiFeature): boolean {
  return !privacyLocked;
}

export function privacyModeLabel(locked: boolean): string {
  return locked ? 'AI disabled by policy' : 'AI available';
}
