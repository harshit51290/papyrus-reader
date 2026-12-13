import { beforeEach, describe, expect, it } from 'vitest';
import {
  fakeAllBookmarks,
  fakeBookmarkPageCounts,
  fakeBookmarksOnPage,
  fakeCreateBookmark,
  fakeCreateBookmarkFolder,
  fakeDeleteBookmark,
  fakeDeleteBookmarkFolder,
  fakeGetBookmark,
  fakeListBookmarkFolders,
  fakeListBookmarks,
  fakeReadingHistory,
  fakeReadingPosition,
  fakeRecordPageVisit,
  fakeSaveReadingPosition,
  fakeSetPageBookmark,
  fakeUpdateBookmark,
  HISTORY_LIMIT,
  resetFakeBookmarks,
  seedFakeBookmarks,
  seedReadingHistory,
} from '@/lib/fakeBookmarks';

const DOC = 'doc-1';

beforeEach(() => {
  resetFakeBookmarks();
});

describe('creating bookmarks', () => {
  it('creates a named bookmark with defaults', async () => {
    const bookmark = await fakeCreateBookmark({
      document_id: DOC,
      page_number: 12,
      title: 'Chapter three',
    });

    expect(bookmark.page_number).toBe(12);
    expect(bookmark.title).toBe('Chapter three');
    expect(bookmark.kind).toBe('named');
    expect(bookmark.note).toBe('');
    expect(bookmark.folder_id).toBeNull();
    expect(bookmark.y_offset).toBe(0);
  });

  it('refuses a page below one', async () => {
    await expect(fakeCreateBookmark({ document_id: DOC, page_number: 0 })).rejects.toThrow(
      /at least 1/,
    );
  });

  it('refuses a document id that is blank', async () => {
    await expect(fakeCreateBookmark({ document_id: '  ', page_number: 1 })).rejects.toThrow(
      /document_id/,
    );
  });

  it('refuses a colour that is not hex', async () => {
    // The same rule the Rust service enforces. The browser build never reaches
    // Rust, so both halves have to exist or the two builds disagree.
    await expect(
      fakeCreateBookmark({ document_id: DOC, page_number: 1, color: 'red' }),
    ).rejects.toThrow(/hex colour/);
  });

  it('clamps a position outside the page', async () => {
    expect(
      (await fakeCreateBookmark({ document_id: DOC, page_number: 1, y_offset: 1.5 })).y_offset,
    ).toBe(1);
    expect(
      (await fakeCreateBookmark({ document_id: DOC, page_number: 2, y_offset: -2 })).y_offset,
    ).toBe(0);
  });

  it('refuses a position that is not a number', async () => {
    await expect(
      fakeCreateBookmark({ document_id: DOC, page_number: 1, y_offset: Number.NaN }),
    ).rejects.toThrow(/finite/);
  });
});

describe('listing', () => {
  it('returns bookmarks in page order', async () => {
    await fakeCreateBookmark({ document_id: DOC, page_number: 9, title: 'nine' });
    await fakeCreateBookmark({ document_id: DOC, page_number: 2, title: 'two' });
    await fakeCreateBookmark({ document_id: DOC, page_number: 5, title: 'five' });

    const list = await fakeAllBookmarks(DOC);
    expect(list.map((b) => b.page_number)).toEqual([2, 5, 9]);
  });

  it('orders two bookmarks on one page by their position', async () => {
    await fakeCreateBookmark({ document_id: DOC, page_number: 5, y_offset: 0.8, title: 'lower' });
    await fakeCreateBookmark({ document_id: DOC, page_number: 5, y_offset: 0.1, title: 'upper' });

    const list = await fakeAllBookmarks(DOC);
    expect(list.map((b) => b.title)).toEqual(['upper', 'lower']);
  });

  it('never shows another document’s bookmarks', async () => {
    await fakeCreateBookmark({ document_id: DOC, page_number: 1, title: 'mine' });
    await fakeCreateBookmark({ document_id: 'other', page_number: 1, title: 'theirs' });

    expect(await fakeAllBookmarks(DOC)).toHaveLength(1);
  });

  it('returns a copy, so a caller cannot mutate the store', async () => {
    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 1, title: 'x' });
    created.title = 'tampered';

    expect((await fakeGetBookmark(created.id)).title).toBe('x');
  });
});

describe('the one-click star', () => {
  it('creates a quick bookmark named for its page', async () => {
    const bookmark = await fakeSetPageBookmark(DOC, 12, true);
    expect(bookmark?.kind).toBe('quick');
    expect(bookmark?.title).toBe('Page 12');
  });

  it('starring a page twice does not make two bookmarks', async () => {
    // Idempotent: the caller says whether the page should be starred and the
    // store makes it so. A star that toggled on its own would leave the page in
    // a state nobody asked for.
    const first = await fakeSetPageBookmark(DOC, 12, true);
    const second = await fakeSetPageBookmark(DOC, 12, true);

    expect(first?.id).toBe(second?.id);
    expect(await fakeAllBookmarks(DOC)).toHaveLength(1);
  });

  it('unstarring removes the quick bookmark', async () => {
    await fakeSetPageBookmark(DOC, 12, true);
    expect(await fakeSetPageBookmark(DOC, 12, false)).toBeNull();
    expect(await fakeAllBookmarks(DOC)).toHaveLength(0);
  });

  it('unstarring never removes a bookmark the reader named', async () => {
    // A named bookmark carries a title and a note. Clicking the star beside it
    // must not throw that away.
    await fakeCreateBookmark({ document_id: DOC, page_number: 12, title: 'the good bit' });
    await fakeSetPageBookmark(DOC, 12, false);

    const list = await fakeAllBookmarks(DOC);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('the good bit');
  });

  it('unstarring one page leaves another alone', async () => {
    await fakeSetPageBookmark(DOC, 12, true);
    await fakeSetPageBookmark(DOC, 13, false);

    const list = await fakeAllBookmarks(DOC);
    expect(list).toHaveLength(1);
    expect(list[0].page_number).toBe(12);
  });

  it('refuses a page below one', async () => {
    await expect(fakeSetPageBookmark(DOC, 0, true)).rejects.toThrow(/at least 1/);
  });
});

describe('the reading position', () => {
  it('is one bookmark that moves', async () => {
    // A position is a single fact that changes, not a list that grows, so it is
    // rewritten rather than appended.
    const first = await fakeSaveReadingPosition(DOC, 3, 0.1);
    const second = await fakeSaveReadingPosition(DOC, 4, 0.2);

    expect(first.id).toBe(second.id);
    expect(second.page_number).toBe(4);
    expect(second.y_offset).toBe(0.2);
  });

  it('is readable on its own', async () => {
    await fakeSaveReadingPosition(DOC, 42, 0.75);
    const auto = await fakeReadingPosition(DOC);
    expect(auto?.page_number).toBe(42);
    expect(auto?.kind).toBe('auto');
  });

  it('does not exist until it is recorded', async () => {
    expect(await fakeReadingPosition(DOC)).toBeNull();
  });

  it('never appears in the listing', async () => {
    // Feature 515: it is bookkeeping, and a nameless row that moves by itself
    // reads as a bug.
    await fakeSaveReadingPosition(DOC, 5, 0);
    await fakeCreateBookmark({ document_id: DOC, page_number: 6, title: 'mine' });

    const list = await fakeAllBookmarks(DOC);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('mine');
  });

  it('is hidden from the default list but included on request', async () => {
    await fakeSaveReadingPosition(DOC, 5, 0);
    expect(await fakeListBookmarks(DOC, false)).toHaveLength(0);
    expect(await fakeListBookmarks(DOC, true)).toHaveLength(1);
  });
});

describe('the reading trail', () => {
  it('records a page once with a visit count', async () => {
    await fakeRecordPageVisit(DOC, 5);
    await fakeRecordPageVisit(DOC, 5);
    await fakeRecordPageVisit(DOC, 6);

    const trail = await fakeReadingHistory(DOC);
    expect(trail).toHaveLength(2);
    expect(trail.find((p) => p.page_number === 5)?.visits).toBe(2);
  });

  it('is scoped to one document', async () => {
    await fakeRecordPageVisit(DOC, 5);
    await fakeRecordPageVisit('other', 5);

    expect(await fakeReadingHistory(DOC)).toHaveLength(1);
    expect(await fakeReadingHistory('other')).toHaveLength(1);
  });

  it('is capped, so a long book does not leave an endless trail', async () => {
    // A reader who scrolls a 583-page book would otherwise leave 583 rows.
    for (let page = 1; page <= HISTORY_LIMIT + 20; page += 1) {
      await fakeRecordPageVisit(DOC, page);
    }
    expect((await fakeReadingHistory(DOC, HISTORY_LIMIT)).length).toBeLessThanOrEqual(
      HISTORY_LIMIT,
    );
  });

  it('clamps an absurd limit rather than honouring it', async () => {
    await fakeRecordPageVisit(DOC, 1);
    expect((await fakeReadingHistory(DOC, 100000)).length).toBeLessThanOrEqual(HISTORY_LIMIT);
  });

  it('refuses a page below one', async () => {
    await expect(fakeRecordPageVisit(DOC, 0)).rejects.toThrow(/at least 1/);
  });

  it('seeds a trail the app could actually have produced', async () => {
    await seedReadingHistory(DOC, [3, 5, 9]);
    const trail = await fakeReadingHistory(DOC);
    expect(trail.map((p) => p.page_number).sort()).toEqual([3, 5, 9]);
  });
});

describe('updating', () => {
  it('writes only the fields supplied', async () => {
    const created = await fakeCreateBookmark({
      document_id: DOC,
      page_number: 3,
      title: 'original',
      note: 'keep me',
    });

    const updated = await fakeUpdateBookmark(created.id, { title: 'renamed' });
    expect(updated.title).toBe('renamed');
    expect(updated.note).toBe('keep me');
  });

  it('clears a note given an empty string', async () => {
    // `undefined` means "leave alone" and `''` means "delete it". Merging them
    // would make a note impossible to remove.
    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 3, note: 'a note' });
    const cleared = await fakeUpdateBookmark(created.id, { note: '' });
    expect(cleared.note).toBe('');
  });

  it('refuses an illegal colour', async () => {
    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 3 });
    await expect(fakeUpdateBookmark(created.id, { color: 'blue' })).rejects.toThrow(/hex colour/);
  });

  it('reports a missing bookmark rather than inventing one', async () => {
    await expect(fakeUpdateBookmark('nope', { title: 'x' })).rejects.toThrow(/Not found/);
  });
});

describe('deleting', () => {
  it('removes the bookmark', async () => {
    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 1 });
    await fakeDeleteBookmark(created.id);
    await expect(fakeGetBookmark(created.id)).rejects.toThrow(/Not found/);
  });

  it('reports a missing bookmark', async () => {
    await expect(fakeDeleteBookmark('nope')).rejects.toThrow(/Not found/);
  });
});

describe('folders', () => {
  it('files a bookmark when told to', async () => {
    const folder = await fakeCreateBookmarkFolder({ document_id: DOC, name: '  Part one  ' });
    expect(folder.name).toBe('Part one');

    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 2 });
    const filed = await fakeUpdateBookmark(created.id, { folder_id: folder.id });

    expect(filed.folder_id).toBe(folder.id);
    expect(await fakeListBookmarks(DOC, false, folder.id)).toHaveLength(1);
  });

  it('lists the unfiled bookmarks when no folder is named', async () => {
    const folder = await fakeCreateBookmarkFolder({ document_id: DOC, name: 'Part one' });
    const filedBookmark = await fakeCreateBookmark({ document_id: DOC, page_number: 2 });
    await fakeUpdateBookmark(filedBookmark.id, { folder_id: folder.id });
    await fakeCreateBookmark({ document_id: DOC, page_number: 1, title: 'unfiled' });

    const unfiled = await fakeListBookmarks(DOC, false, null);
    expect(unfiled).toHaveLength(1);
    expect(unfiled[0].title).toBe('unfiled');
  });

  it('refuses a folder with no name', async () => {
    await expect(fakeCreateBookmarkFolder({ document_id: DOC, name: '   ' })).rejects.toThrow(
      /needs a name/,
    );
  });

  it('counts the bookmarks in a folder', async () => {
    const folder = await fakeCreateBookmarkFolder({ document_id: DOC, name: 'Part one' });
    for (const page of [1, 2, 3]) {
      const created = await fakeCreateBookmark({ document_id: DOC, page_number: page });
      await fakeUpdateBookmark(created.id, { folder_id: folder.id });
    }

    const folders = await fakeListBookmarkFolders(DOC);
    expect(folders[0].bookmark_count).toBe(3);
  });

  it('deleting a folder files its bookmarks rather than destroying them', async () => {
    // The database does this with `ON DELETE SET NULL`; here it has to be said
    // explicitly, or a reader who tidied a folder would lose the places they
    // marked and only find out later.
    const folder = await fakeCreateBookmarkFolder({ document_id: DOC, name: 'Part one' });
    const created = await fakeCreateBookmark({
      document_id: DOC,
      page_number: 1,
      title: 'keep me',
    });
    await fakeUpdateBookmark(created.id, { folder_id: folder.id });

    await fakeDeleteBookmarkFolder(folder.id);

    expect((await fakeGetBookmark(created.id)).folder_id).toBeNull();
    expect((await fakeGetBookmark(created.id)).title).toBe('keep me');
  });

  it('reports a missing folder', async () => {
    await expect(fakeDeleteBookmarkFolder('nope')).rejects.toThrow(/Not found/);
  });

  it('unfiles on request even when a folder id is also sent', async () => {
    // The two conflict. The reader's stated intent to unfile wins, matching the
    // Rust service — a contradiction resolved silently the other way would leave
    // the bookmark somewhere the reader did not ask for.
    const folder = await fakeCreateBookmarkFolder({ document_id: DOC, name: 'Part one' });
    const created = await fakeCreateBookmark({ document_id: DOC, page_number: 1 });
    await fakeUpdateBookmark(created.id, { folder_id: folder.id });

    const result = await fakeUpdateBookmark(created.id, { unfile: true, folder_id: folder.id });
    expect(result.folder_id).toBeNull();
  });
});

describe('page lookups', () => {
  it('counts bookmarks per page, ignoring the app bookmark', async () => {
    await fakeCreateBookmark({ document_id: DOC, page_number: 1 });
    await fakeCreateBookmark({ document_id: DOC, page_number: 1 });
    await fakeSaveReadingPosition(DOC, 4, 0);

    const counts = await fakeBookmarkPageCounts(DOC);
    expect(counts['1']).toBe(2);
    expect(counts['4']).toBeUndefined();
  });

  it('returns only the bookmarks on one page', async () => {
    await fakeCreateBookmark({ document_id: DOC, page_number: 1 });
    await fakeCreateBookmark({ document_id: DOC, page_number: 2 });
    await fakeCreateBookmark({ document_id: DOC, page_number: 2 });

    expect(await fakeBookmarksOnPage(DOC, 2)).toHaveLength(2);
  });
});

describe('seeding', () => {
  it('installs a fixed set for the E2E fixture', async () => {
    seedFakeBookmarks(DOC, [
      { page_number: 3, title: 'three' },
      { page_number: 1, title: 'one' },
    ]);

    const list = await fakeAllBookmarks(DOC);
    expect(list.map((b) => b.title)).toEqual(['one', 'three']);
  });

  it('seeds folders alongside, so the folder paths have something to show', async () => {
    seedFakeBookmarks(
      DOC,
      [{ page_number: 1, title: 'x', folder_id: 'f1' }],
      [{ id: 'f1', name: 'Part one' }],
    );

    const folders = await fakeListBookmarkFolders(DOC);
    expect(folders).toHaveLength(1);
    expect(folders[0].bookmark_count).toBe(1);
  });

  it('leaves the reading position alone when reseeding', async () => {
    // Reseeding replaces the reader's bookmarks. Their position is a separate
    // fact and losing it would mean the fixture reset where they were reading.
    await fakeSaveReadingPosition(DOC, 9, 0.5);
    seedFakeBookmarks(DOC, [{ page_number: 1, title: 'x' }]);

    expect((await fakeReadingPosition(DOC))?.page_number).toBe(9);
  });
});
