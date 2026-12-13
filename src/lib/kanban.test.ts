import { describe, expect, it } from 'vitest';
import { UNTAGGED, bucketBy, kanbanByTag, kanbanColumnFor, noteTags } from '@/lib/kanban';

const note = (title: string, body = '') => ({ title, body });

describe('bucketBy (feature 531)', () => {
  it('groups items by key, preserving input order within each column', () => {
    const items = [
      { id: 'a', col: 'x' },
      { id: 'b', col: 'y' },
      { id: 'c', col: 'x' },
    ];
    const columns = bucketBy(items, (item) => item.col);
    expect(columns.get('x')?.map((i) => i.id)).toEqual(['a', 'c']);
    expect(columns.get('y')?.map((i) => i.id)).toEqual(['b']);
  });

  it('emits columns in first-seen order', () => {
    const items = [
      { id: 'a', col: 'banana' },
      { id: 'b', col: 'apple' },
      { id: 'c', col: 'banana' },
    ];
    expect([...bucketBy(items, (i) => i.col).keys()]).toEqual(['banana', 'apple']);
  });

  it('returns an empty map for an empty input', () => {
    expect(bucketBy([], () => 'x').size).toBe(0);
  });
});

describe('noteTags', () => {
  it('extracts hashtags from title and body', () => {
    expect(noteTags(note('Chapter #quiz', 'revise #exam and #quiz'))).toEqual(['quiz', 'exam']);
  });

  it('lower-cases and de-duplicates tags', () => {
    expect(noteTags(note('#Exam', 'the #exam is #EXAM-2 week'))).toEqual(['exam', 'exam-2']);
  });

  it('returns an empty list when there is no tag', () => {
    expect(noteTags(note('A note', 'no hashtags here, # alone is not one'))).toEqual([]);
  });

  it('accepts tag characters a note is likely to use', () => {
    expect(noteTags(note('', '#paper-2 #ch_4'))).toEqual(['paper-2', 'ch_4']);
  });
});

describe('kanbanColumnFor', () => {
  it('uses the first tag as the column', () => {
    expect(kanbanColumnFor(note('', '#alpha #beta'))).toBe('alpha');
  });

  it('puts an untagged note in the Untagged column', () => {
    expect(kanbanColumnFor(note('plain', 'nothing tagged'))).toBe(UNTAGGED);
  });
});

describe('kanbanByTag (feature 531)', () => {
  it('buckets notes into one column per tag, with Untagged holding the rest', () => {
    const notes = [
      note('a', '#exam'),
      note('b', '#paper'),
      note('c', '#exam'),
      note('d', 'no tags'),
    ];
    const board = kanbanByTag(notes);
    expect(board.get('exam')?.map((n) => n.title)).toEqual(['a', 'c']);
    expect(board.get('paper')?.map((n) => n.title)).toEqual(['b']);
    expect(board.get(UNTAGGED)?.map((n) => n.title)).toEqual(['d']);
  });

  it('gives every note a column, so none disappears from the board', () => {
    const notes = [note('x', ''), note('y', '#tag')];
    const total = [...kanbanByTag(notes).values()].reduce((sum, col) => sum + col.length, 0);
    expect(total).toBe(2);
  });
});
