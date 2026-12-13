import { afterEach, describe, expect, it } from 'vitest';
import {
  fakeAnnotationPageCounts,
  fakeAnnotationsOnPage,
  fakeCreateAnnotation,
  fakeDeleteAnnotation,
  fakeExportAnnotationsMarkdown,
  fakeListAnnotations,
  fakeRestoreAnnotation,
  fakeSearchAnnotations,
  fakeSetAnnotationColor,
  fakeTrashAnnotation,
  fakeUpdateAnnotation,
  resetFakeAnnotations,
  seedFakeAnnotations,
} from '@/lib/fakeAnnotations';

/**
 * The browser-side annotation store.
 *
 * It exists so the feature is exercisable without the Rust core, which means its
 * *behaviour* is load-bearing: the E2E suite drives the real components against
 * it, and its semantics have to match the Rust service or the tests are proving
 * something the desktop app does not do.
 *
 * Every behaviour the Rust side has a test for is asserted here too.
 */

afterEach(() => resetFakeAnnotations());

/** A minimal legal create payload. */
function payload(page = 1, text = 'a passage') {
  return {
    document_id: 'doc-1',
    page_number: page,
    selected_text: text,
    rects: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.02 }],
    rotation: 0,
  };
}

describe('create', () => {
  it('fills in the defaults the Rust service applies', async () => {
    const a = await fakeCreateAnnotation(payload());
    expect(a.annotation_type).toBe('highlight');
    expect(a.color).toBe('#facc15');
    expect(a.deleted_at).toBeNull();
    expect(a.tags).toEqual([]);
  });

  it('gives every annotation a distinct id', async () => {
    const a = await fakeCreateAnnotation(payload());
    const b = await fakeCreateAnnotation(payload());
    expect(a.id).not.toBe(b.id);
  });

  it('lowercases the colour, matching the backend', async () => {
    const a = await fakeCreateAnnotation({ ...payload(), color: '#FACC15' });
    expect(a.color).toBe('#facc15');
  });

  it('records the rotation the geometry was captured at', async () => {
    const a = await fakeCreateAnnotation({ ...payload(), rotation: 90 });
    expect(a.rotation).toBe(90);
  });

  it('keeps documents apart', async () => {
    await fakeCreateAnnotation(payload(1, 'mine'));
    await fakeCreateAnnotation({ ...payload(1, 'theirs'), document_id: 'doc-2' });

    const mine = await fakeListAnnotations('doc-1');
    expect(mine).toHaveLength(1);
    expect(mine[0].selected_text).toBe('mine');
  });
});

describe('list', () => {
  it('sorts by page', async () => {
    for (const page of [9, 2, 5]) await fakeCreateAnnotation(payload(page));

    const list = await fakeListAnnotations('doc-1');
    expect(list.map((a) => a.page_number)).toEqual([2, 5, 9]);
  });

  it('excludes the trash by default', async () => {
    const a = await fakeCreateAnnotation(payload());
    await fakeTrashAnnotation(a.id);

    expect(await fakeListAnnotations('doc-1')).toHaveLength(0);
    expect(await fakeListAnnotations('doc-1', { include_deleted: true })).toHaveLength(1);
  });

  it('filters by type', async () => {
    await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation({ ...payload(2), annotation_type: 'underline' });

    const underlines = await fakeListAnnotations('doc-1', { annotation_type: 'underline' });
    expect(underlines).toHaveLength(1);
  });

  it('filters by colour case-insensitively', async () => {
    await fakeCreateAnnotation(payload());
    const found = await fakeListAnnotations('doc-1', { color: '#FACC15' });
    expect(found).toHaveLength(1);
  });

  it('filters by tag', async () => {
    await fakeCreateAnnotation({ ...payload(1), tags: ['exam'] });
    await fakeCreateAnnotation(payload(2));

    const tagged = await fakeListAnnotations('doc-1', { tag: 'exam' });
    expect(tagged).toHaveLength(1);
  });

  it('filters by page', async () => {
    await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation(payload(2));
    expect(await fakeListAnnotations('doc-1', { page: 2 })).toHaveLength(1);
  });

  it('sorts by colour', async () => {
    await fakeCreateAnnotation({ ...payload(1), color: '#facc15' });
    await fakeCreateAnnotation({ ...payload(2), color: '#00ff00' });

    const list = await fakeListAnnotations('doc-1', {}, 'color');
    expect(list[0].color).toBe('#00ff00');
  });

  it('sorts by date, newest first', async () => {
    for (const page of [1, 2, 3]) await fakeCreateAnnotation(payload(page));
    const list = await fakeListAnnotations('doc-1', {}, 'date');
    expect(list).toHaveLength(3);
    expect(list[0].created_at >= list[2].created_at).toBe(true);
  });

  it('orders two highlights on one page top to bottom', async () => {
    // The tie-break that makes the page order deterministic. Without it two
    // highlights captured in the same second come back in insertion order, which
    // is right by luck and wrong the moment they were created out of order.
    seedFakeAnnotations('doc-1', [
      { id: 'a', page_number: 1, rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.02 }] },
      { id: 'b', page_number: 1, rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }] },
    ]);

    const list = await fakeListAnnotations('doc-1');
    expect(list.map((a) => a.id)).toEqual(['b', 'a']);
  });

  it('orders by position in the page upright frame, not the captured one', async () => {
    // A page held at 90°. Undoing the quarter turn maps stored x onto the
    // upright page's *height* as `1 - x - w`, so the mark with the larger x is
    // the one higher up the page.
    //
    // Reading the raw `y` instead would order these exactly backwards, and
    // because this is a page-order test it surfaces as "the panel lists my
    // highlights in the wrong order" rather than as a geometry bug.
    seedFakeAnnotations('doc-1', [
      { id: 'a', page_number: 1, rotation: 90, rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.02 }] },
      { id: 'b', page_number: 1, rotation: 90, rects: [{ x: 0.5, y: 0.5, w: 0.2, h: 0.02 }] },
    ]);

    // `b` un-rotates to upright y = 0.3; `a` to 0.7. So b is above a.
    expect((await fakeListAnnotations('doc-1')).map((a) => a.id)).toEqual(['b', 'a']);
  });

  it('orders by raw position when the page was captured upright', async () => {
    // The same list on an unrotated page, where the tie-break must use `y`
    // directly. Together with the test above this pins which frame the sort reads.
    seedFakeAnnotations('doc-1', [
      { id: 'a', page_number: 1, rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.02 }] },
      { id: 'b', page_number: 1, rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }] },
    ]);

    expect((await fakeListAnnotations('doc-1')).map((a) => a.id)).toEqual(['b', 'a']);
  });

  it('orders two marks that occupy the same place deterministically', async () => {
    // Identical geometry on one page. Whichever way the tie-break falls, it must
    // fall the same way twice — a listing that reshuffles on every render is
    // indistinguishable from one that is broken.
    seedFakeAnnotations('doc-1', [
      { id: 'a', page_number: 1, rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.02 }] },
      { id: 'b', page_number: 1, rects: [{ x: 0.1, y: 0.5, w: 0.2, h: 0.02 }] },
    ]);

    const first = (await fakeListAnnotations('doc-1')).map((a) => a.id);
    const second = (await fakeListAnnotations('doc-1')).map((a) => a.id);
    expect(second).toEqual(first);
  });
});

describe('annotationsOnPage', () => {
  it('returns one page only', async () => {
    await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation(payload(2));
    expect(await fakeAnnotationsOnPage('doc-1', 2)).toHaveLength(1);
  });
});

describe('annotationPageCounts', () => {
  it('counts live annotations per page', async () => {
    await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation(payload(4));

    expect(await fakeAnnotationPageCounts('doc-1')).toEqual({ 1: 2, 4: 1 });
  });

  it('ignores the trash', async () => {
    const a = await fakeCreateAnnotation(payload(1));
    await fakeTrashAnnotation(a.id);
    expect(await fakeAnnotationPageCounts('doc-1')).toEqual({});
  });
});

describe('update', () => {
  it('changes only what it is given', async () => {
    const a = await fakeCreateAnnotation({ ...payload(), content: 'note', tags: ['a'] });

    const updated = await fakeUpdateAnnotation(a.id, { color: '#00ff00' });
    expect(updated.color).toBe('#00ff00');
    expect(updated.content).toBe('note');
    expect(updated.tags).toEqual(['a']);
    expect(updated.selected_text).toBe(a.selected_text);
  });

  it('edits the note', async () => {
    const a = await fakeCreateAnnotation(payload());
    expect((await fakeUpdateAnnotation(a.id, { content: 'revised' })).content).toBe('revised');
  });

  it('clears the note when given an empty string', async () => {
    // `undefined` means "leave alone" and `''` means "delete it". A merge that
    // treated them the same would make a note impossible to remove.
    const a = await fakeCreateAnnotation({ ...payload(), content: 'note' });
    expect((await fakeUpdateAnnotation(a.id, { content: '' })).content).toBe('');
  });

  it('replaces tags rather than appending', async () => {
    const a = await fakeCreateAnnotation({ ...payload(), tags: ['one', 'two'] });
    expect((await fakeUpdateAnnotation(a.id, { tags: ['three'] })).tags).toEqual(['three']);
  });

  it('bumps updated_at', async () => {
    const a = await fakeCreateAnnotation(payload());
    const updated = await fakeUpdateAnnotation(a.id, { content: 'x' });
    expect(updated.updated_at).toBeTruthy();
  });

  it('rejects an unknown id', async () => {
    await expect(fakeUpdateAnnotation('nope', { content: 'x' })).rejects.toThrow(/Not found/);
  });
});

describe('recolour', () => {
  it('reports how many rows it changed', async () => {
    const a = await fakeCreateAnnotation(payload());
    const b = await fakeCreateAnnotation(payload(2));

    expect(await fakeSetAnnotationColor([a.id, b.id, 'missing'], '#00ff00')).toBe(2);
  });

  it('skips the trash', async () => {
    const a = await fakeCreateAnnotation(payload());
    await fakeTrashAnnotation(a.id);
    expect(await fakeSetAnnotationColor([a.id], '#00ff00')).toBe(0);
  });
});

describe('trash and restore', () => {
  it('hides a trashed annotation but keeps it', async () => {
    const a = await fakeCreateAnnotation(payload());
    await fakeTrashAnnotation(a.id);

    expect(await fakeListAnnotations('doc-1')).toHaveLength(0);
    const all = await fakeListAnnotations('doc-1', { include_deleted: true });
    expect(all).toHaveLength(1);
    expect(all[0].deleted_at).toBeTruthy();
  });

  it('brings one back', async () => {
    const a = await fakeCreateAnnotation(payload());
    await fakeTrashAnnotation(a.id);

    const restored = await fakeRestoreAnnotation(a.id);
    expect(restored.deleted_at).toBeNull();
    expect(await fakeListAnnotations('doc-1')).toHaveLength(1);
  });

  it('keeps tags through a trash and restore', async () => {
    const a = await fakeCreateAnnotation({ ...payload(), tags: ['keep'] });
    await fakeTrashAnnotation(a.id);
    expect((await fakeRestoreAnnotation(a.id)).tags).toEqual(['keep']);
  });

  it('deletes for good', async () => {
    const a = await fakeCreateAnnotation(payload());
    await fakeDeleteAnnotation(a.id);
    expect(await fakeListAnnotations('doc-1', { include_deleted: true })).toHaveLength(0);
  });

  it('rejects deleting an unknown id', async () => {
    await expect(fakeDeleteAnnotation('nope')).rejects.toThrow(/Not found/);
  });
});

describe('search', () => {
  it('finds by passage and by note', async () => {
    await fakeCreateAnnotation({ ...payload(1, 'the mitochondria'), content: 'remember' });
    await fakeCreateAnnotation(payload(2, 'unrelated'));

    expect(await fakeSearchAnnotations('doc-1', 'mitochond')).toHaveLength(1);
    expect(await fakeSearchAnnotations('doc-1', 'remember')).toHaveLength(1);
  });

  it('is case-insensitive', async () => {
    await fakeCreateAnnotation(payload(1, 'Mitochondria'));
    expect(await fakeSearchAnnotations('doc-1', 'mitochond')).toHaveLength(1);
  });

  it('never returns a trashed annotation', async () => {
    const a = await fakeCreateAnnotation(payload(1, 'findable'));
    await fakeTrashAnnotation(a.id);
    expect(await fakeSearchAnnotations('doc-1', 'findable')).toHaveLength(0);
  });

  it('rejects an empty query', async () => {
    await expect(fakeSearchAnnotations('doc-1', '   ')).rejects.toThrow(/empty/);
  });

  it('respects the limit', async () => {
    for (let i = 1; i <= 5; i++) await fakeCreateAnnotation(payload(i, 'repeated'));
    expect(await fakeSearchAnnotations('doc-1', 'repeated', 2)).toHaveLength(2);
  });

  it('is scoped to one document', async () => {
    await fakeCreateAnnotation(payload(1, 'shared'));
    await fakeCreateAnnotation({ ...payload(1, 'shared'), document_id: 'doc-2' });
    expect(await fakeSearchAnnotations('doc-1', 'shared')).toHaveLength(1);
  });
});

describe('markdown export', () => {
  it('groups by page and quotes the passage', async () => {
    await fakeCreateAnnotation(payload(1, 'first'));
    await fakeCreateAnnotation(payload(3, 'second'));

    const md = await fakeExportAnnotationsMarkdown('doc-1', 'Book');
    expect(md).toContain('# Highlights — Book');
    expect(md).toContain('## Page 1');
    expect(md).toContain('> first');
    expect(md).toContain('> second');
  });

  it('carries notes and tags', async () => {
    await fakeCreateAnnotation({
      ...payload(2, 'quoted'),
      content: 'key definition',
      tags: ['exam', 'terms'],
    });

    const md = await fakeExportAnnotationsMarkdown('doc-1', 'Book');
    expect(md).toContain('key definition');
    expect(md).toContain('`exam` · `terms`');
  });

  it('excludes the trash', async () => {
    const a = await fakeCreateAnnotation(payload(1, 'removed'));
    await fakeTrashAnnotation(a.id);

    const md = await fakeExportAnnotationsMarkdown('doc-1', 'Book');
    expect(md).not.toContain('removed');
    expect(md).toContain('No annotations yet');
  });

  it('says so when there is nothing', async () => {
    expect(await fakeExportAnnotationsMarkdown('doc-1', 'Book')).toContain('No annotations yet');
  });

  it('tolerates a missing title', async () => {
    await fakeCreateAnnotation(payload());
    expect(await fakeExportAnnotationsMarkdown('doc-1', '  ')).toMatch(/^# Highlights\n/);
  });
});

describe('seedFakeAnnotations', () => {
  it('replaces whatever was there', async () => {
    await fakeCreateAnnotation(payload(1, 'original'));
    seedFakeAnnotations('doc-1', [{ page_number: 2, selected_text: 'seeded' }]);

    const list = await fakeListAnnotations('doc-1');
    expect(list).toHaveLength(1);
    expect(list[0].selected_text).toBe('seeded');
  });

  it('fills in defaults a partial seed omits', async () => {
    seedFakeAnnotations('doc-1', [{}]);
    const [a] = await fakeListAnnotations('doc-1');
    expect(a.annotation_type).toBe('highlight');
    expect(a.color).toBe('#facc15');
    expect(a.rects).toHaveLength(1);
  });
});

describe('isolation between documents', () => {
  it('trashing in one document leaves the other alone', async () => {
    const a = await fakeCreateAnnotation(payload(1, 'doc one'));
    await fakeCreateAnnotation({ ...payload(1, 'doc two'), document_id: 'doc-2' });

    await fakeTrashAnnotation(a.id);

    expect(await fakeListAnnotations('doc-1')).toHaveLength(0);
    expect(await fakeListAnnotations('doc-2')).toHaveLength(1);
  });

  it('a bulk recolour cannot reach across documents', async () => {
    const a = await fakeCreateAnnotation(payload(1));
    await fakeCreateAnnotation({ ...payload(1), document_id: 'doc-2' });

    expect(await fakeSetAnnotationColor([a.id], '#00ff00')).toBe(1);
    expect((await fakeListAnnotations('doc-2'))[0].color).toBe('#facc15');
  });
});
