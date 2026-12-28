//! Schema migrations for the Papyrus Reader database.
//!
//! Each migration is an idempotent SQL script.  [`run_all`] applies them in
//! order, tracking the current version in a `schema_version` pragma.

use rusqlite::Connection;

use crate::errors::AppResult;

/// Current maximum schema version.
///
/// Public so the database tests can assert against it instead of a literal that
/// drifts the moment a migration is added.
pub const CURRENT_VERSION: i32 = 12;

/// Applies all migrations that have not yet been run.
pub fn run_all(conn: &Connection) -> AppResult<()> {
    let version: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;

    if version < 1 {
        migrate_v1(conn)?;
    }
    if version < 2 {
        migrate_v2(conn)?;
    }
    if version < 3 {
        migrate_v3(conn)?;
    }
    if version < 4 {
        migrate_v4(conn)?;
    }
    if version < 5 {
        migrate_v5(conn)?;
    }
    if version < 6 {
        migrate_v6(conn)?;
    }
    if version < 7 {
        migrate_v7(conn)?;
    }
    if version < 8 {
        migrate_v8(conn)?;
    }
    if version < 9 {
        migrate_v9(conn)?;
    }
    if version < 10 {
        migrate_v10(conn)?;
    }
    if version < 11 {
        migrate_v11(conn)?;
    }
    if version < 12 {
        migrate_v12(conn)?;
    }

    conn.pragma_update(None, "user_version", CURRENT_VERSION)?;
    Ok(())
}

/// Adds a column, doing nothing if it is already there.
///
/// `ALTER TABLE … ADD COLUMN` has no `IF NOT EXISTS` in SQLite, and the version
/// counter is not a guarantee: a database written by a newer build that was
/// later copied backwards, or a test that seeds `user_version` by hand, would
/// otherwise fail the whole open with "duplicate column name" and take the app
/// down on startup. Probing `table_info` first makes the migration re-runnable.
fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> AppResult<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    if names.iter().any(|n| n == column) {
        return Ok(());
    }

    conn.execute_batch(&format!(
        "ALTER TABLE {table} ADD COLUMN {column} {definition}"
    ))?;
    Ok(())
}

/// Migration v10 — annotation layers and precise mark geometry.
///
/// Two columns on `annotations`:
///
/// - `layer` — the layer a mark is filed in (feature 478). The empty string is
///   the default layer, which is where every mark lives until the reader files
///   it somewhere else.
/// - `geometry_json` — the mark's precise geometry (features 461–469): the
///   points of a freehand stroke, the two points of a line, the box of a
///   shape. A highlight has none, so the default is `null` rather than an
///   empty string.
///
/// The rectangles cannot carry this: a stroke is a polygon, and a polygon is
/// not a list of boxes without losing its shape.
fn migrate_v10(conn: &Connection) -> AppResult<()> {
    add_column_if_missing(conn, "annotations", "layer", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(
        conn,
        "annotations",
        "geometry_json",
        "TEXT NOT NULL DEFAULT 'null'",
    )?;
    Ok(())
}

/// Migration v11 — the library surface: a trash, pinning and hiding.
///
/// Three flags on `documents`, and one table for the reading goal.
///
/// - `pinned` and `hidden` are separate flags, and both are separate from
///   `favorite`: a document that is pinned *and* hidden is a real state, and
///   one boolean cannot say it.
/// - `trashed_at` is a timestamp rather than a boolean, because the trash has
///   to say *when* a book was thrown away, and the reader restores the newest
///   one first.
///
/// The `reading_goals` table has **no unique index on `period`**, deliberately:
/// the study suite's `study_goals` has the same shape and does its upsert
/// explicitly, so the two cannot disagree about what a goal is.
fn migrate_v11(conn: &Connection) -> AppResult<()> {
    add_column_if_missing(conn, "documents", "pinned", "INTEGER NOT NULL DEFAULT 0")?;
    add_column_if_missing(conn, "documents", "hidden", "INTEGER NOT NULL DEFAULT 0")?;
    add_column_if_missing(conn, "documents", "trashed_at", "TEXT")?;

    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_documents_trashed_at ON documents(trashed_at);

        CREATE TABLE IF NOT EXISTS reading_goals (
            id               TEXT PRIMARY KEY NOT NULL,
            period           TEXT NOT NULL DEFAULT 'daily',
            target_documents INTEGER NOT NULL DEFAULT 0,
            target_minutes   INTEGER NOT NULL DEFAULT 0,
            created_at       TEXT NOT NULL DEFAULT (datetime('now'))
        );
        ",
    )?;

    Ok(())
}

/// Migration v12 — scope audio chunk cache entries by engine and quantized speed.
///
/// Existing rows default to `'kokoro-82m'` and speed step `20` (`1.00×`) so
/// upgrades preserve cached audio without colliding with Paradee 8M or
/// speed-specific rows.
fn migrate_v12(conn: &Connection) -> AppResult<()> {
    add_column_if_missing(
        conn,
        "audio_chunks",
        "engine",
        "TEXT NOT NULL DEFAULT 'kokoro-82m'",
    )?;
    add_column_if_missing(
        conn,
        "audio_chunks",
        "speed_step",
        "INTEGER NOT NULL DEFAULT 20",
    )?;
    conn.execute_batch(
        "
        DROP INDEX IF EXISTS idx_audio_chunks_identity;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_audio_chunks_identity
            ON audio_chunks(document_id, page_number, utterance_index, voice, engine, speed_step);
        ",
    )?;
    Ok(())
}

/// Migration v2 — annotations become a real feature.
///
/// Three things the first schema could not express, all of them needed before
/// highlighting could ship:
///
/// - `rotation` — the angle the page was at when the rectangles were captured.
///   Without it, rotating a document after highlighting moves every highlight to
///   the wrong place, and there is no way to recover the original angle from the
///   rectangles alone.
/// - `deleted_at` — soft delete. Feature 497 ("restore deleted annotations")
///   is unrecoverable without it, and a mis-click should not cost a reader a
///   page of markup.
/// - `annotation_tags` — a real join table rather than a delimited column, so
///   "every highlight tagged `exam`" is an indexed lookup instead of a LIKE.
fn migrate_v2(conn: &Connection) -> AppResult<()> {
    add_column_if_missing(
        conn,
        "annotations",
        "rotation",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(conn, "annotations", "deleted_at", "TEXT")?;

    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_annotations_live
            ON annotations(document_id, deleted_at, page_number);

        CREATE TABLE IF NOT EXISTS annotation_tags (
            annotation_id TEXT NOT NULL,
            tag           TEXT NOT NULL,
            created_at    TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (annotation_id, tag),
            FOREIGN KEY (annotation_id) REFERENCES annotations(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_annotation_tags_tag ON annotation_tags(tag);
        ",
    )?;

    Ok(())
}

/// Migration v1 — initial schema.
///
/// `pub(crate)` so the upgrade test can build a genuine v1 database and prove
/// the v2 migration upgrades it, rather than only proving that v2 is
/// re-runnable on a database it created itself.
pub(crate) fn migrate_v1(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        -- ================================================================
        -- Documents — each imported PDF gets a row here.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS documents (
            id              TEXT PRIMARY KEY NOT NULL,
            title           TEXT NOT NULL DEFAULT 'Untitled',
            author          TEXT NOT NULL DEFAULT '',
            path            TEXT NOT NULL UNIQUE,
            hash            TEXT NOT NULL,
            pages           INTEGER NOT NULL DEFAULT 0,
            file_size       INTEGER NOT NULL DEFAULT 0,
            cover_path      TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
            last_read_at    TEXT,
            progress        REAL NOT NULL DEFAULT 0.0,
            current_page    INTEGER NOT NULL DEFAULT 1,
            rating          INTEGER NOT NULL DEFAULT 0,
            read_status     TEXT NOT NULL DEFAULT 'unread',
            favorite        INTEGER NOT NULL DEFAULT 0,
            subject         TEXT NOT NULL DEFAULT '',
            keywords        TEXT NOT NULL DEFAULT '',
            creator         TEXT NOT NULL DEFAULT '',
            producer        TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(hash);
        CREATE INDEX IF NOT EXISTS idx_documents_title ON documents(title);
        CREATE INDEX IF NOT EXISTS idx_documents_author ON documents(author);
        CREATE INDEX IF NOT EXISTS idx_documents_read_status ON documents(read_status);
        CREATE INDEX IF NOT EXISTS idx_documents_last_read_at ON documents(last_read_at);
        CREATE INDEX IF NOT EXISTS idx_documents_favorite ON documents(favorite);

        -- ================================================================
        -- Collections (folders / shelves).
        -- ================================================================
        CREATE TABLE IF NOT EXISTS collections (
            id              TEXT PRIMARY KEY NOT NULL,
            name            TEXT NOT NULL,
            description     TEXT NOT NULL DEFAULT '',
            color           TEXT NOT NULL DEFAULT '#6366f1',
            icon            TEXT NOT NULL DEFAULT 'folder',
            parent_id       TEXT,
            sort_order      INTEGER NOT NULL DEFAULT 0,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (parent_id) REFERENCES collections(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS document_collections (
            document_id     TEXT NOT NULL,
            collection_id   TEXT NOT NULL,
            added_at        TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (document_id, collection_id),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
            FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
        );

        -- ================================================================
        -- Tags.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS tags (
            id              TEXT PRIMARY KEY NOT NULL,
            name            TEXT NOT NULL UNIQUE,
            color           TEXT NOT NULL DEFAULT '#6366f1',
            created_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS document_tags (
            document_id     TEXT NOT NULL,
            tag_id          TEXT NOT NULL,
            PRIMARY KEY (document_id, tag_id),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
            FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
        );

        -- ================================================================
        -- Annotations — highlights drawn over the PDF.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS annotations (
            id              TEXT PRIMARY KEY NOT NULL,
            document_id     TEXT NOT NULL,
            page_number     INTEGER NOT NULL,
            annotation_type TEXT NOT NULL DEFAULT 'highlight',
            content         TEXT NOT NULL DEFAULT '',
            color           TEXT NOT NULL DEFAULT '#facc15',
            selected_text   TEXT NOT NULL DEFAULT '',
            rects_json      TEXT NOT NULL DEFAULT '[]',
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_annotations_document ON annotations(document_id);
        CREATE INDEX IF NOT EXISTS idx_annotations_page ON annotations(document_id, page_number);

        -- ================================================================
        -- Bookmarks — named page locations within a document.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS bookmarks (
            id              TEXT PRIMARY KEY NOT NULL,
            document_id     TEXT NOT NULL,
            page_number     INTEGER NOT NULL,
            title           TEXT NOT NULL DEFAULT '',
            color           TEXT NOT NULL DEFAULT '#6366f1',
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_bookmarks_document ON bookmarks(document_id);

        -- ================================================================
        -- Reading progress — tracks per-document read position.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS reading_progress (
            id              TEXT PRIMARY KEY NOT NULL,
            document_id     TEXT NOT NULL UNIQUE,
            current_page    INTEGER NOT NULL DEFAULT 1,
            total_pages     INTEGER NOT NULL DEFAULT 0,
            scroll_position REAL NOT NULL DEFAULT 0.0,
            zoom_level      REAL NOT NULL DEFAULT 1.0,
            view_mode       TEXT NOT NULL DEFAULT 'single',
            updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );

        -- ================================================================
        -- Dictionary history.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS dictionary_history (
            id              TEXT PRIMARY KEY NOT NULL,
            word            TEXT NOT NULL,
            definition      TEXT NOT NULL DEFAULT '',
            source          TEXT NOT NULL DEFAULT '',
            document_id     TEXT,
            page_number     INTEGER,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
        );

        CREATE INDEX IF NOT EXISTS idx_dict_word ON dictionary_history(word);

        -- ================================================================
        -- Flashcards.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS flashcards (
            id              TEXT PRIMARY KEY NOT NULL,
            front           TEXT NOT NULL,
            back            TEXT NOT NULL,
            document_id     TEXT,
            page_number     INTEGER,
            ease_factor     REAL NOT NULL DEFAULT 2.5,
            interval_days   INTEGER NOT NULL DEFAULT 0,
            repetitions     INTEGER NOT NULL DEFAULT 0,
            next_review     TEXT,
            created_at      TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
        );

        -- ================================================================
        -- Settings — key-value store for app preferences.
        -- ================================================================
        CREATE TABLE IF NOT EXISTS settings (
            key             TEXT PRIMARY KEY NOT NULL,
            value           TEXT NOT NULL,
            updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- ================================================================
        -- FTS5 full-text search index for document content.
        -- ================================================================
        CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(
            document_id,
            page_number,
            content,
            tokenize='porter unicode61'
        );

        -- ================================================================
        -- FTS5 index for annotations text.
        -- ================================================================
        CREATE VIRTUAL TABLE IF NOT EXISTS annotation_search USING fts5(
            annotation_id,
            document_id,
            content,
            selected_text,
            tokenize='porter unicode61'
        );
        ",
    )?;

    Ok(())
}

/// Migration v3 — bookmarks become a real feature.
///
/// The v1 schema had a bookmarks table with a page and a title and nothing
/// else. Everything the blueprint asks of a bookmark needed a column that was
/// not there:
///
/// - `kind` — a bookmark the reader chose and the position the app keeps for
///   them are the same kind of thing, a place in the document, and one
///   discriminator is cheaper than a second table.
/// - `note` — a bookmark with a note (feature 513).
/// - `folder_id` — folders (feature 510). `ON DELETE SET NULL` because
///   deleting a folder should file its bookmarks, not destroy them.
/// - `y_offset` — where on the page the bookmark sits, as a fraction, so it
///   survives a zoom exactly as the annotation rectangles do.
/// - `bookmark_history` — the trail of pages the reader has been on
///   (feature 517), which is a different thing from a place they chose to keep.
fn migrate_v3(conn: &Connection) -> AppResult<()> {
    // The tables first. ookmarks.folder_id points at ookmark_folders, and
    // a foreign key is only checked against a table that exists when a row is
    // written, so the referenced table has to be in place before the column
    // that names it.
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS bookmark_folders (
            id          TEXT PRIMARY KEY NOT NULL,
            document_id TEXT NOT NULL,
            name        TEXT NOT NULL,
            color       TEXT NOT NULL DEFAULT '#6366f1',
            parent_id   TEXT,
            created_at  TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE,
            FOREIGN KEY (parent_id) REFERENCES bookmark_folders(id) ON DELETE SET NULL
        );

        CREATE INDEX IF NOT EXISTS idx_bookmark_folders_document
            ON bookmark_folders(document_id, name);

        -- The trail of pages the reader has been on, one row per page, with
        -- the first and last time they were there. A page is visited many
        -- times; a bookmark is a place, and the two are not the same row.
        CREATE TABLE IF NOT EXISTS bookmark_history (
            document_id TEXT NOT NULL,
            page_number INTEGER NOT NULL,
            first_seen  TEXT NOT NULL DEFAULT (datetime('now')),
            last_seen   TEXT NOT NULL DEFAULT (datetime('now')),
            visits      INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (document_id, page_number),
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_bookmark_history_seen
            ON bookmark_history(document_id, last_seen);
        ",
    )?;

    add_column_if_missing(conn, "bookmarks", "kind", "TEXT NOT NULL DEFAULT 'named'")?;
    add_column_if_missing(conn, "bookmarks", "note", "TEXT NOT NULL DEFAULT ''")?;
    add_column_if_missing(
        conn,
        "bookmarks",
        "folder_id",
        "TEXT REFERENCES bookmark_folders(id) ON DELETE SET NULL",
    )?;
    add_column_if_missing(conn, "bookmarks", "y_offset", "REAL NOT NULL DEFAULT 0.0")?;
    add_column_if_missing(conn, "bookmarks", "updated_at", "TEXT NOT NULL DEFAULT ''")?;

    Ok(())
}

/// Migration v4 — the reader's queries outlive the session.
///
/// Two tables, both about the searches a reader runs rather than the results:
///
/// - `saved_searches` — a query the reader named (feature 555). The whole
///   [`SearchDefinition`](crate::database::models::SearchDefinition) is stored
///   as one JSON column rather than as a `scope_kind` / `document_id` / `page`
///   triple. Those three columns can express states the type cannot — a page
///   with no document, a document with no scope — and a saved search that
///   reopens at the wrong place is exactly that bug arriving late.
/// - `search_history` — recent queries, most recent first (feature 556). The
///   history is *deduplicated*: `query_key` holds the case-folded query and is
///   unique, so re-running a search bumps the row that is already there instead
///   of adding a second copy of the same question.
///
/// `sequence` is a monotonic counter rather than relying on `last_run_at`. Two
/// runs inside the same clock second are ordinary — a reader pressing Enter
/// twice — and ordering ties by timestamp would then return the older row
/// first, which is precisely the bug this column exists to prevent.
fn migrate_v4(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS saved_searches (
            id          TEXT PRIMARY KEY NOT NULL,
            name        TEXT NOT NULL,
            definition  TEXT NOT NULL,
            created_at  TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- One search per name. A second save under a name already in use is
        -- refused rather than shadowing the first, so a saved search the reader
        -- knows by name always refers to one query.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_searches_name
            ON saved_searches(name);

        CREATE TABLE IF NOT EXISTS search_history (
            id           TEXT PRIMARY KEY NOT NULL,
            query        TEXT NOT NULL,
            query_key    TEXT NOT NULL,
            scope        TEXT NOT NULL DEFAULT '{\"kind\":\"library\"}',
            created_at   TEXT NOT NULL DEFAULT (datetime('now')),
            last_run_at  TEXT NOT NULL DEFAULT (datetime('now')),
            run_count    INTEGER NOT NULL DEFAULT 1,
            sequence     INTEGER NOT NULL DEFAULT 0
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_search_history_query_key
            ON search_history(query_key);

        CREATE INDEX IF NOT EXISTS idx_search_history_sequence
            ON search_history(sequence);
        ",
    )?;

    // The tables above are new, so the columns come with them. Probing first
    // costs nothing and keeps a partially-applied v4 from being unfixable:
    // `CREATE TABLE IF NOT EXISTS` will not add a missing column on re-run.
    add_column_if_missing(
        conn,
        "search_history",
        "query_key",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "search_history",
        "scope",
        "TEXT NOT NULL DEFAULT '{\"kind\":\"library\"}'",
    )?;
    add_column_if_missing(
        conn,
        "search_history",
        "run_count",
        "INTEGER NOT NULL DEFAULT 1",
    )?;
    add_column_if_missing(
        conn,
        "search_history",
        "sequence",
        "INTEGER NOT NULL DEFAULT 0",
    )?;

    Ok(())
}

/// Migration v5 — the audio chunk cache for read-aloud (features 279, 280).
///
/// One row per synthesised sentence, holding the PCM alongside the identity of
/// the utterance that produced it. Three decisions are load-bearing:
///
/// - The **identity is composite and stored as columns**, not only as a string
///   key: `(document_id, page_number, utterance_index, voice)` is what a cache
///   hit has to match, and expressing it as a `UNIQUE` constraint means a stale
///   row for the same sentence under a different voice cannot silently shadow a
///   fresh one. A `PRIMARY KEY` on a concatenated string would make that
///   mistake possible.
/// - **`text_hash` is stored, not implied.** Sentence *n* on page *n* is not
///   the same sentence twice: the reader may have re-flowed the text, the PDF
///   may have been replaced, and the segmentation itself may change. A hit is
///   only a hit when the text that produced the audio is byte-identical, so the
///   hash travels with the row and [`crate::tts::cache`] refuses a mismatch.
/// - **`last_used_at` exists because the cap is an LRU.** Eviction order is the
///   whole point of the table's remaining columns, and `use_count` is kept next
///   to it so a reader can see what was actually being re-read. Ties are broken
///   by `id` rather than left to SQLite's whim, because a non-deterministic
///   eviction order cannot be pinned by a test.
///
/// The BLOB is bounded by the code that reads it, not by this schema:
/// [`crate::tts::cache::eviction_plan`] decides what to drop. Storing the cap as
/// a column would let a stale limit outlive the code that reads it.
fn migrate_v5(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS audio_chunks (
            id               TEXT PRIMARY KEY NOT NULL,
            document_id      TEXT NOT NULL,
            page_number      INTEGER NOT NULL,
            utterance_index  INTEGER NOT NULL,
            voice            TEXT NOT NULL DEFAULT 'af_heart',
            text_hash        TEXT NOT NULL DEFAULT '',
            sample_rate      INTEGER NOT NULL DEFAULT 24000,
            channels         INTEGER NOT NULL DEFAULT 1,
            sample_count     INTEGER NOT NULL DEFAULT 0,
            duration_ms      INTEGER NOT NULL DEFAULT 0,
            byte_size        INTEGER NOT NULL DEFAULT 0,
            audio            BLOB NOT NULL,
            created_at       TEXT NOT NULL DEFAULT (datetime('now')),
            last_used_at     TEXT NOT NULL DEFAULT (datetime('now')),
            use_count        INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_audio_chunks_identity
            ON audio_chunks(document_id, page_number, utterance_index, voice);

        CREATE INDEX IF NOT EXISTS idx_audio_chunks_lru
            ON audio_chunks(last_used_at, id);

        CREATE INDEX IF NOT EXISTS idx_audio_chunks_document
            ON audio_chunks(document_id);
        ",
    )?;

    // The table is new, so its columns come with it. Probing first costs
    // nothing and keeps a partially-applied v5 from being unfixable, for the same
    // reason the v4 columns are probed.
    for (column, definition) in [
        ("voice", "TEXT NOT NULL DEFAULT 'af_heart'"),
        ("text_hash", "TEXT NOT NULL DEFAULT ''"),
        ("sample_rate", "INTEGER NOT NULL DEFAULT 24000"),
        ("channels", "INTEGER NOT NULL DEFAULT 1"),
        ("sample_count", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_ms", "INTEGER NOT NULL DEFAULT 0"),
        ("byte_size", "INTEGER NOT NULL DEFAULT 0"),
        ("use_count", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        add_column_if_missing(conn, "audio_chunks", column, definition)?;
    }

    Ok(())
}

/// Migration v6 — the offline dictionary (features 361–382, 391–399).
///
/// Four tables, split along the grain of the data rather than along what a
/// screen needs. The decisions worth stating:
///
/// - **An entry is a headword plus a part of speech, not a headword.** WordNet
///   gives `bank` five separate nouns and two verbs with unrelated senses.
///   Collapsing them into one row would number the senses 1–7 across both parts
///   of speech and render "noun" seven times per definition list. The primary
///   key is therefore `(pack_id, lemma, pos, homograph)`, not the headword.
/// - **`homograph` is a disambiguator, not an ordering.** Two entries can share a
///   lemma *and* a part of speech (the two `present` nouns in the same sense
///   group). The pack supplies the index; the database does not assign it,
///   because a value derived from insertion order would renumber itself the
///   moment a pack is reinstalled and every saved citation of "sense 2" would
///   point somewhere else.
/// - **Senses are rows, not a JSON column.** The UI renders them as an ordered
///   list, the thesaurus walks them, and a Wiktionary extract arrives as one
///   sense per line. A blob would need re-parsing in Rust and again in
///   TypeScript, and there is no query that a `sense_index` column would make
///   slow.
/// - **Multi-valued relations are newline-separated text.** Synonyms, examples
///   and labels are read whole and written whole; nothing joins across them. A
///   join table would buy nothing and cost a migration every time a pack gains
///   a relation kind.
/// - **Saved words are indexed by lemma, not headword.** "Looked" and "look"
///   must collapse to one saved word, or a reader who saves both ends up with
///   two cards for the same vocabulary item.
fn migrate_v6(conn: &Connection) -> AppResult<()> {
    // `migrate_v1` created a `dictionary_history` table (word, definition,
    // source, document_id) for a dictionary feature that was never built. No
    // service, command or screen ever read or wrote it, so it holds nothing
    // anyone could lose. It is dropped rather than migrated because the table it
    // describes and the table below are two answers to one question, and
    // keeping both means every future reader has to work out which one is live.
    //
    // This is safe *because* the table was never written to, not because tables
    // are generally safe to drop. Any later revision of this line must earn its
    // own argument.
    conn.execute_batch(
        "
        DROP INDEX IF EXISTS idx_dict_word;
        DROP TABLE IF EXISTS dictionary_history;
        ",
    )?;

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS dictionary_packs (
            id           TEXT PRIMARY KEY NOT NULL,
            language     TEXT NOT NULL,
            name         TEXT NOT NULL,
            kind         TEXT NOT NULL DEFAULT 'wordnet',
            version      TEXT NOT NULL DEFAULT '',
            entry_count  INTEGER NOT NULL DEFAULT 0,
            installed_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS dictionary_entries (
            id             TEXT PRIMARY KEY NOT NULL,
            pack_id        TEXT NOT NULL,
            headword       TEXT NOT NULL,
            lemma          TEXT NOT NULL,
            pos            TEXT NOT NULL DEFAULT '',
            ipa            TEXT NOT NULL DEFAULT '',
            phonetic       TEXT NOT NULL DEFAULT '',
            audio_key      TEXT NOT NULL DEFAULT '',
            syllables      INTEGER NOT NULL DEFAULT 0,
            stress_index   INTEGER NOT NULL DEFAULT 0,
            frequency_rank INTEGER NOT NULL DEFAULT 0,
            homograph      INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (pack_id) REFERENCES dictionary_packs(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_dict_entries_identity
            ON dictionary_entries(pack_id, lemma, pos, homograph);
        CREATE INDEX IF NOT EXISTS idx_dict_entries_lemma
            ON dictionary_entries(lemma);

        CREATE TABLE IF NOT EXISTS dictionary_senses (
            id          TEXT PRIMARY KEY NOT NULL,
            entry_id    TEXT NOT NULL,
            sense_index INTEGER NOT NULL,
            pos         TEXT NOT NULL DEFAULT '',
            gloss       TEXT NOT NULL DEFAULT '',
            examples    TEXT NOT NULL DEFAULT '',
            synonyms    TEXT NOT NULL DEFAULT '',
            antonyms    TEXT NOT NULL DEFAULT '',
            hypernyms   TEXT NOT NULL DEFAULT '',
            hyponyms    TEXT NOT NULL DEFAULT '',
            labels      TEXT NOT NULL DEFAULT '',
            etymology   TEXT NOT NULL DEFAULT '',
            FOREIGN KEY (entry_id) REFERENCES dictionary_entries(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_dict_senses_identity
            ON dictionary_senses(entry_id, sense_index);

        CREATE TABLE IF NOT EXISTS saved_words (
            id           TEXT PRIMARY KEY NOT NULL,
            headword     TEXT NOT NULL,
            lemma        TEXT NOT NULL,
            language     TEXT NOT NULL DEFAULT 'en',
            context      TEXT NOT NULL DEFAULT '',
            document_id  TEXT NOT NULL DEFAULT '',
            page_number  INTEGER NOT NULL DEFAULT 0,
            note         TEXT NOT NULL DEFAULT '',
            starred      INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL DEFAULT (datetime('now')),
            last_reviewed_at TEXT
        );

        -- One saved word per lemma, per language, per place it was met. A
        -- document_id that is a nullable TEXT would make this index a no-op,
        -- because SQLite treats NULLs as distinct in a UNIQUE constraint and a
        -- word saved twice from nowhere in particular would land twice.
        CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_words_identity
            ON saved_words(lemma, language, document_id, page_number);
        CREATE INDEX IF NOT EXISTS idx_saved_words_recent
            ON saved_words(created_at, id);

        CREATE TABLE IF NOT EXISTS dictionary_history (
            id           TEXT PRIMARY KEY NOT NULL,
            headword     TEXT NOT NULL,
            found        INTEGER NOT NULL DEFAULT 0,
            looked_up_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_dict_history_recent
            ON dictionary_history(looked_up_at, id);
        ",
    )?;

    // Same reasoning as v4 and v5: a partially-applied v6 must not be fatal.
    for (table, column, definition) in [
        ("dictionary_entries", "phonetic", "TEXT NOT NULL DEFAULT ''"),
        (
            "dictionary_entries",
            "audio_key",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "dictionary_entries",
            "syllables",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "dictionary_entries",
            "stress_index",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "dictionary_entries",
            "frequency_rank",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "dictionary_entries",
            "homograph",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        ("dictionary_senses", "etymology", "TEXT NOT NULL DEFAULT ''"),
        ("dictionary_senses", "labels", "TEXT NOT NULL DEFAULT ''"),
        ("saved_words", "starred", "INTEGER NOT NULL DEFAULT 0"),
        ("saved_words", "note", "TEXT NOT NULL DEFAULT ''"),
        ("saved_words", "last_reviewed_at", "TEXT"),
        ("dictionary_history", "found", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        add_column_if_missing(conn, table, column, definition)?;
    }

    Ok(())
}

/// Migration v7 — decks, cards and the spaced-repetition log (features 413–432,
/// 761, 762).
///
/// - **The SM-2 state lives on the card row**, not in the review log. Every
///   review must read the state to compute the next interval, so a card whose
///   state required a join would be read on every keystroke of a review session.
///   The log keeps the history a learner needs to see ("this went from known to
///   unknown four times"), which is the opposite access pattern.
/// - **`due_at` is an ISO-8601 instant, not a day count.** An interval is a
///   duration the scheduler adds to *now*; storing the deadline directly means
///   the review list is one indexed range scan and needs no arithmetic at read
///   time.
/// - **`ease` is clamped to 1.3 by the service, not by a CHECK constraint.**
///   SM-2's floor is a scheduling rule that changes when the algorithm is
///   retuned, and baking it into the schema would make that retune a migration.
fn migrate_v7(conn: &Connection) -> AppResult<()> {
    // Same argument as the `dictionary_history` drop in v6: `migrate_v1` created
    // a `flashcards` table for a feature that was never built, with a flat
    // front/back shape and no deck to belong to. Nothing ever wrote to it.
    conn.execute_batch("DROP TABLE IF EXISTS flashcards;")?;

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS decks (
            id         TEXT PRIMARY KEY NOT NULL,
            name       TEXT NOT NULL,
            source     TEXT NOT NULL DEFAULT 'manual',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS cards (
            id           TEXT PRIMARY KEY NOT NULL,
            deck_id      TEXT NOT NULL,
            saved_word_id TEXT NOT NULL DEFAULT '',
            front        TEXT NOT NULL,
            back         TEXT NOT NULL DEFAULT '',
            kind         TEXT NOT NULL DEFAULT 'basic',
            audio_key    TEXT NOT NULL DEFAULT '',
            image_ref    TEXT NOT NULL DEFAULT '',
            tags         TEXT NOT NULL DEFAULT '',
            ease         REAL NOT NULL DEFAULT 2.5,
            interval_days REAL NOT NULL DEFAULT 0,
            repetitions  INTEGER NOT NULL DEFAULT 0,
            lapses       INTEGER NOT NULL DEFAULT 0,
            due_at       TEXT NOT NULL DEFAULT (datetime('now')),
            last_reviewed_at TEXT,
            suspended    INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (deck_id) REFERENCES decks(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_cards_due ON cards(suspended, due_at);
        CREATE INDEX IF NOT EXISTS idx_cards_deck ON cards(deck_id);

        CREATE TABLE IF NOT EXISTS card_reviews (
            id             TEXT PRIMARY KEY NOT NULL,
            card_id        TEXT NOT NULL,
            grade          INTEGER NOT NULL,
            reviewed_at    TEXT NOT NULL DEFAULT (datetime('now')),
            ease_after     REAL NOT NULL,
            interval_after REAL NOT NULL,
            FOREIGN KEY (card_id) REFERENCES cards(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_card_reviews_card
            ON card_reviews(card_id, reviewed_at);
        ",
    )?;

    for (table, column, definition) in [
        ("cards", "kind", "TEXT NOT NULL DEFAULT 'basic'"),
        ("cards", "audio_key", "TEXT NOT NULL DEFAULT ''"),
        ("cards", "image_ref", "TEXT NOT NULL DEFAULT ''"),
        ("cards", "tags", "TEXT NOT NULL DEFAULT ''"),
        ("cards", "lapses", "INTEGER NOT NULL DEFAULT 0"),
        ("cards", "suspended", "INTEGER NOT NULL DEFAULT 0"),
        ("cards", "last_reviewed_at", "TEXT"),
        ("cards", "saved_word_id", "TEXT NOT NULL DEFAULT ''"),
        ("decks", "source", "TEXT NOT NULL DEFAULT 'manual'"),
    ] {
        add_column_if_missing(conn, table, column, definition)?;
    }

    Ok(())
}

/// Migration v8 — notes become a real subsystem.
///
/// The reader had highlights and bookmarks, which are *about a document*, and
/// nothing that was *about the reader's own thinking*. These tables are that
/// missing half.
///
/// Two shapes carry the design.
///
/// - **A note is a row, not a file.** One table, one row per note, so the
///   "notes" list, the "notes for this document" list and the search index all
///   read the same place. `document_id` is nullable and carries no foreign key:
///   deleting a PDF must not delete the reader's notes about it, because the
///   note is the durable thing and the PDF is the disposable one.
/// - **A wiki-link is a row, not a string.** `note_links` holds the resolved
///   links between notes, so "which notes link here" is an indexed lookup
///   rather than a scan of every body for `[[`. The body keeps the `[[...]]`
///   text because that is what the reader typed; the table is the derived
///   index, rebuilt whenever a body changes.
fn migrate_v8(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS notes (
            id          TEXT PRIMARY KEY NOT NULL,
            title       TEXT NOT NULL DEFAULT '',
            body        TEXT NOT NULL DEFAULT '',
            document_id TEXT,
            page_number INTEGER,
            template    TEXT NOT NULL DEFAULT '',
            pinned      INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);
        CREATE INDEX IF NOT EXISTS idx_notes_document ON notes(document_id);
        CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned);

        CREATE TABLE IF NOT EXISTS note_links (
            source_id    TEXT NOT NULL,
            target_title TEXT NOT NULL,
            PRIMARY KEY (source_id, target_title),
            FOREIGN KEY (source_id) REFERENCES notes(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_title);
        ",
    )?;

    Ok(())
}

/// Migration v9 — the study suite records what a session achieved.
///
/// `cards` and `card_reviews` (v7) already answer "how is this card doing".
/// They cannot answer "how much did I study today" or "am I keeping a streak",
/// because a review is an event and a session is a *period of work*. Those are
/// different facts and they need different rows.
///
/// - **`study_sessions` is a period, not a review.** One row per sitting, with
///   its own start, end and totals. The dashboard's streak and goal queries
///   read it and never touch `card_reviews`, so a session the reader abandoned
///   still counts the cards they did review.
/// - **A goal is a row, not a setting.** `study_goals` stores a period and two
///   targets, so "twenty cards a day" and "fifteen minutes a day" are the same
///   kind of thing and can both exist at once.
fn migrate_v9(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS study_sessions (
            id               TEXT PRIMARY KEY NOT NULL,
            deck_id          TEXT,
            started_at       TEXT NOT NULL DEFAULT (datetime('now')),
            ended_at         TEXT,
            cards_reviewed   INTEGER NOT NULL DEFAULT 0,
            correct          INTEGER NOT NULL DEFAULT 0,
            duration_seconds INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_study_sessions_started ON study_sessions(started_at);

        CREATE TABLE IF NOT EXISTS study_goals (
            id            TEXT PRIMARY KEY NOT NULL,
            period        TEXT NOT NULL DEFAULT 'daily',
            target_cards  INTEGER NOT NULL DEFAULT 0,
            target_minutes INTEGER NOT NULL DEFAULT 0,
            created_at    TEXT NOT NULL DEFAULT (datetime('now'))
        );
        ",
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn test_migration_v1_runs_idempotently() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();

        // Run twice — should not error.
        run_all(&conn).unwrap();
        run_all(&conn).unwrap();

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_all_tables_exist() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        let tables = vec![
            "documents",
            "collections",
            "document_collections",
            "tags",
            "document_tags",
            "annotations",
            "annotation_tags",
            "bookmarks",
            "reading_progress",
            "dictionary_packs",
            "dictionary_entries",
            "dictionary_senses",
            "dictionary_history",
            "saved_words",
            "decks",
            "cards",
            "card_reviews",
            "settings",
            "saved_searches",
            "search_history",
        ];

        for table in tables {
            let count: i32 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "Table '{}' should exist", table);
        }
    }

    #[test]
    fn test_fts5_tables_exist() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        // FTS5 tables show up in sqlite_master as type='table'
        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='search_index'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);

        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='annotation_search'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    // ── v2 ───────────────────────────────────────────────────────────────

    #[test]
    fn test_v2_adds_rotation_and_deleted_at() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        let columns: Vec<String> = conn
            .prepare("PRAGMA table_info(annotations)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(Result::unwrap)
            .collect();

        assert!(columns.contains(&"rotation".to_string()));
        assert!(columns.contains(&"deleted_at".to_string()));
    }

    #[test]
    fn test_v2_creates_annotation_tags() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='annotation_tags'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_v2_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        // Re-pinning the version and re-running must not raise
        // "duplicate column name" — `add_column_if_missing` is the guard.
        conn.pragma_update(None, "user_version", 1).unwrap();
        run_all(&conn).unwrap();

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    // -- v3 -----------------------------------------------------------------

    #[test]
    fn test_v3_adds_the_bookmark_columns() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        let columns: Vec<String> = conn
            .prepare("PRAGMA table_info(bookmarks)")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(Result::unwrap)
            .collect();

        for expected in ["kind", "note", "folder_id", "y_offset"] {
            assert!(
                columns.contains(&expected.to_string()),
                "bookmarks.{expected} is missing"
            );
        }
    }

    #[test]
    fn test_v3_creates_the_folder_and_history_tables() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        for table in ["bookmark_folders", "bookmark_history"] {
            let count: i32 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                    [table],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "table {table} should exist");
        }
    }

    #[test]
    fn test_v3_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.pragma_update(None, "user_version", 2).unwrap();
        run_all(&conn).unwrap();

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_an_existing_bookmark_keeps_its_title_after_the_upgrade() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        migrate_v1(&conn).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, document_id, page_number, title) \
             VALUES ('b1', 'd1', 12, 'Chapter three')",
            [],
        )
        .unwrap();

        run_all(&conn).unwrap();

        let (title, kind, note, offset): (String, String, String, f64) = conn
            .query_row(
                "SELECT title, kind, note, y_offset FROM bookmarks WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();

        assert_eq!(title, "Chapter three");
        // The new columns take their defaults, so an old bookmark reads as a
        // named bookmark with no note at the top of its page.
        assert_eq!(kind, "named");
        assert_eq!(note, "");
        assert_eq!(offset, 0.0);
    }

    #[test]
    fn test_deleting_a_folder_files_its_bookmarks_rather_than_destroying_them() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmark_folders (id, document_id, name) VALUES ('f1', 'd1', 'Part one')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, document_id, page_number, folder_id) \
             VALUES ('b1', 'd1', 5, 'f1')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM bookmark_folders WHERE id = 'f1'", [])
            .unwrap();

        let folder: Option<String> = conn
            .query_row("SELECT folder_id FROM bookmarks WHERE id = 'b1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(folder, None);

        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM bookmarks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 1, "the bookmark itself must survive");
    }

    #[test]
    fn test_annotation_tags_cascade_on_annotation_delete() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/t.pdf', 'h')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, page_number) VALUES ('a1', 'd1', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO annotation_tags (annotation_id, tag) VALUES ('a1', 'exam')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM annotations WHERE id = 'a1'", [])
            .unwrap();

        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM annotation_tags", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "tags must not outlive their annotation");
    }

    // -- v4 -----------------------------------------------------------------

    fn table_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
            [name],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
            == 1
    }

    #[test]
    fn test_v4_creates_the_search_tables() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        for table in ["saved_searches", "search_history"] {
            assert!(table_exists(&conn, table), "table {table} should exist");
        }
    }

    #[test]
    fn test_v4_is_idempotent_when_re_run_from_scratch() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();

        run_all(&conn).unwrap();
        // Data written by the first pass must survive the second, and the second
        // pass must not raise on any index or constraint.
        conn.execute(
            "INSERT INTO saved_searches (id, name, definition) VALUES ('s1', 'Physics', '{}')",
            [],
        )
        .unwrap();

        run_all(&conn).unwrap();

        let saved: i64 = conn
            .query_row("SELECT COUNT(*) FROM saved_searches", [], |r| r.get(0))
            .unwrap();
        assert_eq!(saved, 1, "a re-run must not drop or duplicate rows");

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_v4_opens_a_database_that_was_marked_a_version_below_it() {
        // A database written by a newer build and copied backwards, or a test
        // that seeds `user_version` by hand. It must still open.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.pragma_update(None, "user_version", 3).unwrap();
        run_all(&conn).unwrap();

        assert!(table_exists(&conn, "saved_searches"));
        assert!(table_exists(&conn, "search_history"));

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_a_saved_search_name_is_unique() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO saved_searches (id, name, definition) VALUES ('s1', 'Physics', '{}')",
            [],
        )
        .unwrap();

        let second = conn.execute(
            "INSERT INTO saved_searches (id, name, definition) VALUES ('s2', 'Physics', '{}')",
            [],
        );

        assert!(second.is_err(), "two saved searches cannot share a name");
    }

    #[test]
    fn test_the_same_query_cannot_appear_twice_in_the_history() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO search_history (id, query, query_key, sequence) \
             VALUES ('h1', 'Dune', 'dune', 1)",
            [],
        )
        .unwrap();

        let again = conn.execute(
            "INSERT INTO search_history (id, query, query_key, sequence) \
             VALUES ('h2', 'dune', 'dune', 2)",
            [],
        );

        assert!(
            again.is_err(),
            "the case-folded query key must be unique, so re-running a search \
             updates the existing row rather than adding one"
        );
    }

    #[test]
    fn test_a_saved_search_from_before_v4_is_still_readable() {
        // The upgrade path for a reader who has never saved a search: nothing
        // to migrate, but the table must be there and empty.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        migrate_v1(&conn).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();

        run_all(&conn).unwrap();

        let saved: i64 = conn
            .query_row("SELECT COUNT(*) FROM saved_searches", [], |r| r.get(0))
            .unwrap();
        assert_eq!(saved, 0);
    }

    // -- v5 -----------------------------------------------------------------

    #[test]
    fn test_v5_creates_the_audio_chunk_table() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        assert!(
            table_exists(&conn, "audio_chunks"),
            "the audio chunk cache needs somewhere to live"
        );
    }

    #[test]
    fn test_v5_is_idempotent_and_keeps_cached_audio() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_chunks (id, document_id, page_number, utterance_index, \
             sample_rate, byte_size, audio) \
             VALUES ('d1:1:0:af_heart', 'd1', 1, 0, 24000, 4, x'01020304')",
            [],
        )
        .unwrap();

        run_all(&conn).unwrap();
        run_all(&conn).unwrap();

        let (rows, rate, bytes, blob): (i64, i64, i64, Vec<u8>) = conn
            .query_row(
                "SELECT COUNT(*), sample_rate, byte_size, audio FROM audio_chunks",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(rows, 1, "a re-run must not duplicate cached audio");
        assert_eq!(rate, 24000, "a re-run must not reset the sample rate");
        assert_eq!(bytes, 4, "a re-run must not reset the recorded size");
        assert_eq!(blob, vec![1, 2, 3, 4], "the cached samples must survive");

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_v5_opens_a_database_marked_below_it() {
        // A database written by a newer build and copied backwards, or a test
        // that seeds `user_version` by hand. It must still open.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.pragma_update(None, "user_version", 3).unwrap();
        run_all(&conn).unwrap();

        assert!(table_exists(&conn, "audio_chunks"));

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_the_same_sentence_under_two_voices_is_two_rows() {
        // The identity is (document, page, index, voice). Collapsing on the
        // first three would let one voice's audio be served for another.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();

        for (id, voice) in [("a", "af_heart"), ("b", "af_bella")] {
            conn.execute(
                "INSERT INTO audio_chunks (id, document_id, page_number, utterance_index, voice, audio) \
                 VALUES (?1, 'd1', 1, 0, ?2, x'00')",
                rusqlite::params![id, voice],
            )
            .unwrap();
        }

        // The same voice at the same place is refused rather than shadowed.
        let clash = conn.execute(
            "INSERT INTO audio_chunks (id, document_id, page_number, utterance_index, voice, audio) \
             VALUES ('c', 'd1', 1, 0, 'af_heart', x'00')",
            [],
        );
        assert!(clash.is_err(), "one sentence has one audio per voice");
    }

    #[test]
    fn test_v12_separates_audio_chunks_by_engine_and_speed() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();

        for (id, engine, speed_step) in [
            ("k20", "kokoro-82m", 20),
            ("p20", "paradee-8m", 20),
            ("p30", "paradee-8m", 30),
        ] {
            conn.execute(
                "INSERT INTO audio_chunks \
                 (id, document_id, page_number, utterance_index, voice, engine, speed_step, audio) \
                 VALUES (?1, 'd1', 1, 0, 'af_heart', ?2, ?3, x'00')",
                rusqlite::params![id, engine, speed_step],
            )
            .unwrap();
        }

        let clash = conn.execute(
            "INSERT INTO audio_chunks \
             (id, document_id, page_number, utterance_index, voice, engine, speed_step, audio) \
             VALUES ('dup', 'd1', 1, 0, 'af_heart', 'paradee-8m', 20, x'00')",
            [],
        );
        assert!(clash.is_err(), "duplicate engine+speed_step must fail");
    }

    #[test]
    fn test_deleting_a_document_discards_its_cached_audio() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO audio_chunks (id, document_id, page_number, utterance_index, audio) \
             VALUES ('k', 'd1', 1, 0, x'00')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM documents WHERE id = 'd1'", [])
            .unwrap();

        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM audio_chunks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0, "cached audio must not outlive its document");
    }

    #[test]
    fn test_v6_keeps_the_two_homographic_nouns_apart() {
        // "present" is a noun and a participle with unrelated senses. One row per
        // part of speech, or the sense numbering runs 1..N across both and the
        // definition list renders the wrong label on most entries.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO dictionary_packs (id, language, name) VALUES ('p', 'en', 'Test')",
            [],
        )
        .unwrap();

        for (id, pos) in [("n", "noun"), ("v", "verb")] {
            conn.execute(
                "INSERT INTO dictionary_entries (id, pack_id, headword, lemma, pos) \
                 VALUES (?1, 'p', 'present', 'present', ?2)",
                rusqlite::params![id, pos],
            )
            .unwrap();
        }

        // The same lemma and part of speech is a different headword, and the
        // pack-supplied disambiguator is what separates them.
        conn.execute(
            "INSERT INTO dictionary_entries (id, pack_id, headword, lemma, pos, homograph) \
             VALUES ('n2', 'p', 'present', 'present', 'noun', 1)",
            [],
        )
        .unwrap();

        let clash = conn.execute(
            "INSERT INTO dictionary_entries (id, pack_id, headword, lemma, pos, homograph) \
             VALUES ('n3', 'p', 'present', 'present', 'noun', 1)",
            [],
        );
        assert!(clash.is_err(), "one pack holds each part of speech once");

        let rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM dictionary_entries WHERE lemma = 'present'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(rows, 3);
    }

    #[test]
    fn test_v6_removing_a_pack_takes_its_entries_and_senses_with_it() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO dictionary_packs (id, language, name) VALUES ('p', 'en', 'Test')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO dictionary_entries (id, pack_id, headword, lemma) \
             VALUES ('e', 'p', 'bank', 'bank')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO dictionary_senses (id, entry_id, sense_index, gloss) \
             VALUES ('s', 'e', 1, 'a financial institution')",
            [],
        )
        .unwrap();

        conn.execute("DELETE FROM dictionary_packs WHERE id = 'p'", [])
            .unwrap();

        for table in ["dictionary_entries", "dictionary_senses"] {
            let left: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(left, 0, "{table} must not outlive the pack that owns it");
        }
    }

    #[test]
    fn test_v6_saves_one_word_per_lemma_and_place() {
        // A nullable document_id would make this UNIQUE index a no-op, because
        // SQLite treats NULLs as distinct. Then a word saved twice with nothing
        // selected lands twice and the learner gets two cards for one word.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO saved_words (id, headword, lemma) VALUES ('a', 'Looked', 'look')",
            [],
        )
        .unwrap();

        // Same lemma, different spelling: one word, not two.
        let again = conn.execute(
            "INSERT INTO saved_words (id, headword, lemma) VALUES ('b', 'look', 'look')",
            [],
        );
        assert!(again.is_err(), "one lemma is one saved word in one place");

        // A different place is a different word.
        conn.execute(
            "INSERT INTO saved_words (id, headword, lemma, document_id, page_number) \
             VALUES ('c', 'look', 'look', 'doc1', 12)",
            [],
        )
        .unwrap();

        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM saved_words", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 2);
    }

    #[test]
    fn test_v7_deleting_a_deck_discards_its_cards_and_reviews() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute("INSERT INTO decks (id, name) VALUES ('k', 'English')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO cards (id, deck_id, front) VALUES ('c', 'k', 'ephemeral')",
            [],
        )
        .unwrap();
        // `ease_after` and `interval_after` are NOT NULL with no default on
        // purpose: a review row that records only a grade cannot be replayed,
        // and a nullable column would let one be written by accident.
        conn.execute(
            "INSERT INTO card_reviews (id, card_id, grade, ease_after, interval_after) \
             VALUES ('r', 'c', 4, 2.6, 6.0)",
            [],
        )
        .unwrap();

        let refused = conn.execute(
            "INSERT INTO card_reviews (id, card_id, grade) VALUES ('r2', 'c', 3)",
            [],
        );
        assert!(
            refused.is_err(),
            "a review with no recorded ease cannot be replayed"
        );

        conn.execute("DELETE FROM decks WHERE id = 'k'", [])
            .unwrap();

        for table in ["cards", "card_reviews"] {
            let left: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(left, 0, "{table} must not outlive the deck that owns it");
        }
    }

    #[test]
    fn test_v6_and_v7_re_run_without_losing_a_review() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        conn.execute("INSERT INTO decks (id, name) VALUES ('k', 'English')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO cards (id, deck_id, front, ease, repetitions, due_at) \
             VALUES ('c', 'k', 'ephemeral', 2.6, 3, '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();

        run_all(&conn).unwrap();
        run_all(&conn).unwrap();

        let (ease, reps, due): (f64, i64, String) = conn
            .query_row(
                "SELECT ease, repetitions, due_at FROM cards WHERE id = 'c'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert!(
            (ease - 2.6).abs() < 1e-9,
            "a re-run must not reset the ease"
        );
        assert_eq!(reps, 3, "a re-run must not reset the repetition count");
        assert_eq!(
            due, "2026-01-01T00:00:00Z",
            "a re-run must not move the due date"
        );

        let version: i32 = conn
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
    }

    #[test]
    fn test_the_dictionary_tables_exist() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        for table in [
            "dictionary_packs",
            "dictionary_entries",
            "dictionary_senses",
            "saved_words",
            "dictionary_history",
            "decks",
            "cards",
            "card_reviews",
        ] {
            assert!(table_exists(&conn, table), "{table} is missing");
        }
    }

    #[test]
    fn test_the_unbuilt_v1_scaffolding_is_gone() {
        // v1 shipped `dictionary_history` and `flashcards` for features that
        // were never implemented. Leaving them in place is the "parallel
        // old-and-new path" this repo's contract forbids: two tables answering
        // the same question, with no way to tell from the schema which is live.
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        run_all(&conn).unwrap();

        assert!(!table_exists(&conn, "flashcards"));

        // The replacement history table carries the columns the new lookup
        // records, not the ones v1 guessed at.
        let columns = {
            let mut stmt = conn
                .prepare("PRAGMA table_info(dictionary_history)")
                .unwrap();
            stmt.query_map([], |r| r.get::<_, String>(1))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap()
        };
        assert!(columns.contains(&"headword".to_string()));
        assert!(columns.contains(&"found".to_string()));
        assert!(columns.contains(&"looked_up_at".to_string()));
        assert!(
            !columns.contains(&"definition".to_string()),
            "the v1 shape must not survive alongside the real one"
        );
    }
}
