/**
 * Tests for the model-free AI infrastructure (features 730, 731, 732, 733,
 * 735, 736, 738 and 760).
 *
 * These features are structural, so the tests are structural too: they check
 * the parts that would otherwise fail quietly — a missing template variable
 * sent to a model, a cancelled job being started by the worker, or a locked
 * privacy policy accidentally allowing one feature through.
 */

import { describe, expect, it } from 'vitest';
import {
  addUsage,
  AI_FEATURES,
  aiStatusLabel,
  cancelJob,
  composePrompt,
  EMPTY_QUEUE,
  enqueueJob,
  finishJob,
  isAiFeatureAllowed,
  isCancellable,
  MAX_SYSTEM_PROMPT_CHARS,
  NO_USAGE,
  normalisePrompt,
  normaliseSystemPrompt,
  pendingCount,
  privacyModeLabel,
  promptsTagged,
  renderPrompt,
  startNext,
  templateVariables,
  upsertPrompt,
  usageLabel,
  type AiQueue,
  type SavedPrompt,
} from '@/lib/aiInfrastructure';

const prompt = (id: string, title: string, body: string, tags: string[] = []): SavedPrompt => ({
  id,
  title,
  body,
  tags,
});

describe('saved prompt library (feature 730)', () => {
  it('accepts a prompt with tags', () => {
    expect(
      normalisePrompt({ id: 'p1', title: 'Summarise', body: 'Short {{text}}', tags: ['study'] }),
    ).toEqual(prompt('p1', 'Summarise', 'Short {{text}}', ['study']));
  });

  it.each([
    ['no object', null],
    ['a blank id', { id: '', title: 'A', body: 'B' }],
    ['a blank title', { id: 'a', title: ' ', body: 'B' }],
    ['a blank body', { id: 'a', title: 'A', body: '' }],
  ])('refuses %s', (_name, value) => {
    expect(normalisePrompt(value)).toBeNull();
  });

  it('keeps only string, non-empty tags', () => {
    expect(
      normalisePrompt({ id: 'a', title: 'A', body: 'B', tags: ['ok', '', 5, null] })?.tags,
    ).toEqual(['ok']);
  });

  it('replaces a prompt with the same id and sorts by title', () => {
    const list = upsertPrompt(
      [prompt('b', 'Zebra', 'z'), prompt('a', 'Apple', 'a')],
      prompt('b', 'Alpha', 'new'),
    );
    expect(list.map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(list[0].title).toBe('Alpha');
    expect(list).toHaveLength(2);
  });

  it('finds prompts by tag without case sensitivity', () => {
    const list = [prompt('a', 'A', 'a', ['Study']), prompt('b', 'B', 'b', ['work'])];
    expect(promptsTagged(list, 'study').map((entry) => entry.id)).toEqual(['a']);
    expect(promptsTagged(list, '  ')).toHaveLength(2);
  });
});

describe('prompt templates with variables (feature 731)', () => {
  it('lists variables once, in appearance order', () => {
    expect(templateVariables('Summarise {{text}} as {{length}} notes about {{text}}')).toEqual([
      'text',
      'length',
    ]);
  });

  it('ignores spacing and non-identifier braces', () => {
    expect(templateVariables('{{ topic }}{{2bad}}{{ ok }}')).toEqual(['topic', 'ok']);
  });

  it('fills every variable', () => {
    expect(renderPrompt('Say {{word}} {{count}} times', { word: 'hi', count: 3 })).toEqual({
      text: 'Say hi 3 times',
      missing: [],
    });
  });

  it('reports missing variables and leaves the placeholder visible', () => {
    expect(renderPrompt('About {{topic}} in {{style}}', { topic: 'birds' })).toEqual({
      text: 'About birds in {{style}}',
      missing: ['style'],
    });
  });
});

describe('system prompt editor (feature 732)', () => {
  it('refuses empty and overlength prompts', () => {
    expect(normaliseSystemPrompt('   ')).toBeNull();
    expect(normaliseSystemPrompt('x'.repeat(MAX_SYSTEM_PROMPT_CHARS + 1))).toBeNull();
  });

  it('trims a usable prompt', () => {
    expect(normaliseSystemPrompt('  Be brief.  ')).toBe('Be brief.');
  });

  it('previews system and user text separately', () => {
    expect(composePrompt('Be brief.', 'Explain tides')).toBe(
      'System:\nBe brief.\n\nUser:\nExplain tides',
    );
  });
});

describe('usage accounting (feature 733)', () => {
  it('starts at zero and adds records', () => {
    expect(addUsage(NO_USAGE, { tokens: 10, elapsedMs: 250 })).toEqual({
      tokens: 10,
      elapsedMs: 250,
    });
    expect(addUsage({ tokens: 5, elapsedMs: 100 }, { tokens: 7, elapsedMs: 200 })).toEqual({
      tokens: 12,
      elapsedMs: 300,
    });
  });

  it('ignores corrupt figures', () => {
    expect(addUsage({ tokens: Number.NaN, elapsedMs: -5 }, NO_USAGE)).toEqual(NO_USAGE);
  });

  it('labels a total in seconds', () => {
    expect(usageLabel({ tokens: 42, elapsedMs: 1500 })).toBe('42 tokens · 1.5s');
  });
});

describe('processing queue and cancellation (features 735 and 736)', () => {
  it('starts jobs in the order they were queued', () => {
    let queue: AiQueue = enqueueJob(EMPTY_QUEUE, 'a', 'summary');
    queue = enqueueJob(queue, 'b', 'chat');
    const first = startNext(queue);
    expect(first.job?.id).toBe('a');
    expect(first.job?.state).toBe('running');
    expect(startNext(first.queue).job?.id).toBe('b');
  });

  it('ignores a duplicate id', () => {
    const queue = enqueueJob(enqueueJob(EMPTY_QUEUE, 'a', 'summary'), 'a', 'chat');
    expect(queue.jobs).toHaveLength(1);
  });

  it('finishes only a running job', () => {
    const queue = enqueueJob(EMPTY_QUEUE, 'a', 'summary');
    expect(finishJob(queue, 'a', true).jobs[0].state).toBe('queued');
    const started = startNext(queue);
    expect(finishJob(started.queue, 'a', true).jobs[0].state).toBe('done');
    expect(finishJob(started.queue, 'a', false).jobs[0].state).toBe('failed');
  });

  it('cancels a queued job but not a running one', () => {
    const queue = enqueueJob(EMPTY_QUEUE, 'a', 'summary');
    const cancelled = cancelJob(queue, 'a');
    expect(cancelled.jobs[0].state).toBe('cancelled');
    expect(isCancellable(queue.jobs[0])).toBe(true);
    expect(isCancellable(cancelled.jobs[0])).toBe(false);
    const started = startNext(queue);
    expect(cancelJob(started.queue, 'a').jobs[0].state).toBe('running');
  });

  it('never starts a cancelled job and counts only live work', () => {
    const queue = cancelJob(enqueueJob(EMPTY_QUEUE, 'a', 'summary'), 'a');
    expect(startNext(queue).job).toBeNull();
    expect(pendingCount(queue)).toBe(0);
    expect(pendingCount(startNext(enqueueJob(EMPTY_QUEUE, 'b', 'chat')).queue)).toBe(1);
  });
});

describe('offline badge (feature 738)', () => {
  it('says why the panel is unavailable', () => {
    expect(aiStatusLabel(true, false)).toContain('No local model');
    expect(aiStatusLabel(false, true)).toContain('offline');
    expect(aiStatusLabel(true, true)).toContain('Ready');
  });
});

describe('full privacy mode (feature 760)', () => {
  it('locks every AI feature with no exception', () => {
    expect(AI_FEATURES.every((feature) => !isAiFeatureAllowed(true, feature))).toBe(true);
    expect(AI_FEATURES.every((feature) => isAiFeatureAllowed(false, feature))).toBe(true);
  });

  it('labels the locked state clearly', () => {
    expect(privacyModeLabel(true)).toContain('disabled');
    expect(privacyModeLabel(false)).toContain('available');
  });
});
