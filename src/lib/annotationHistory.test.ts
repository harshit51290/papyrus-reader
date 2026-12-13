import { describe, expect, it } from 'vitest';
import {
  VERSION_RING_SIZE,
  clearAllVersions,
  clearVersions,
  recordVersion,
  versionsOf,
  type AnnotationHistory,
} from '@/lib/annotationHistory';
import type { Annotation } from '@/lib/annotations';

/** An annotation whose only interesting axis is its note and its updated_at. */
function annotation(id: string, content: string, updatedAt = '2026-01-01 00:00:00'): Annotation {
  return {
    id,
    document_id: 'doc-1',
    page_number: 1,
    annotation_type: 'highlight',
    content,
    color: '#facc15',
    selected_text: 'the passage',
    rects: [{ x: 0, y: 0, w: 0.1, h: 0.02 }],
    tags: [],
    rotation: 0,
    layer: '',
    geometry: { kind: 'none' },
    created_at: '2026-01-01 00:00:00',
    updated_at: updatedAt,
    deleted_at: null,
  };
}

describe('annotationHistory (feature 496)', () => {
  it('records the prior version for an annotation with no history', () => {
    const history = recordVersion({}, 'a1', annotation('a1', 'first'));
    const versions = versionsOf(history, 'a1');
    expect(versions).toHaveLength(1);
    expect(versions[0].snapshot.content).toBe('first');
    expect(versions[0].recordedAt).toBe('2026-01-01 00:00:00');
  });

  it('keeps the newest version first', () => {
    let history: AnnotationHistory = {};
    history = recordVersion(history, 'a1', annotation('a1', 'first', '2026-01-01 00:00:01'));
    history = recordVersion(history, 'a1', annotation('a1', 'second', '2026-01-01 00:00:02'));
    history = recordVersion(history, 'a1', annotation('a1', 'third', '2026-01-01 00:00:03'));
    expect(versionsOf(history, 'a1').map((v) => v.snapshot.content)).toEqual([
      'third',
      'second',
      'first',
    ]);
  });

  it('caps the ring at VERSION_RING_SIZE and drops the oldest, not the newest', () => {
    let history: AnnotationHistory = {};
    for (let i = 1; i <= VERSION_RING_SIZE + 5; i += 1) {
      history = recordVersion(history, 'a1', annotation('a1', `v${i}`, `t${i}`));
    }
    const versions = versionsOf(history, 'a1');
    expect(versions).toHaveLength(VERSION_RING_SIZE);
    // The five oldest fell off; the newest is still at the head.
    expect(versions[0].snapshot.content).toBe(`v${VERSION_RING_SIZE + 5}`);
    expect(versions[versions.length - 1].snapshot.content).toBe('v6');
  });

  it('keeps the histories of different annotations separate', () => {
    let history: AnnotationHistory = {};
    history = recordVersion(history, 'a1', annotation('a1', 'one'));
    history = recordVersion(history, 'a2', annotation('a2', 'two'));
    expect(versionsOf(history, 'a1').map((v) => v.snapshot.content)).toEqual(['one']);
    expect(versionsOf(history, 'a2').map((v) => v.snapshot.content)).toEqual(['two']);
  });

  it('returns an empty list for an annotation it has never seen', () => {
    expect(versionsOf({}, 'nope')).toEqual([]);
  });

  it('clearVersions drops one annotation and nothing else', () => {
    let history: AnnotationHistory = {};
    history = recordVersion(history, 'a1', annotation('a1', 'one'));
    history = recordVersion(history, 'a2', annotation('a2', 'two'));
    history = clearVersions(history, 'a1');
    expect(versionsOf(history, 'a1')).toEqual([]);
    expect(versionsOf(history, 'a2')).toHaveLength(1);
  });

  it('clearVersions on an unknown id changes nothing', () => {
    const history = recordVersion({}, 'a1', annotation('a1', 'one'));
    expect(clearVersions(history, 'nope')).toBe(history);
  });

  it('clearAllVersions drops everything', () => {
    const history = recordVersion({}, 'a1', annotation('a1', 'one'));
    expect(history).not.toEqual({});
    expect(clearAllVersions()).toEqual({});
  });

  it('does not mutate the history it was given', () => {
    const first = recordVersion({}, 'a1', annotation('a1', 'one'));
    const second = recordVersion(first, 'a1', annotation('a1', 'two'));
    expect(versionsOf(first, 'a1')).toHaveLength(1);
    expect(versionsOf(second, 'a1')).toHaveLength(2);
  });

  it('snapshots carry a copy of the annotation, not an alias of the live row', () => {
    const prior = annotation('a1', 'note');
    const history = recordVersion({}, 'a1', prior);
    const snap = versionsOf(history, 'a1')[0].snapshot;
    expect(snap).toEqual(prior);
    expect(snap).not.toBe(prior);
    expect(snap.rects).not.toBe(prior.rects);
    expect(snap.tags).not.toBe(prior.tags);
    // Mutating the row afterwards must not rewrite the recorded version.
    prior.content = 'changed';
    prior.tags.push('late');
    expect(versionsOf(history, 'a1')[0].snapshot.content).toBe('note');
    expect(versionsOf(history, 'a1')[0].snapshot.tags).toEqual([]);
  });
});
