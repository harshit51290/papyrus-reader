//! Tests for the database layer.
//!
//! Everything here runs against an in-memory SQLite database, so the suite is
//! hermetic — no temp files, no network, no fixtures on disk.

use super::{migrations, Database};
use rusqlite::Connection;

// ── Schema ─────────────────────────────────────────────────────────────

#[test]
fn open_in_memory_applies_migrations() {
    let db = Database::open_in_memory().expect("in-memory db should open");
    let conn = db.conn().lock().unwrap();

    let version: i32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    // Tracked against the migrations module rather than a literal, so adding a
    // migration does not leave this asserting a version the app never reaches.
    assert_eq!(version, migrations::CURRENT_VERSION);
}

#[test]
fn foreign_keys_are_enforced() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    // An annotation referencing a document that does not exist must fail.
    let result = conn.execute(
        "INSERT INTO annotations (id, document_id, page_number) VALUES ('a1', 'ghost', 1)",
        [],
    );
    assert!(
        result.is_err(),
        "foreign key constraint should reject an orphan annotation"
    );
}

#[test]
fn document_path_is_unique() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    let insert = |id: &str| {
        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES (?1, 'T', '/same.pdf', 'h')",
            [id],
        )
    };

    insert("doc-1").expect("first insert should succeed");
    assert!(insert("doc-2").is_err(), "duplicate path must be rejected");
}

// ── Upgrading an existing database ─────────────────────────────────────

/// Builds a database in the shape v1 left it, with a document and an
/// annotation in it.
///
/// The upgrade path is the one that runs on a reader's real library, so it gets
/// a real v1 database rather than one this build made. A migration that only
/// ever runs against its own output proves nothing about the files it will
/// actually meet.
fn v1_database() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
    migrations::migrate_v1(&conn).unwrap();
    conn.pragma_update(None, "user_version", 1).unwrap();

    conn.execute(
        "INSERT INTO documents (id, title, path, hash) VALUES ('doc', 'Book', '/b.pdf', 'h')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations (id, document_id, page_number, annotation_type, selected_text, rects_json) \
         VALUES ('a1', 'doc', 7, 'highlight', 'an older highlight', '[]')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO bookmarks (id, document_id, page_number, title) \
         VALUES ('b1', 'doc', 12, 'Chapter three')",
        [],
    )
    .unwrap();

    conn
}

#[test]
fn an_upgraded_database_keeps_its_bookmarks() {
    // A reader who bookmarked a page before this migration existed must still
    // have it afterwards. The new columns take their defaults, so the old row
    // reads as a named bookmark with no note at the top of its page — which is
    // what it was.
    let conn = v1_database();
    migrations::run_all(&conn).unwrap();

    let row: (String, String, String, f64, Option<String>) = conn
        .query_row(
            "SELECT title, kind, note, y_offset, folder_id FROM bookmarks WHERE id = 'b1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();

    assert_eq!(row.0, "Chapter three");
    assert_eq!(row.1, "named");
    assert_eq!(row.2, "");
    assert_eq!(row.3, 0.0);
    assert_eq!(row.4, None);
}

#[test]
fn an_upgraded_database_still_accepts_new_bookmarks() {
    // The write path has to work on the upgraded file, not just the read path.
    let conn = v1_database();
    migrations::run_all(&conn).unwrap();

    conn.execute(
        "INSERT INTO bookmarks (id, document_id, page_number, title, kind, folder_id, y_offset, updated_at) \
         VALUES ('b2', 'doc', 5, 'new one', 'named', NULL, 0.25, datetime('now'))",
        [],
    )
    .unwrap();

    let y: f64 = conn
        .query_row("SELECT y_offset FROM bookmarks WHERE id = 'b2'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(y, 0.25);
}

#[test]
fn upgrades_a_v1_database_to_the_current_schema() {
    let conn = v1_database();

    migrations::run_all(&conn).unwrap();

    let version: i32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, migrations::CURRENT_VERSION);

    let columns: Vec<String> = conn
        .prepare("PRAGMA table_info(annotations)")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(columns.contains(&"rotation".to_string()));
    assert!(columns.contains(&"deleted_at".to_string()));

    let count: i32 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='annotation_tags'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);

    // Migration v3's tables and columns, asserted here rather than only in
    // migrations.rs: this is the path a reader's existing library actually
    // takes, and the version being right does not mean the shape is.
    let bookmark_columns: Vec<String> = conn
        .prepare("PRAGMA table_info(bookmarks)")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for expected in ["kind", "note", "folder_id", "y_offset", "updated_at"] {
        assert!(
            bookmark_columns.contains(&expected.to_string()),
            "bookmarks.{expected} is missing after the upgrade"
        );
    }

    for table in ["bookmark_folders", "bookmark_history"] {
        let count: i32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "table {table} should exist after the upgrade");
    }
}

#[test]
fn an_upgraded_database_keeps_its_annotations() {
    let conn = v1_database();
    migrations::run_all(&conn).unwrap();

    // The reader's existing markup must survive the upgrade. A migration that
    // dropped or truncated the annotations table would look like a successful
    // upgrade and cost the reader every highlight they had made.
    let row: (i64, String, String, i64, Option<String>) = conn
        .query_row(
            "SELECT page_number, annotation_type, selected_text, rotation, deleted_at \
             FROM annotations WHERE id = 'a1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();

    assert_eq!(row.0, 7);
    assert_eq!(row.1, "highlight");
    assert_eq!(row.2, "an older highlight");
    // The new columns take their defaults, so an old row reads as upright and
    // live rather than as a mark at an unknown angle or one in the trash.
    assert_eq!(row.3, 0);
    assert_eq!(row.4, None);
}

#[test]
fn an_upgraded_database_still_accepts_new_annotations() {
    let conn = v1_database();
    migrations::run_all(&conn).unwrap();

    // The write path has to work on the upgraded file, not just the read path.
    conn.execute(
        "INSERT INTO annotations (id, document_id, page_number, rotation) \
         VALUES ('a2', 'doc', 8, 90)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotation_tags (annotation_id, tag) VALUES ('a2', 'exam')",
        [],
    )
    .unwrap();

    let rotation: i64 = conn
        .query_row(
            "SELECT rotation FROM annotations WHERE id = 'a2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(rotation, 90);

    let tags: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM annotation_tags WHERE annotation_id = 'a2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tags, 1);
}

// ── Round-trips ────────────────────────────────────────────────────────

#[test]
fn document_insert_and_read_back() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    conn.execute(
        "INSERT INTO documents (id, title, author, path, hash, pages, file_size)
         VALUES ('d1', 'On Typographical Taste', 'William Morris', '/t.pdf', 'abc', 84, 4096)",
        [],
    )
    .unwrap();

    let (title, author, pages): (String, String, i64) = conn
        .query_row(
            "SELECT title, author, pages FROM documents WHERE id = 'd1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();

    assert_eq!(title, "On Typographical Taste");
    assert_eq!(author, "William Morris");
    assert_eq!(pages, 84);
}

#[test]
fn settings_kv_round_trip_and_upsert() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    // `settings.key` is a PRIMARY KEY, so writes must go through ON CONFLICT to
    // upsert. A plain INSERT fails on the second write of the same key.
    let upsert = |value: &str| {
        conn.execute(
            "INSERT INTO settings (key, value, updated_at)
             VALUES ('theme', ?1, datetime('now'))
             ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')",
            [value],
        )
    };
    let read = |key: &str| -> String {
        conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
            r.get(0)
        })
        .unwrap()
    };

    upsert("sepia").unwrap();
    assert_eq!(read("theme"), "sepia");

    // Second write replaces rather than colliding.
    upsert("midnight").unwrap();
    assert_eq!(read("theme"), "midnight");

    // Distinct keys coexist.
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('density', 'compact')",
        [],
    )
    .unwrap();
    assert_eq!(read("density"), "compact");
    assert_eq!(read("theme"), "midnight");
}

#[test]
fn plain_insert_into_settings_is_rejected_for_a_duplicate_key() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('theme', 'sepia')",
        [],
    )
    .unwrap();
    let err = conn.execute(
        "INSERT INTO settings (key, value) VALUES ('theme', 'ocean')",
        [],
    );

    assert!(err.is_err(), "settings.key must stay unique");
}

// ── FTS5 ───────────────────────────────────────────────────────────────

#[test]
fn fts_index_finds_indexed_content() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    conn.execute(
        "INSERT INTO search_index (document_id, page_number, content)
         VALUES ('d1', 3, 'the quick brown fox jumps over the lazy dog')",
        [],
    )
    .unwrap();

    let hits: Vec<(String, i64)> = conn
        .prepare("SELECT document_id, page_number FROM search_index WHERE search_index MATCH 'fox'")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();

    assert_eq!(hits, vec![("d1".to_string(), 3)]);
}

#[test]
fn porter_tokenizer_matches_stemmed_forms() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    conn.execute(
        "INSERT INTO search_index (document_id, page_number, content)
         VALUES ('d1', 1, 'running quickly through the garden')",
        [],
    )
    .unwrap();

    // "run" should stem-match "running" via the porter tokenizer.
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM search_index WHERE search_index MATCH 'run'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

// ── Cascade ────────────────────────────────────────────────────────────

#[test]
fn deleting_document_cascades_to_annotations() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.conn().lock().unwrap();

    conn.execute(
        "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO annotations (id, document_id, page_number) VALUES ('an1', 'd1', 2)",
        [],
    )
    .unwrap();

    conn.execute("DELETE FROM documents WHERE id = 'd1'", [])
        .unwrap();

    let remaining: i64 = conn
        .query_row("SELECT COUNT(*) FROM annotations", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        remaining, 0,
        "annotations should cascade on document delete"
    );
}
