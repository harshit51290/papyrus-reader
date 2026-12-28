import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderPlus, History, Plus, Search, Star, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useBookmarks, type BookmarkQuery } from '@/store/bookmarks';
import {
  BOOKMARK_FOLDER_COLORS,
  DEFAULT_BOOKMARK_COLOR,
  displayTitle,
  folderColorName,
  quickBookmarkTitle,
  type Bookmark,
  type UpdateBookmarkParams,
} from '@/lib/bookmarks';

/**
 * Turns any thrown value into something worth putting in a toast.
 *
 * The backend's errors arrive as bare strings over IPC, so `e instanceof Error`
 * misses every real failure. Without this the toast says "unknown error" for
 * every rule the service rejected.
 */
function message(e: unknown): string {
  if (e instanceof Error) return e.message;
  const text = String(e);
  return text === '[object Object]' ? 'Something went wrong' : text;
}

export interface BookmarkPanelProps {
  /** The open document, or null when the library is showing. */
  documentId: string | null;
  /** Called with a page to jump to (features 484, 508). */
  onNavigate: (page: number) => void;
  /** The page currently on screen, for the star's state (feature 511). */
  page: number;
  onClose: () => void;
}

/**
 * The bookmark list (features 508–517).
 *
 * Three views behind one panel, because they answer three different questions
 * about the same document:
 *
 * - **Bookmarks** — the places the reader chose to keep.
 * - **Folders** — the same bookmarks, filed. Grouping is a view, not a second
 *   copy: a bookmark is in one place and shown once.
 * - **Trail** — the pages the reader has actually been on (517). A different
 *   question entirely: not "where did I mark things" but "where have I been".
 *
 * Editing a title or a note is inline and saves on blur, like the annotation
 * panel's. A bookmark title is a couple of words; a Save button would turn it
 * into a form.
 */
export function BookmarkPanel({ documentId, onNavigate, page, onClose }: BookmarkPanelProps) {
  const {
    filtered,
    folders,
    grouped,
    history,
    starredPages,
    query,
    setQuery,
    toggleStar,
    addNamed,
    edit,
    destroy,
    addFolder,
    removeFolder,
  } = useBookmarks(documentId);

  const [groupByFolder, setGroupByFolder] = useState(false);
  const [newFolder, setNewFolder] = useState(false);

  const set = <K extends keyof BookmarkQuery>(key: K, value: BookmarkQuery[K]) =>
    setQuery({ ...query, [key]: value });

  /** Features 508/511: the star for the page on screen. */
  const starCurrentPage = async () => {
    try {
      const starred = await toggleStar(page);
      toast.success(starred ? `Bookmarked page ${page}` : `Removed the bookmark on page ${page}`);
    } catch (e) {
      toast.error(message(e));
    }
  };

  /** Feature 508: name a bookmark for the current page. */
  const bookmarkCurrentPage = async () => {
    try {
      await addNamed(page);
      toast.success(`Bookmarked page ${page}`);
    } catch (e) {
      toast.error(message(e));
    }
  };

  const createFolder = async (name: string, color?: string) => {
    try {
      await addFolder(name, null, color);
      setNewFolder(false);
      setGroupByFolder(true);
      toast.success(`Folder “${name}” created`);
    } catch (e) {
      toast.error(message(e));
    }
  };

  const removeBookmark = async (id: string) => {
    try {
      await destroy(id);
    } catch (e) {
      toast.error(message(e));
    }
  };

  const total = filtered.length;
  const showingTrail = query.showHistory === true;

  return (
    <aside
      aria-label="Bookmarks"
      className="flex w-80 shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-surface"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium">Bookmarks</h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setQuery({ ...query, showHistory: !showingTrail })}
            aria-pressed={showingTrail}
            aria-label="Toggle reading trail"
            title="Reading trail"
            className={[
              'rounded-md p-1 transition-colors',
              showingTrail
                ? 'bg-accent/10 text-accent'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            ].join(' ')}
          >
            <History className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bookmarks panel"
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {/* Features 511 and 508: the star, and a named bookmark, for this page. */}
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <button
          type="button"
          onClick={starCurrentPage}
          aria-pressed={starredPages.has(page)}
          aria-label={
            starredPages.has(page) ? 'Remove bookmark for this page' : 'Bookmark this page'
          }
          title={starredPages.has(page) ? 'Remove this page bookmark' : 'Bookmark this page'}
          className={[
            'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
            starredPages.has(page)
              ? 'border-accent bg-accent/10 text-accent'
              : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
          ].join(' ')}
        >
          <Star
            className="h-3.5 w-3.5"
            aria-hidden
            fill={starredPages.has(page) ? 'currentColor' : 'none'}
          />
          Page {page}
        </button>
        <button
          type="button"
          onClick={bookmarkCurrentPage}
          aria-label="Name this page as a bookmark"
          title="Name this page"
          className="rounded-md border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      {showingTrail ? (
        <Trail entries={history} onNavigate={onNavigate} />
      ) : (
        <>
          {/* Feature 514: search over titles, notes and page numbers. */}
          <div className="border-b border-border px-3 py-2">
            <label className="flex items-center gap-2 rounded-md border border-border px-2">
              <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
              <span className="sr-only">Search bookmarks</span>
              <input
                value={query.text ?? ''}
                onChange={(e) => set('text', e.target.value)}
                placeholder="Search bookmarks"
                className="w-full bg-transparent py-1.5 text-sm outline-none"
              />
            </label>
          </div>

          <div className="flex items-center justify-between border-b border-border px-4 py-1.5">
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {total} {total === 1 ? 'bookmark' : 'bookmarks'}
            </span>
            <button
              type="button"
              onClick={() => setGroupByFolder(!groupByFolder)}
              aria-pressed={groupByFolder}
              className={[
                'text-xs transition-colors',
                groupByFolder ? 'text-accent' : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              {groupByFolder ? 'By page' : 'By folder'}
            </button>
          </div>

          {newFolder && (
            <NewFolderForm onSubmit={createFolder} onCancel={() => setNewFolder(false)} />
          )}

          <div className="min-h-0 flex-1 overflow-y-auto">
            {total === 0 ? (
              <EmptyState query={query.text ?? ''} onAddFolder={() => setNewFolder(true)} />
            ) : groupByFolder ? (
              <FolderGroups
                folders={folders}
                grouped={grouped}
                query={query}
                onNavigate={onNavigate}
                onEdit={edit}
                onDelete={removeBookmark}
                onDeleteFolder={async (id) => {
                  try {
                    await removeFolder(id);
                    toast.success('Folder deleted; its bookmarks are unfiled');
                  } catch (e) {
                    toast.error(message(e));
                  }
                }}
                onAddFolder={() => setNewFolder(true)}
              />
            ) : (
              <PageGroups
                bookmarks={filtered}
                onNavigate={onNavigate}
                onEdit={edit}
                onDelete={removeBookmark}
              />
            )}
          </div>
        </>
      )}
    </aside>
  );
}

/** Feature 517: the pages the reader has been on, most recent first. */
function Trail({
  entries,
  onNavigate,
}: {
  entries: { page_number: number; visits: number; last_seen: string }[];
  onNavigate: (page: number) => void;
}) {
  if (entries.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">No pages read yet.</p>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <ul>
        {entries.map((entry) => (
          <li key={entry.page_number}>
            <button
              type="button"
              onClick={() => onNavigate(entry.page_number)}
              className="flex w-full items-baseline gap-2 px-4 py-1.5 text-left text-sm hover:bg-muted"
            >
              <span className="tabular-nums text-muted-foreground">p. {entry.page_number}</span>
              {entry.visits > 1 && (
                <span className="text-xs text-muted-foreground">{entry.visits}×</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Features 480, 508: bookmarks grouped under their page number. */
function PageGroups({
  bookmarks,
  onNavigate,
  onEdit,
  onDelete,
}: {
  bookmarks: Bookmark[];
  onNavigate: (page: number) => void;
  onEdit: (id: string, patch: UpdateBookmarkParams) => void;
  onDelete: (id: string) => void;
}) {
  const groups = useMemo(() => {
    const out: { page: number; items: Bookmark[] }[] = [];
    for (const bookmark of bookmarks) {
      const last = out[out.length - 1];
      if (last && last.page === bookmark.page_number) last.items.push(bookmark);
      else out.push({ page: bookmark.page_number, items: [bookmark] });
    }
    return out;
  }, [bookmarks]);

  return (
    <div>
      {groups.map((group) => (
        <section key={group.page}>
          <h3 className="sticky top-0 bg-surface px-4 py-1 text-xs font-medium text-muted-foreground">
            Page {group.page}
          </h3>
          <ul>
            {group.items.map((bookmark) => (
              <BookmarkRow
                key={bookmark.id}
                bookmark={bookmark}
                onNavigate={onNavigate}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Feature 510: bookmarks filed into folders, with the unfiled ones last. */
function FolderGroups({
  folders,
  grouped,
  query,
  onNavigate,
  onEdit,
  onDelete,
  onDeleteFolder,
  onAddFolder,
}: {
  folders: { id: string; name: string; color: string; bookmark_count: number }[];
  grouped: {
    byFolder: Map<string, Bookmark[]>;
    unfiled: Bookmark[];
  };
  query: BookmarkQuery;
  onNavigate: (page: number) => void;
  onEdit: (id: string, patch: UpdateBookmarkParams) => void;
  onDelete: (id: string) => void;
  onDeleteFolder: (id: string) => void;
  onAddFolder: () => void;
}) {
  const { text = '' } = query;
  const needle = text.trim().toLowerCase();
  const matches = (bookmark: Bookmark) =>
    !needle ||
    bookmark.title.toLowerCase().includes(needle) ||
    bookmark.note.toLowerCase().includes(needle);

  const inFolder = (folderId: string) => (grouped.byFolder.get(folderId) ?? []).filter(matches);
  const unfiled = grouped.unfiled.filter(matches);

  return (
    <div>
      {folders.map((folder) => {
        const items = inFolder(folder.id);
        // An empty folder is shown, not hidden. Hiding it means a folder the
        // reader has just created appears nowhere, and creating a folder that
        // does not appear reads as a failure — with no way to retry except
        // making another one.
        //
        // A folder the *search* emptied out is the other case: it is not empty,
        // its contents just are not what was asked for, and leaving it in the
        // list of matches would be misleading.
        if (needle && items.length === 0) return null;
        return (
          <section key={folder.id}>
            <div className="flex items-center gap-2 px-4 py-1">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: folder.color }}
                aria-hidden
              />
              <h3 className="text-xs font-medium">{folder.name}</h3>
              <span className="text-xs text-muted-foreground">{items.length}</span>
              <button
                type="button"
                onClick={() => onDeleteFolder(folder.id)}
                aria-label={`Delete folder ${folder.name}`}
                className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <Trash2 className="h-3 w-3" aria-hidden />
              </button>
            </div>
            <ul>
              {items.map((bookmark) => (
                <BookmarkRow
                  key={bookmark.id}
                  bookmark={bookmark}
                  onNavigate={onNavigate}
                  onEdit={onEdit}
                  onDelete={onDelete}
                />
              ))}
            </ul>
          </section>
        );
      })}

      {unfiled.length > 0 && (
        <section>
          <h3 className="px-4 py-1 text-xs font-medium text-muted-foreground">Unfiled</h3>
          <ul>
            {unfiled.map((bookmark) => (
              <BookmarkRow
                key={bookmark.id}
                bookmark={bookmark}
                onNavigate={onNavigate}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </section>
      )}

      <button
        type="button"
        onClick={onAddFolder}
        className="flex w-full items-center gap-2 px-4 py-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <FolderPlus className="h-3.5 w-3.5" aria-hidden />
        New folder
      </button>
    </div>
  );
}

/**
 * One bookmark, with its title and note editable in place.
 *
 * The edit is committed on blur and on Enter, and abandoned on Escape. Escape
 * matters more than it looks: a reader who opened a title to read it and changed
 * nothing should be able to leave without a toast and without a write.
 */
function BookmarkRow({
  bookmark,
  onNavigate,
  onEdit,
  onDelete,
}: {
  bookmark: Bookmark;
  onNavigate: (page: number) => void;
  onEdit: (id: string, patch: UpdateBookmarkParams) => void;
  onDelete: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(bookmark.title);
  const [note, setNote] = useState(bookmark.note);
  const inputRef = useRef<HTMLInputElement>(null);

  // Re-seed when the row is reused for a different bookmark, which happens when
  // a search narrows the list and the same DOM node lands on another row.
  useEffect(() => {
    setTitle(bookmark.title);
    setNote(bookmark.note);
  }, [bookmark.id, bookmark.title, bookmark.note]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = async () => {
    setEditing(false);
    // A cleared title falls back to the page, not to whatever the title was.
    // `displayTitle` would restore the old title here, which means clearing a
    // title is impossible — the reader deletes it, hits Enter, and it comes
    // straight back with no sign of what happened.
    const nextTitle = title.trim() ? title : quickBookmarkTitle(bookmark.page_number);
    // Only write when something actually changed: an empty patch is a
    // round trip and an `updated_at` bump for nothing.
    if (nextTitle === bookmark.title && note === bookmark.note) return;
    try {
      await onEdit(bookmark.id, { title: nextTitle, note });
    } catch (e) {
      toast.error(message(e));
      setTitle(bookmark.title);
      setNote(bookmark.note);
    }
  };

  const cancelEditRef = useRef(false);

  return (
    <li className="group flex items-start gap-2 px-3 py-1.5 hover:bg-muted">
      {editing ? (
        <input
          ref={inputRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (cancelEditRef.current) {
              cancelEditRef.current = false;
              return;
            }
            void commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelEditRef.current = true;
              setTitle(bookmark.title);
              setEditing(false);
            }
          }}
          aria-label="Bookmark title"
          className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-sm outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={() => onNavigate(bookmark.page_number)}
          onDoubleClick={(e) => {
            e.preventDefault();
            cancelEditRef.current = false;
            setEditing(true);
          }}
          className="min-w-0 flex-1 text-left"
        >
          <span className="flex items-center gap-1.5 text-sm">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: bookmark.color }}
              aria-hidden
            />
            <span className="truncate">{displayTitle(bookmark)}</span>
          </span>
          {bookmark.note && (
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {bookmark.note}
            </span>
          )}
        </button>
      )}
      <button
        type="button"
        onClick={() => onDelete(bookmark.id)}
        aria-label={`Delete bookmark ${displayTitle(bookmark)}`}
        className="mt-0.5 rounded p-1 text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
      >
        <Trash2 className="h-3 w-3" aria-hidden />
      </button>
    </li>
  );
}

/** Feature 510: the inline new-folder form. */
function NewFolderForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (name: string, color: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(DEFAULT_BOOKMARK_COLOR);

  return (
    <form
      className="border-b border-border px-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = name.trim();
        if (trimmed) onSubmit(trimmed, color);
      }}
    >
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder="Folder name"
        aria-label="Folder name"
        className="w-full rounded border border-border bg-background px-2 py-1 text-sm outline-none"
      />
      <div className="mt-1.5 flex items-center gap-1">
        {BOOKMARK_FOLDER_COLORS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            onClick={() => setColor(preset.value)}
            aria-label={folderColorName(preset.value)}
            aria-pressed={color === preset.value}
            title={preset.name}
            className={[
              'h-4 w-4 rounded-full ring-offset-1 ring-offset-surface',
              color === preset.value ? 'ring-2 ring-foreground' : 'ring-1 ring-border',
            ].join(' ')}
            style={{ backgroundColor: preset.value }}
          />
        ))}
        <button
          type="button"
          onClick={onCancel}
          className="ml-auto rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Distinguishes "no bookmarks yet" from "no matches", which need different advice. */
function EmptyState({ query, onAddFolder }: { query: string; onAddFolder: () => void }) {
  return (
    <div className="p-4 text-center">
      <p className="text-sm text-muted-foreground">
        {query.trim()
          ? 'No bookmarks match that search.'
          : 'No bookmarks yet. Use the star above to keep the current page.'}
      </p>
      {!query.trim() && (
        <button
          type="button"
          onClick={onAddFolder}
          className="mt-2 inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-xs hover:bg-muted"
        >
          <FolderPlus className="h-3 w-3" aria-hidden />
          New folder
        </button>
      )}
    </div>
  );
}
