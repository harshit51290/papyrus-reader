//! Library use cases — import, listing, metadata mutation, stats.
//!
//! All SQL lives here (or in [`crate::database`]); commands stay thin.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::MutexGuard;

use fuzzy_matcher::skim::SkimMatcherV2;
use fuzzy_matcher::FuzzyMatcher;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub use crate::database::models::{Collection, Tag};
use crate::database::models::{
    CreateDocumentParams, Document, LibraryStats, ListDocumentsParams, ReadStatus, SortField,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::study::{self, Streak};

/// Columns selected for every [`Document`] read, in the struct's field order.
const DOCUMENT_COLUMNS: &str = "id, title, author, path, hash, pages, file_size, cover_path, \
     created_at, updated_at, last_read_at, progress, current_page, rating, read_status, \
     favorite, subject, keywords, creator, producer";

fn map_document(row: &rusqlite::Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        title: row.get(1)?,
        author: row.get(2)?,
        path: row.get(3)?,
        hash: row.get(4)?,
        pages: row.get(5)?,
        file_size: row.get(6)?,
        cover_path: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        last_read_at: row.get(10)?,
        progress: row.get(11)?,
        current_page: row.get(12)?,
        rating: row.get(13)?,
        read_status: row.get(14)?,
        favorite: row.get(15)?,
        subject: row.get(16)?,
        keywords: row.get(17)?,
        creator: row.get(18)?,
        producer: row.get(19)?,
    })
}

/// Returns every document matching `params`, newest-last by title by default.
pub fn list(db: &Database, params: ListDocumentsParams) -> AppResult<Vec<Document>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    // The sort column is interpolated, not bound. `parse_sort_field` is the only
    // path to it, so the clause can never carry caller-controlled text.
    let column = parse_sort_field(params.sort_field.as_deref())?.column();
    let direction = match params.sort_direction.as_deref() {
        Some("desc") | Some("DESC") => "DESC",
        _ => "ASC",
    };

    let mut sql = format!("SELECT {DOCUMENT_COLUMNS} FROM documents");
    let mut clauses: Vec<String> = Vec::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(status) = params.read_status.filter(|s| !s.is_empty()) {
        clauses.push(format!("read_status = ?{}", args.len() + 1));
        args.push(Box::new(status));
    }
    if params.favorite == Some(true) {
        clauses.push("favorite = 1".into());
    }
    if let Some(collection_id) = params.collection_id.filter(|s| !s.is_empty()) {
        clauses.push(format!(
            "id IN (SELECT document_id FROM document_collections WHERE collection_id = ?{})",
            args.len() + 1
        ));
        args.push(Box::new(collection_id));
    }
    if let Some(tag_id) = params.tag_id.filter(|s| !s.is_empty()) {
        clauses.push(format!(
            "id IN (SELECT document_id FROM document_tags WHERE tag_id = ?{})",
            args.len() + 1
        ));
        args.push(Box::new(tag_id));
    }
    if let Some(query) = params.search_query.filter(|s| !s.is_empty()) {
        let pattern = format!("%{}%", escape_like(&query));
        clauses.push(format!(
            "(title LIKE ?{a} ESCAPE '\\' OR author LIKE ?{a} ESCAPE '\\')",
            a = args.len() + 1
        ));
        args.push(Box::new(pattern));
    }

    if !clauses.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&clauses.join(" AND "));
    }
    sql.push_str(&format!(" ORDER BY {column} {direction}, title ASC"));

    if let Some(limit) = params.limit.filter(|l| *l > 0) {
        sql.push_str(&format!(" LIMIT {limit}"));
        if let Some(offset) = params.offset.filter(|o| *o > 0) {
            sql.push_str(&format!(" OFFSET {offset}"));
        }
    }

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), map_document)?;
    let out = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(out)
}

/// Fetches one document by id, or `NotFound`.
pub fn get(db: &Database, id: &str) -> AppResult<Document> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row(
        &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id = ?1"),
        params![id],
        map_document,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("document {id}")))
}

/// Inserts a document.
///
/// # Errors
/// [`AppError::Duplicate`] if another row already claims this `path`.
pub fn create(db: &Database, p: CreateDocumentParams) -> AppResult<Document> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let id = uuid::Uuid::new_v4().to_string();

    let result = conn.execute(
        "INSERT INTO documents (id, title, author, path, hash, pages, file_size, cover_path,
             subject, keywords, creator, producer)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            id,
            p.title,
            p.author,
            p.path,
            p.hash,
            p.pages,
            p.file_size,
            p.cover_path,
            p.subject.unwrap_or_default(),
            p.keywords.unwrap_or_default(),
            p.creator.unwrap_or_default(),
            p.producer.unwrap_or_default(),
        ],
    );

    match result {
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(err, _))
            if err.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            return Err(AppError::Duplicate(format!(
                "a document already exists at {}",
                p.path
            )))
        }
        Err(e) => return Err(e.into()),
    }

    drop(conn);
    get(db, &id)
}

/// Applies a partial update. `None` fields are left untouched.
///
/// Progress changes also stamp `last_read_at` so the "continue reading" shelf
/// stays meaningful without a separate write.
pub fn update(
    db: &Database,
    id: &str,
    fields: std::collections::HashMap<String, serde_json::Value>,
) -> AppResult<Document> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    // Whitelist: only these keys may be interpolated into the UPDATE. Anything
    // absent from this list is ignored, so a caller cannot reach a column that
    // is not meant to be user-writable.
    let settable: &[(&str, &str)] = &[
        ("title", "TEXT"),
        ("author", "TEXT"),
        ("rating", "INTEGER"),
        ("read_status", "TEXT"),
        ("favorite", "INTEGER"),
        ("current_page", "INTEGER"),
        ("progress", "REAL"),
        // Refreshed on re-import when the file's page count changes.
        ("pages", "INTEGER"),
    ];

    let mut assignments = Vec::new();
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    for (key, sql_type) in settable {
        let Some(value) = fields.get(*key) else {
            continue;
        };

        let bound: Box<dyn rusqlite::ToSql> = match (key, value) {
            (_, serde_json::Value::String(s)) => Box::new(s.clone()),
            (_, serde_json::Value::Bool(b)) => Box::new(i64::from(*b)),
            (_, serde_json::Value::Number(n)) => {
                if *sql_type == "INTEGER" {
                    Box::new(n.as_i64().unwrap_or_default())
                } else {
                    Box::new(n.as_f64().unwrap_or_default())
                }
            }
            _ => {
                return Err(AppError::InvalidArgument(format!(
                    "field '{key}' expects a scalar"
                )))
            }
        };
        assignments.push(format!("{key} = ?{}", args.len() + 1));
        args.push(bound);
    }

    if assignments.is_empty() {
        drop(conn);
        return get(db, id);
    }

    if fields.contains_key("progress") || fields.contains_key("current_page") {
        assignments.push("last_read_at = datetime('now')".into());
    }
    assignments.push("updated_at = datetime('now')".into());
    args.push(Box::new(id.to_string()));

    let sql = format!(
        "UPDATE documents SET {} WHERE id = ?{}",
        assignments.join(", "),
        args.len()
    );

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let changed = conn.execute(&sql, refs.as_slice())?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }

    drop(conn);
    get(db, id)
}

/// Deletes a document. Annotations, bookmarks and progress cascade via schema.
pub fn delete(db: &Database, id: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute("DELETE FROM documents WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    // Released before the index is cleared: `remove_from_index` takes this same
    // mutex, and a std mutex is not reentrant.
    drop(conn);

    // `search_index` is an FTS5 virtual table, so unlike annotations and
    // bookmarks it has no foreign key to cascade on. Left alone, the text of a
    // deleted book stayed searchable through `search_document`, which is a
    // data-retention bug rather than a stale result.
    crate::services::search::remove_from_index(db, id)?;
    Ok(())
}

/// Aggregate counts for the library dashboard.
///
/// The counts are the table's, not the library's: this command predates the
/// trash and counts every row, including the ones the reader has deleted.
/// The panel's own counts are [`extended_stats`], which leaves the trash out.
pub fn stats(db: &Database) -> AppResult<LibraryStats> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let s = conn.query_row(
        // The bookmark count excludes the app's own reading-position row, for the
        // same reason the annotation count excludes the trash: the dashboard
        // reports what the reader has done, and every document the reader has
        // opened now has an `auto` row that would inflate it silently.
        "SELECT
             (SELECT COUNT(*) FROM documents),
             (SELECT COALESCE(SUM(pages), 0) FROM documents),
             (SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL),
             (SELECT COUNT(*) FROM bookmarks WHERE kind != 'auto'),
             (SELECT COUNT(*) FROM collections),
             (SELECT COUNT(*) FROM tags),
             (SELECT COUNT(*) FROM documents WHERE read_status = 'finished'),
             (SELECT COUNT(*) FROM documents WHERE read_status = 'reading'),
             (SELECT COUNT(*) FROM documents WHERE read_status = 'unread')",
        [],
        |row| {
            Ok(LibraryStats {
                total_documents: row.get(0)?,
                total_pages: row.get(1)?,
                total_annotations: row.get(2)?,
                total_bookmarks: row.get(3)?,
                total_collections: row.get(4)?,
                total_tags: row.get(5)?,
                documents_read: row.get(6)?,
                documents_reading: row.get(7)?,
                documents_unread: row.get(8)?,
            })
        },
    )?;
    Ok(s)
}

/// Neutralises LIKE wildcards so a user-supplied search string is matched
/// literally instead of being interpreted as a pattern.
fn escape_like(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Parses a caller-supplied sort field into a [`SortField`].
///
/// This is the single place that decides which SQL column a caller may sort by.
/// Anything not listed is rejected rather than interpolated, so the sort clause
/// can never carry caller-controlled text into the statement.
fn parse_sort_field(raw: Option<&str>) -> AppResult<SortField> {
    match raw.filter(|s| !s.is_empty()).unwrap_or("title") {
        "title" => Ok(SortField::Title),
        "author" => Ok(SortField::Author),
        "created_at" => Ok(SortField::CreatedAt),
        "updated_at" => Ok(SortField::UpdatedAt),
        "last_read_at" => Ok(SortField::LastReadAt),
        "progress" => Ok(SortField::Progress),
        "rating" => Ok(SortField::Rating),
        "file_size" => Ok(SortField::FileSize),
        "pages" => Ok(SortField::Pages),
        other => Err(AppError::InvalidArgument(format!(
            "unknown sort field: {other}"
        ))),
    }
}

/// A test database with the library's own schema in place.
///
/// The three flags the library owns — `pinned`, `hidden` and `trashed_at` —
/// and the `reading_goals` table live in the schema rather than in the
/// service, so a test that exercises them needs them to exist. The helper adds
/// them when they are missing, which is exactly what the migration does, and it
/// is idempotent, so the suite keeps working once the migration lands.
#[cfg(test)]
pub(crate) fn test_database() -> AppResult<Database> {
    let db = Database::open_in_memory()?;
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let existing: Vec<String> = {
            let mut stmt = conn.prepare("PRAGMA table_info(documents)")?;
            let names = stmt.query_map([], |row| row.get::<_, String>(1))?;
            names.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (column, definition) in [
            ("pinned", "INTEGER NOT NULL DEFAULT 0"),
            ("hidden", "INTEGER NOT NULL DEFAULT 0"),
            ("trashed_at", "TEXT"),
        ] {
            if !existing.iter().any(|name| name == column) {
                conn.execute_batch(&format!(
                    "ALTER TABLE documents ADD COLUMN {column} {definition}"
                ))?;
            }
        }
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS reading_goals (
                 id               TEXT PRIMARY KEY NOT NULL,
                 period           TEXT NOT NULL DEFAULT 'daily',
                 target_documents INTEGER NOT NULL DEFAULT 0,
                 target_minutes   INTEGER NOT NULL DEFAULT 0,
                 created_at       TEXT NOT NULL DEFAULT (datetime('now'))
             );",
        )?;
    }
    Ok(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(path: &str) -> CreateDocumentParams {
        CreateDocumentParams {
            title: "Sample".into(),
            author: "Author".into(),
            path: path.into(),
            hash: format!("hash-{path}"),
            pages: 10,
            file_size: 1000,
            cover_path: None,
            subject: None,
            keywords: None,
            creator: None,
            producer: None,
        }
    }

    #[test]
    fn create_then_get_round_trips() {
        let db = test_database().unwrap();
        let created = create(&db, sample("/a.pdf")).unwrap();

        assert!(!created.id.is_empty());
        assert_eq!(created.title, "Sample");

        let fetched = get(&db, &created.id).unwrap();
        assert_eq!(fetched.path, "/a.pdf");
        assert_eq!(fetched.pages, 10);
    }

    #[test]
    fn duplicate_path_is_rejected() {
        let db = test_database().unwrap();
        create(&db, sample("/dup.pdf")).unwrap();

        let err = create(&db, sample("/dup.pdf")).unwrap_err();
        assert!(
            matches!(err, AppError::Duplicate(_)),
            "expected Duplicate, got {err:?}"
        );
    }

    #[test]
    fn get_missing_document_is_not_found() {
        let db = test_database().unwrap();
        let err = get(&db, "nope").unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn delete_takes_the_documents_text_out_of_the_search_index() {
        let db = test_database().unwrap();
        let created = create(&db, sample("/indexed.pdf")).unwrap();
        crate::services::search::index_document(
            &db,
            &created.id,
            &[(1, "thermodynamics of entropy".to_string())],
        )
        .unwrap();
        assert_eq!(
            crate::services::search::indexed_page_count(&db, &created.id).unwrap(),
            1,
            "the document should be indexed before it is deleted"
        );

        delete(&db, &created.id).unwrap();

        // `search_index` is an FTS5 virtual table, so it carries no foreign key
        // and the row does not cascade with the document. A deleted book whose
        // text stayed findable is a data-retention bug, not a stale result.
        assert_eq!(
            crate::services::search::indexed_page_count(&db, &created.id).unwrap(),
            0,
            "deleted text is still searchable"
        );
    }

    #[test]
    fn update_applies_only_provided_fields() {
        let db = test_database().unwrap();
        let created = create(&db, sample("/b.pdf")).unwrap();

        let mut fields = std::collections::HashMap::new();
        fields.insert("title".to_string(), serde_json::json!("Renamed"));
        fields.insert("favorite".to_string(), serde_json::json!(true));

        let updated = update(&db, &created.id, fields).unwrap();
        assert_eq!(updated.title, "Renamed");
        assert!(updated.favorite);
        assert_eq!(updated.author, "Author", "untouched field must survive");
    }

    #[test]
    fn progress_update_stamps_last_read_at() {
        let db = test_database().unwrap();
        let created = create(&db, sample("/c.pdf")).unwrap();
        assert!(created.last_read_at.is_none());

        let mut fields = std::collections::HashMap::new();
        fields.insert("progress".to_string(), serde_json::json!(0.5));

        let updated = update(&db, &created.id, fields).unwrap();
        assert_eq!(updated.progress, 0.5);
        assert!(updated.last_read_at.is_some());
    }

    #[test]
    fn delete_removes_row() {
        let db = test_database().unwrap();
        let created = create(&db, sample("/d.pdf")).unwrap();

        delete(&db, &created.id).unwrap();
        assert!(get(&db, &created.id).is_err());
    }

    #[test]
    fn search_query_filters_by_title_or_author() {
        let db = test_database().unwrap();

        let mut hit = sample("/e.pdf");
        hit.title = "Dune".into();
        create(&db, hit).unwrap();

        let mut miss = sample("/f.pdf");
        miss.title = "Neuromancer".into();
        create(&db, miss).unwrap();

        let found = list(
            &db,
            ListDocumentsParams {
                search_query: Some("dun".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "Dune");
    }

    #[test]
    fn search_query_treats_wildcards_literally() {
        let db = test_database().unwrap();
        let mut doc = sample("/g.pdf");
        doc.title = "100% Cotton".into();
        create(&db, doc).unwrap();

        // "%%%" must not match everything.
        let found = list(
            &db,
            ListDocumentsParams {
                search_query: Some("%%%".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(found.is_empty(), "wildcards must be escaped, not honoured");
    }

    #[test]
    fn unknown_sort_field_is_rejected() {
        let db = test_database().unwrap();
        let err = list(
            &db,
            ListDocumentsParams {
                sort_field: Some("path; DROP TABLE documents".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn injection_attempt_does_not_destroy_the_table() {
        let db = test_database().unwrap();
        create(&db, sample("/inj.pdf")).unwrap();

        let _ = list(
            &db,
            ListDocumentsParams {
                sort_field: Some("title; DROP TABLE documents".into()),
                ..Default::default()
            },
        );

        // The table must still be there and still hold the row.
        let count: i64 = db
            .conn()
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn sorts_by_author() {
        let db = test_database().unwrap();

        let mut a = sample("/s1.pdf");
        a.title = "Zeta".into();
        a.author = "Zulu".into();
        create(&db, a).unwrap();

        let mut b = sample("/s2.pdf");
        b.title = "Alpha".into();
        b.author = "Alfa".into();
        create(&db, b).unwrap();

        let found = list(
            &db,
            ListDocumentsParams {
                sort_field: Some("author".into()),
                sort_direction: Some("asc".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(found[0].author, "Alfa");
        assert_eq!(found[1].author, "Zulu");
    }

    #[test]
    fn defaults_to_title_ascending() {
        let db = test_database().unwrap();

        let mut a = sample("/t1.pdf");
        a.title = "Zeta".into();
        create(&db, a).unwrap();

        let mut b = sample("/t2.pdf");
        b.title = "Alpha".into();
        create(&db, b).unwrap();

        let found = list(&db, ListDocumentsParams::default()).unwrap();
        assert_eq!(found[0].title, "Alpha");
        assert_eq!(found[1].title, "Zeta");
    }

    #[test]
    fn read_status_filter_narrows_results() {
        let db = test_database().unwrap();
        create(&db, sample("/u1.pdf")).unwrap();
        create(&db, sample("/u2.pdf")).unwrap();

        let mut fields = std::collections::HashMap::new();
        fields.insert("read_status".to_string(), serde_json::json!("finished"));
        let all = list(&db, ListDocumentsParams::default()).unwrap();
        update(&db, &all[0].id, fields).unwrap();

        let finished = list(
            &db,
            ListDocumentsParams {
                read_status: Some("finished".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(finished.len(), 1);

        let unread = list(
            &db,
            ListDocumentsParams {
                read_status: Some("unread".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(unread.len(), 1);
    }

    #[test]
    fn favorite_filter_narrows_results() {
        let db = test_database().unwrap();
        let a = create(&db, sample("/v1.pdf")).unwrap();
        create(&db, sample("/v2.pdf")).unwrap();

        let mut fields = std::collections::HashMap::new();
        fields.insert("favorite".to_string(), serde_json::json!(true));
        update(&db, &a.id, fields).unwrap();

        let favs = list(
            &db,
            ListDocumentsParams {
                favorite: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(favs.len(), 1);
        assert_eq!(favs[0].id, a.id);
    }

    #[test]
    fn limit_and_offset_page_through_results() {
        let db = test_database().unwrap();
        for i in 0..5 {
            let mut doc = sample(&format!("/p{i}.pdf"));
            doc.title = format!("Doc {i}");
            create(&db, doc).unwrap();
        }

        let page = list(
            &db,
            ListDocumentsParams {
                limit: Some(2),
                offset: Some(2),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(page.len(), 2);
        assert_eq!(page[0].title, "Doc 2");
        assert_eq!(page[1].title, "Doc 3");
    }

    #[test]
    fn stats_reflect_imports() {
        let db = test_database().unwrap();
        create(&db, sample("/h.pdf")).unwrap();
        create(&db, sample("/i.pdf")).unwrap();

        let s = stats(&db).unwrap();
        assert_eq!(s.total_documents, 2);
        assert_eq!(s.total_pages, 20);
        assert_eq!(s.documents_unread, 2);
    }

    #[test]
    fn stats_do_not_count_trashed_annotations() {
        // A highlight in the trash is not one the reader still has, so counting
        // it would leave the dashboard claiming markup that is not there.
        let db = test_database().unwrap();
        let doc = create(&db, sample("/j.pdf")).unwrap();

        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, page_number) VALUES ('a1', ?1, 1)",
            [&doc.id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO annotations (id, document_id, page_number, deleted_at) VALUES ('a2', ?1, 1, datetime('now'))",
            [&doc.id],
        )
        .unwrap();
        drop(conn);

        assert_eq!(stats(&db).unwrap().total_annotations, 1);
    }

    #[test]
    fn stats_do_not_count_the_apps_reading_position() {
        // Every document the reader opens gets an `auto` bookmark recording
        // where they were. Counting it would make the dashboard's bookmark
        // total grow with reading rather than with bookmarking, and the reader
        // would have no way to tell that from a bug.
        let db = test_database().unwrap();
        let doc = create(&db, sample("/k.pdf")).unwrap();

        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, document_id, page_number, title) VALUES ('b1', ?1, 3, 'mine')",
            [&doc.id],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks (id, document_id, page_number, kind) VALUES ('b2', ?1, 9, 'auto')",
            [&doc.id],
        )
        .unwrap();
        drop(conn);

        assert_eq!(stats(&db).unwrap().total_bookmarks, 1);
    }
}

// ===========================================================================
// The library surface
//
// Everything below turns a flat list of imported files into a library:
// collections, tags, ratings, a trash, duplicates, and the numbers a reader
// wants to see about their own reading.
//
// Four shapes carry the module, and each one exists because the obvious
// alternative lies to the reader:
//
// - **A collection is a node.** The tree is built in one place, so no caller
//   walks `parent_id` itself and no two callers can disagree about what a
//   collection contains. A cycle in `parent_id` is refused rather than
//   rendered: a cycle makes the tree infinite and the reader's collection list
//   would hang rather than show something wrong.
// - **A filter is a union.** "Status is unread" and "tagged `exam`" are two
//   different filters, and a *set* of them combines with AND. An empty value
//   inside a filter is an error, not a wildcard, so "no narrowing" and "the
//   status is the empty string" can never be confused.
// - **A sort is a closed set.** The column a caller may sort by is decided by
//   [`parse_sort_field`] and nowhere else, so there is exactly one place a
//   caller string could reach SQL.
// - **A streak is a list of days.** The number alone cannot distinguish seven
//   days in a row from seven days this month, so the days travel with it —
//   the same shape [`crate::services::study`] uses, reused rather than
//   reinvented.
// ===========================================================================

/// The columns every [`LibraryItem`] read selects, in the struct's order.
const LIBRARY_ITEM_COLUMNS: &str = "id, title, author, path, hash, pages, file_size, cover_path, \
     created_at, updated_at, last_read_at, progress, current_page, rating, read_status, \
     favorite, subject, keywords, creator, producer, pinned, hidden, trashed_at";

/// The columns every [`Collection`] read selects, in the struct's field order.
const COLLECTION_COLUMNS: &str =
    "id, name, description, color, icon, parent_id, sort_order, created_at, updated_at";

/// The columns every [`Tag`] read selects, in the struct's field order.
const TAG_COLUMNS: &str = "id, name, color, created_at";

/// The most ids one batch action may carry.
///
/// A batch of a thousand is a real thing; a batch of a million is a mistake,
/// and a mistake should be refused rather than turned into a million bound
/// parameters.
pub const MAX_BATCH_IDS: usize = 10_000;

/// The most rows a batch or shelf listing returns.
pub const MAX_SHELF_LIMIT: i64 = 1_000;

/// The most days the year in review covers.
pub const YEAR_IN_REVIEW_DAYS: i64 = 365;

/// The library's own view of a document: the row, plus the three flags the
/// library owns.
///
/// The flags live beside the document rather than inside it because
/// [`Document`] is the row the whole app shares, and "pinned" and "hidden"
/// only mean anything on the library surface.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryItem {
    pub document: Document,
    /// Pinned above every other document, favourites included.
    pub pinned: bool,
    /// Hidden from the library without being deleted.
    pub hidden: bool,
    /// When the document went to the trash, if it is there.
    pub trashed_at: Option<String>,
}

/// A collection and the collections inside it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionNode {
    pub collection: Collection,
    pub children: Vec<CollectionNode>,
}

/// One predicate the library is narrowed by.
///
/// A union rather than a bag of optionals, and a *set* of them combines with
/// AND. `All` is a variant rather than an absent filter, so "no narrowing"
/// and "the status is the empty string" are different things.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum LibraryFilter {
    /// The document's read status: `unread`, `reading` or `finished`.
    Status(String),
    /// The id of a collection the document is filed in.
    Collection(String),
    /// The id of a tag on the document.
    Tag(String),
    /// The document's author, matched exactly and case-insensitively.
    Author(String),
    /// A fuzzy search over the title and the author.
    Search(String),
    /// Only the documents the reader hid.
    Hidden,
    /// No narrowing at all.
    All,
}

/// Documents that share a content hash.
///
/// A group of one is not a duplicate, so a group of one is never reported.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    /// The content hash the group shares.
    pub hash: String,
    /// The documents in the group.
    pub documents: Vec<Document>,
}

/// A document whose file is no longer where the library says it is.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MissingDocument {
    pub id: String,
    pub title: String,
    pub path: String,
}

/// One day of the year in review.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DayActivity {
    /// `YYYY-MM-DD`.
    pub date: String,
    /// How many documents the reader read that day.
    pub documents_read: i64,
    /// How many minutes of narration the library prepared that day.
    pub minutes_listened: i64,
}

/// The reader's reading goal, and how far they are towards it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Goals {
    /// Documents the reader aims to read each day.
    pub daily_documents: u32,
    /// Minutes of narration the reader aims for each day.
    pub daily_minutes: u32,
    /// Documents read today.
    pub documents_read_today: u32,
    /// Narration minutes prepared today.
    pub minutes_read_today: u32,
}

/// The library statistics panel's data.
///
/// The base counts are the same numbers [`stats`] reports, so the panel and
/// the old command cannot drift apart; what is added is what the panel needs
/// and the old command never had.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtendedLibraryStats {
    pub total_documents: i64,
    pub total_pages: i64,
    pub total_annotations: i64,
    pub total_bookmarks: i64,
    pub total_collections: i64,
    pub total_tags: i64,
    pub documents_read: i64,
    pub documents_reading: i64,
    pub documents_unread: i64,
    /// Pages read across the library.
    pub pages_read: i64,
    /// Minutes of narration the library prepared.
    ///
    /// Measured from the audio cache rather than from a listening log: a chunk
    /// is counted once, when it was last used. The cache is an LRU, so a chunk
    /// that was listened to and later evicted is no longer counted, and a chunk
    /// that was prepared and skipped still is. A dedicated listening log would
    /// give an exact figure; the narration service owns playback and is outside
    /// this module.
    pub minutes_listened: i64,
    /// The reading streak: the days, and the runs they make.
    pub streak: Streak,
    /// The reader's goal and today's progress towards it.
    pub goals: Goals,
    /// One entry per day of the year in review, oldest first.
    pub days: Vec<DayActivity>,
}

/// One document's share of the disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentStorage {
    pub id: String,
    pub title: String,
    /// Bytes on disk.
    pub bytes: i64,
}

/// What the library is using.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageUsage {
    /// Bytes across every document in the library.
    pub total_bytes: i64,
    /// How many documents there are.
    pub document_count: i64,
    /// The documents, largest first.
    pub documents: Vec<DocumentStorage>,
}

/// The documents one author wrote.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorGroup {
    pub author: String,
    pub documents: Vec<Document>,
}

/// The documents in one series.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesGroup {
    pub series: String,
    pub documents: Vec<Document>,
}

/// A title split into the series it belongs to and the volume within it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeriesTitle {
    /// The series name: the title with the volume marker removed.
    pub series: String,
    /// The volume number, when the marker carried one.
    pub volume: Option<u32>,
}

// ── Small helpers ────────────────────────────────────────────────────────

/// Locks the database connection.
fn lock(db: &Database) -> AppResult<MutexGuard<'_, Connection>> {
    db.conn().lock().map_err(|e| AppError::Other(e.to_string()))
}

/// Checks that a name is usable: not blank, not absurdly long.
fn validate_name(name: &str, what: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument(format!("a {what} needs a name")));
    }
    if trimmed.chars().count() > 200 {
        return Err(AppError::InvalidArgument(format!(
            "a {what} name may not exceed 200 characters"
        )));
    }
    Ok(trimmed.to_string())
}

/// Checks that a colour is a `#rgb` or `#rrggbb` string.
///
/// The colour is stored and handed back to the UI, which puts it on a swatch.
/// A value that is not a colour would render as nothing at all, so it is
/// refused at the boundary rather than stored.
fn validate_colour(colour: &str) -> AppResult<String> {
    let hex = colour.strip_prefix('#').unwrap_or(colour);
    let valid = (hex.len() == 3 || hex.len() == 6) && hex.chars().all(|c| c.is_ascii_hexdigit());
    if !valid {
        return Err(AppError::InvalidArgument(format!(
            "a colour must look like #rgb or #rrggbb, not {colour:?}"
        )));
    }
    Ok(colour.to_string())
}

/// Checks that an icon name is a short, non-blank token.
fn validate_icon(icon: &str) -> AppResult<String> {
    let trimmed = icon.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("an icon needs a name".into()));
    }
    if trimmed.chars().count() > 64 {
        return Err(AppError::InvalidArgument(
            "an icon name may not exceed 64 characters".into(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Reads a read status, refusing anything the closed set does not contain.
///
/// [`ReadStatus::parse`] would quietly answer "unread" for a typo, which
/// would make a bad status look like a deliberate one.
fn parse_read_status(raw: &str) -> AppResult<ReadStatus> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "unread" => Ok(ReadStatus::Unread),
        "reading" => Ok(ReadStatus::Reading),
        "finished" => Ok(ReadStatus::Finished),
        other => Err(AppError::InvalidArgument(format!(
            "a read status must be unread, reading or finished, not {other:?}"
        ))),
    }
}

/// Checks that a filter carries a value, and refuses an empty one.
///
/// An empty value in a filter is an error rather than a wildcard: "the status
/// is the empty string" is not the same request as "no narrowing", and a bag
/// of optionals cannot tell them apart.
fn filter_value(value: &str, what: &str) -> AppResult<()> {
    if value.trim().is_empty() {
        return Err(AppError::InvalidArgument(format!(
            "a {what} filter needs a value"
        )));
    }
    Ok(())
}

/// Maps a row onto a [`LibraryItem`].
fn map_library_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<LibraryItem> {
    Ok(LibraryItem {
        document: map_document(row)?,
        pinned: row.get::<_, i64>(20)? != 0,
        hidden: row.get::<_, i64>(21)? != 0,
        trashed_at: row.get(22)?,
    })
}

/// Maps a row onto a [`Collection`].
fn map_collection(row: &rusqlite::Row<'_>) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        color: row.get(3)?,
        icon: row.get(4)?,
        parent_id: row.get(5)?,
        sort_order: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        document_count: row.get(9)?,
    })
}

/// Maps a row onto a [`Tag`].
fn map_tag(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tag> {
    Ok(Tag {
        id: row.get(0)?,
        name: row.get(1)?,
        color: row.get(2)?,
        created_at: row.get(3)?,
        document_count: row.get(4)?,
    })
}

/// Checks that every id names a document, and names the first that does not.
///
/// The check runs before anything is written, so a batch that includes one
/// missing id writes nothing at all rather than half-applying.
fn require_documents(conn: &Connection, ids: &[String]) -> AppResult<()> {
    for id in ids {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM documents WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        if count == 0 {
            return Err(AppError::NotFound(format!("document {id}")));
        }
    }
    Ok(())
}

/// Checks that a batch is worth running at all.
fn validate_batch(ids: &[String]) -> AppResult<()> {
    if ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "a batch action needs at least one document".into(),
        ));
    }
    if ids.len() > MAX_BATCH_IDS {
        return Err(AppError::InvalidArgument(format!(
            "a batch action may not carry more than {MAX_BATCH_IDS} documents"
        )));
    }
    Ok(())
}

/// Clamps a caller's limit into the range a shelf may return.
fn clamp_limit(limit: Option<i64>) -> Option<i64> {
    limit.map(|l| l.clamp(1, MAX_SHELF_LIMIT))
}

// ── Collections ──────────────────────────────────────────────────────────

/// The collections, as a forest.
///
/// The tree is built in one place — here — so no caller walks `parent_id`
/// itself, and no two callers can disagree about what a collection contains.
///
/// A cycle in `parent_id` is refused rather than rendered. A cycle makes the
/// tree infinite, and a reader staring at a hung collection list is worse off
/// than one told which collection is broken: the error names it.
///
/// `document_count` on a collection is the number of documents in it *and in
/// the collections inside it*, so a shelf shows the size of everything the
/// reader filed under it.
pub fn list_collections(db: &Database) -> AppResult<Vec<CollectionNode>> {
    let flat: Vec<(Collection, i64)> = {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLLECTION_COLUMNS},
                    (SELECT COUNT(*) FROM document_collections dc
                      WHERE dc.collection_id = collections.id)
             FROM collections
             ORDER BY sort_order ASC, name ASC, id ASC"
        ))?;
        let rows = stmt.query_map([], |row| Ok((map_collection(row)?, row.get::<_, i64>(9)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut by_id: HashMap<String, usize> = HashMap::new();
    for (index, (collection, _)) in flat.iter().enumerate() {
        by_id.insert(collection.id.clone(), index);
    }

    // The cycle check, before the tree is built. The ids are walked in sorted
    // order so the collection named in the error is the same every time.
    let mut ids: Vec<String> = flat.iter().map(|(c, _)| c.id.clone()).collect();
    ids.sort();
    for id in &ids {
        let (collection, _) = &flat[by_id[id]];
        let mut seen: HashSet<String> = HashSet::new();
        seen.insert(collection.id.clone());
        let mut cursor = collection.parent_id.clone();
        while let Some(parent_id) = cursor {
            if !seen.insert(parent_id.clone()) {
                return Err(AppError::InvalidArgument(format!(
                    "collection {:?} is nested inside itself",
                    collection.name
                )));
            }
            cursor = by_id
                .get(&parent_id)
                .and_then(|index| flat[*index].0.parent_id.clone());
        }
    }

    // The children of each collection, in the order the rows arrived.
    let mut children: HashMap<String, Vec<String>> = HashMap::new();
    for (collection, _) in &flat {
        let Some(parent_id) = &collection.parent_id else {
            continue;
        };
        if by_id.contains_key(parent_id) {
            children
                .entry(parent_id.clone())
                .or_default()
                .push(collection.id.clone());
        }
    }

    let mut roots: Vec<CollectionNode> = Vec::new();
    for (collection, _) in &flat {
        // A collection whose parent no longer exists is a root: the foreign
        // key sets a deleted parent's children loose rather than destroying
        // them, and a shelf the reader can still see beats a shelf they
        // cannot reach.
        let is_root = match &collection.parent_id {
            None => true,
            Some(parent_id) => !by_id.contains_key(parent_id),
        };
        if is_root {
            roots.push(build_collection_node(
                &collection.id,
                &flat,
                &by_id,
                &children,
            ));
        }
    }

    Ok(roots)
}

/// Builds one node of the collections tree, with its subtree's document count.
fn build_collection_node(
    id: &str,
    flat: &[(Collection, i64)],
    by_id: &HashMap<String, usize>,
    children: &HashMap<String, Vec<String>>,
) -> CollectionNode {
    let (collection, own_count) = &flat[by_id[id]];
    let mut total = *own_count;
    let mut child_nodes = Vec::new();
    if let Some(child_ids) = children.get(id) {
        for child_id in child_ids {
            let node = build_collection_node(child_id, flat, by_id, children);
            total += node.collection.document_count.unwrap_or(0);
            child_nodes.push(node);
        }
    }
    let mut collection = collection.clone();
    collection.document_count = Some(total);
    CollectionNode {
        collection,
        children: child_nodes,
    }
}

/// One collection, by id.
fn get_collection(db: &Database, id: &str) -> AppResult<Collection> {
    let conn = lock(db)?;
    let found = conn
        .query_row(
            &format!(
                "SELECT {COLLECTION_COLUMNS},
                        (SELECT COUNT(*) FROM document_collections dc
                          WHERE dc.collection_id = collections.id)
                 FROM collections WHERE id = ?1"
            ),
            params![id],
            map_collection,
        )
        .optional()?;
    found.ok_or_else(|| AppError::NotFound(format!("collection {id}")))
}

/// Creates a collection.
///
/// A `parent_id` that names no collection is refused: a shelf filed under a
/// shelf that does not exist is a shelf the reader can never find again.
pub fn create_collection(
    db: &Database,
    name: &str,
    description: Option<&str>,
    colour: Option<&str>,
    icon: Option<&str>,
    parent_id: Option<&str>,
) -> AppResult<Collection> {
    let name = validate_name(name, "collection")?;
    let colour = match colour {
        Some(value) => validate_colour(value)?,
        None => "#6366f1".to_string(),
    };
    let icon = match icon {
        Some(value) => validate_icon(value)?,
        None => "folder".to_string(),
    };

    if let Some(parent) = parent_id.filter(|p| !p.trim().is_empty()) {
        get_collection(db, parent)?;
    }

    let id = uuid::Uuid::new_v4().to_string();
    let conn = lock(db)?;
    conn.execute(
        "INSERT INTO collections (id, name, description, color, icon, parent_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            name,
            description.unwrap_or_default().trim(),
            colour,
            icon,
            parent_id.filter(|p| !p.trim().is_empty())
        ],
    )?;
    drop(conn);
    get_collection(db, &id)
}

/// Renames a collection.
pub fn rename_collection(db: &Database, id: &str, name: &str) -> AppResult<Collection> {
    let name = validate_name(name, "collection")?;
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE collections SET name = ?2, updated_at = datetime('now') WHERE id = ?1",
        params![id, name],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("collection {id}")));
    }
    drop(conn);
    get_collection(db, id)
}

/// Changes a collection's colour.
pub fn set_collection_colour(db: &Database, id: &str, colour: &str) -> AppResult<Collection> {
    let colour = validate_colour(colour)?;
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE collections SET color = ?2, updated_at = datetime('now') WHERE id = ?1",
        params![id, colour],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("collection {id}")));
    }
    drop(conn);
    get_collection(db, id)
}

/// Changes a collection's icon.
pub fn set_collection_icon(db: &Database, id: &str, icon: &str) -> AppResult<Collection> {
    let icon = validate_icon(icon)?;
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE collections SET icon = ?2, updated_at = datetime('now') WHERE id = ?1",
        params![id, icon],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("collection {id}")));
    }
    drop(conn);
    get_collection(db, id)
}

/// Deletes a collection.
///
/// The documents filed in it are **unfiled**, not destroyed: a shelf the reader
/// no longer wants is not a reason to lose the books on it. The collections
/// inside it are loosened rather than deleted, so the reader does not lose
/// their shelves either.
pub fn delete_collection(db: &Database, id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("collection {id}")));
    }

    // The join rows go first, explicitly, so the behaviour does not depend on
    // the foreign-key pragma being on.
    conn.execute(
        "DELETE FROM document_collections WHERE collection_id = ?1",
        params![id],
    )?;
    // The children become roots.
    conn.execute(
        "UPDATE collections SET parent_id = NULL, updated_at = datetime('now') WHERE parent_id = ?1",
        params![id],
    )?;
    conn.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
    Ok(())
}

// ── Tags ─────────────────────────────────────────────────────────────────

/// The tags, with the number of documents carrying each.
///
/// Ordered by count and then by name: the tags a reader uses most are the ones
/// they are looking for, and the order is total so the list never reshuffles
/// under the cursor.
pub fn list_tags(db: &Database) -> AppResult<Vec<Tag>> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {TAG_COLUMNS},
                (SELECT COUNT(*) FROM document_tags dt WHERE dt.tag_id = tags.id)
         FROM tags
         ORDER BY (SELECT COUNT(*) FROM document_tags dt2 WHERE dt2.tag_id = tags.id) DESC,
                  name ASC, id ASC"
    ))?;
    let rows = stmt.query_map([], map_tag)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Creates a tag.
pub fn create_tag(db: &Database, name: &str, colour: Option<&str>) -> AppResult<Tag> {
    let name = validate_name(name, "tag")?;
    let colour = match colour {
        Some(value) => validate_colour(value)?,
        None => "#6366f1".to_string(),
    };
    let id = uuid::Uuid::new_v4().to_string();
    let conn = lock(db)?;
    let result = conn.execute(
        "INSERT INTO tags (id, name, color) VALUES (?1, ?2, ?3)",
        params![id, name, colour],
    );
    match result {
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(err, _))
            if err.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            return Err(AppError::Duplicate(format!(
                "a tag named {name:?} already exists"
            )))
        }
        Err(e) => return Err(e.into()),
    }
    drop(conn);
    get_tag(db, &id)
}

/// One tag, by id.
fn get_tag(db: &Database, id: &str) -> AppResult<Tag> {
    let conn = lock(db)?;
    let found = conn
        .query_row(
            &format!(
                "SELECT {TAG_COLUMNS},
                        (SELECT COUNT(*) FROM document_tags dt WHERE dt.tag_id = tags.id)
                 FROM tags WHERE id = ?1"
            ),
            params![id],
            map_tag,
        )
        .optional()?;
    found.ok_or_else(|| AppError::NotFound(format!("tag {id}")))
}

/// Renames a tag.
pub fn rename_tag(db: &Database, id: &str, name: &str) -> AppResult<Tag> {
    let name = validate_name(name, "tag")?;
    let conn = lock(db)?;
    let result = conn.execute("UPDATE tags SET name = ?2 WHERE id = ?1", params![id, name]);
    match result {
        Ok(0) => return Err(AppError::NotFound(format!("tag {id}"))),
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(err, _))
            if err.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            return Err(AppError::Duplicate(format!(
                "a tag named {name:?} already exists"
            )))
        }
        Err(e) => return Err(e.into()),
    }
    drop(conn);
    get_tag(db, id)
}

/// Changes a tag's colour.
pub fn set_tag_colour(db: &Database, id: &str, colour: &str) -> AppResult<Tag> {
    let colour = validate_colour(colour)?;
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE tags SET color = ?2 WHERE id = ?1",
        params![id, colour],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("tag {id}")));
    }
    drop(conn);
    get_tag(db, id)
}

/// Deletes a tag.
///
/// The documents carrying it are kept: a tag the reader no longer uses is not
/// a reason to lose the books that were filed under it.
pub fn delete_tag(db: &Database, id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tags WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("tag {id}")));
    }
    conn.execute("DELETE FROM document_tags WHERE tag_id = ?1", params![id])?;
    conn.execute("DELETE FROM tags WHERE id = ?1", params![id])?;
    Ok(())
}

/// Replaces the set of tags on a document.
///
/// The set is replaced, not merged: "these are the document's tags" is one
/// statement, and a half-applied merge would leave the document carrying a
/// tag the reader just removed.
///
/// Every id is checked before anything is written, so a set naming one tag
/// that does not exist changes nothing at all.
pub fn set_document_tags(db: &Database, document_id: &str, tag_ids: &[String]) -> AppResult<()> {
    let conn = lock(db)?;
    require_documents(&conn, &[document_id.to_string()])?;
    for tag_id in tag_ids {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tags WHERE id = ?1",
            params![tag_id],
            |r| r.get(0),
        )?;
        if count == 0 {
            return Err(AppError::NotFound(format!("tag {tag_id}")));
        }
    }

    conn.execute(
        "DELETE FROM document_tags WHERE document_id = ?1",
        params![document_id],
    )?;
    let mut seen: HashSet<&String> = HashSet::new();
    for tag_id in tag_ids {
        if !seen.insert(tag_id) {
            continue;
        }
        conn.execute(
            "INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?1, ?2)",
            params![document_id, tag_id],
        )?;
    }
    Ok(())
}

// ── Filing documents ─────────────────────────────────────────────────────

/// Files a document in a collection, leaving its other collections alone.
pub fn add_to_collection(db: &Database, document_id: &str, collection_id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    require_documents(&conn, &[document_id.to_string()])?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![collection_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("collection {collection_id}")));
    }
    conn.execute(
        "INSERT OR IGNORE INTO document_collections (document_id, collection_id)
         VALUES (?1, ?2)",
        params![document_id, collection_id],
    )?;
    Ok(())
}

/// Takes a document out of one collection, leaving its others alone.
pub fn remove_from_collection(
    db: &Database,
    document_id: &str,
    collection_id: &str,
) -> AppResult<()> {
    let conn = lock(db)?;
    require_documents(&conn, &[document_id.to_string()])?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![collection_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("collection {collection_id}")));
    }
    // Removing a membership that was never there is the state the reader
    // asked for, so it is a success rather than an error.
    conn.execute(
        "DELETE FROM document_collections WHERE document_id = ?1 AND collection_id = ?2",
        params![document_id, collection_id],
    )?;
    Ok(())
}

/// Moves a document into a collection, taking it out of the others.
///
/// "Move" and "add" are different verbs on purpose: a document can live in
/// several collections, and a reader who *moves* a book means for it to end up
/// in exactly one place.
pub fn move_to_collection(db: &Database, document_id: &str, collection_id: &str) -> AppResult<()> {
    let conn = lock(db)?;
    require_documents(&conn, &[document_id.to_string()])?;
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![collection_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("collection {collection_id}")));
    }
    conn.execute(
        "DELETE FROM document_collections WHERE document_id = ?1 AND collection_id != ?2",
        params![document_id, collection_id],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO document_collections (document_id, collection_id)
         VALUES (?1, ?2)",
        params![document_id, collection_id],
    )?;
    Ok(())
}

// ── The document's own flags ─────────────────────────────────────────────

/// Sets a document's rating.
///
/// Zero means "not rated"; one to five are the stars. Anything else is an
/// error rather than a clamp, because a rating of nine is a mistake the reader
/// wants to hear about.
pub fn set_rating(db: &Database, id: &str, rating: i64) -> AppResult<LibraryItem> {
    if !(0..=5).contains(&rating) {
        return Err(AppError::InvalidArgument(format!(
            "a rating must be between 0 and 5, not {rating}"
        )));
    }
    update_flag(db, id, "rating", FlagValue::Number(rating))
}

/// Sets a document's read status.
pub fn set_read_status(db: &Database, id: &str, status: &str) -> AppResult<LibraryItem> {
    let status = parse_read_status(status)?;
    update_flag(
        db,
        id,
        "read_status",
        FlagValue::Text(status.as_str().to_string()),
    )
}

/// Stars or unstars a document.
pub fn set_favorite(db: &Database, id: &str, favorite: bool) -> AppResult<LibraryItem> {
    update_flag(db, id, "favorite", FlagValue::Number(i64::from(favorite)))
}

/// Pins a document above the rest of the library.
pub fn pin_document(db: &Database, id: &str, pinned: bool) -> AppResult<LibraryItem> {
    update_flag(db, id, "pinned", FlagValue::Number(i64::from(pinned)))
}

/// Hides a document from the library without deleting it.
pub fn hide_document(db: &Database, id: &str, hidden: bool) -> AppResult<LibraryItem> {
    update_flag(db, id, "hidden", FlagValue::Number(i64::from(hidden)))
}

/// The value a flag column is written with.
enum FlagValue {
    Text(String),
    Number(i64),
}

/// Writes one of the document's own columns and reads the row back.
///
/// The column is matched against a closed set *here*, so a caller string never
/// reaches the SQL: the only way to name a column is to name one of these.
fn update_flag(db: &Database, id: &str, column: &str, value: FlagValue) -> AppResult<LibraryItem> {
    let (column, value): (&str, Box<dyn rusqlite::ToSql>) = match (column, value) {
        ("rating", FlagValue::Number(n)) => ("rating", Box::new(n)),
        ("favorite", FlagValue::Number(n)) => ("favorite", Box::new(n)),
        ("pinned", FlagValue::Number(n)) => ("pinned", Box::new(n)),
        ("hidden", FlagValue::Number(n)) => ("hidden", Box::new(n)),
        ("read_status", FlagValue::Text(s)) => ("read_status", Box::new(s)),
        _ => {
            return Err(AppError::Other(format!(
                "the column {column:?} is not one of the library's flags"
            )))
        }
    };
    let sql =
        format!("UPDATE documents SET {column} = ?2, updated_at = datetime('now') WHERE id = ?1");
    let conn = lock(db)?;
    let changed = conn.execute(&sql, params![id, value])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    drop(conn);
    get_library_item(db, id)
}

/// One document, with the library's flags.
fn get_library_item(db: &Database, id: &str) -> AppResult<LibraryItem> {
    let conn = lock(db)?;
    let found = conn
        .query_row(
            &format!("SELECT {LIBRARY_ITEM_COLUMNS} FROM documents WHERE id = ?1"),
            params![id],
            map_library_item,
        )
        .optional()?;
    found.ok_or_else(|| AppError::NotFound(format!("document {id}")))
}

// ── The trash ────────────────────────────────────────────────────────────

/// Moves a document to the trash.
///
/// "Delete" means "flag it", which is what makes restoring possible. Trashing
/// a document that is already in the trash keeps the first timestamp, so
/// trashing twice is the same state as trashing once.
pub fn trash_document(db: &Database, id: &str) -> AppResult<LibraryItem> {
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE documents
            SET trashed_at = COALESCE(trashed_at, datetime('now')),
                updated_at = datetime('now')
          WHERE id = ?1",
        params![id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    drop(conn);
    get_library_item(db, id)
}

/// Takes a document out of the trash.
pub fn restore_document(db: &Database, id: &str) -> AppResult<LibraryItem> {
    let conn = lock(db)?;
    let changed = conn.execute(
        "UPDATE documents SET trashed_at = NULL, updated_at = datetime('now') WHERE id = ?1",
        params![id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    drop(conn);
    get_library_item(db, id)
}

/// Deletes a document for good.
///
/// The row goes and so do its search-index rows: `search_index` is an FTS5
/// virtual table, so unlike annotations and bookmarks it has no foreign key to
/// cascade on, and text of a deleted book that stayed findable is a
/// data-retention bug rather than a stale result.
pub fn purge_document(db: &Database, id: &str) -> AppResult<()> {
    let mut conn = lock(db)?;
    let tx = conn.transaction()?;
    let changed = tx.execute("DELETE FROM documents WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("document {id}")));
    }
    tx.execute(
        "DELETE FROM search_index WHERE document_id = ?1",
        params![id],
    )?;
    tx.commit()?;
    Ok(())
}

/// The documents in the trash, most recently trashed first.
pub fn list_trash(db: &Database) -> AppResult<Vec<LibraryItem>> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {LIBRARY_ITEM_COLUMNS} FROM documents
         WHERE trashed_at IS NOT NULL
         ORDER BY trashed_at DESC, title ASC, id ASC"
    ))?;
    let rows = stmt.query_map([], map_library_item)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ── Listing ──────────────────────────────────────────────────────────────

/// The library, narrowed by a set of filters and ordered by a closed sort.
///
/// The filters combine with AND: "unread AND tagged `exam`" is a set of two.
/// The sort column comes from [`parse_sort_field`], the same whitelist the
/// rest of the module uses, so a caller string never reaches the SQL.
///
/// Pinned documents come first and favourites come next, whatever the sort:
/// a reader who pinned a book wants it at the top, and a reader who starred
/// one wants it above the rest.
pub fn filter_documents(
    db: &Database,
    filters: &[LibraryFilter],
    sort_field: Option<&str>,
    sort_direction: Option<&str>,
    limit: Option<i64>,
) -> AppResult<Vec<LibraryItem>> {
    let column = parse_sort_field(sort_field)?.column();
    let direction = match sort_direction.map(str::trim) {
        Some("desc") | Some("DESC") | Some("Desc") => "DESC",
        _ => "ASC",
    };
    let limit = clamp_limit(limit);

    let mut clauses: Vec<String> = vec!["trashed_at IS NULL".into()];
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    let mut search: Option<String> = None;
    let mut only_hidden = false;

    for filter in filters {
        match filter {
            LibraryFilter::All => {}
            LibraryFilter::Status(status) => {
                filter_value(status, "status")?;
                let status = parse_read_status(status)?;
                clauses.push(format!("read_status = ?{}", args.len() + 1));
                args.push(Box::new(status.as_str().to_string()));
            }
            LibraryFilter::Collection(collection_id) => {
                filter_value(collection_id, "collection")?;
                clauses.push(format!(
                    "id IN (SELECT document_id FROM document_collections WHERE collection_id = ?{})",
                    args.len() + 1
                ));
                args.push(Box::new(collection_id.clone()));
            }
            LibraryFilter::Tag(tag_id) => {
                filter_value(tag_id, "tag")?;
                clauses.push(format!(
                    "id IN (SELECT document_id FROM document_tags WHERE tag_id = ?{})",
                    args.len() + 1
                ));
                args.push(Box::new(tag_id.clone()));
            }
            LibraryFilter::Author(author) => {
                filter_value(author, "author")?;
                clauses.push(format!("author = ?{} COLLATE NOCASE", args.len() + 1));
                args.push(Box::new(author.clone()));
            }
            LibraryFilter::Search(query) => {
                filter_value(query, "search")?;
                search = Some(query.clone());
            }
            LibraryFilter::Hidden => {
                only_hidden = true;
            }
        }
    }

    // Hidden documents are out of the way unless the reader asked for them.
    clauses.push(if only_hidden {
        "hidden = 1".into()
    } else {
        "hidden = 0".into()
    });

    let where_clause = clauses.join(" AND ");

    // A fuzzy search cannot be expressed in SQL, so the candidates are read
    // and ranked in Rust, and the full rows are fetched afterwards for the
    // ones that matched.
    if let Some(query) = search {
        let ranked = fuzzy_candidates(db, &where_clause, &args, &query)?;
        let ids: Vec<String> = ranked.iter().map(|(_, id, _)| id.clone()).collect();
        let mut items = fetch_items_by_ids(db, &ids)?;
        items.sort_by_key(|item| {
            ids.iter()
                .position(|id| id == &item.document.id)
                .unwrap_or(usize::MAX)
        });
        return Ok(items);
    }

    let conn = lock(db)?;
    let mut sql = format!(
        "SELECT {LIBRARY_ITEM_COLUMNS} FROM documents WHERE {where_clause} \
         ORDER BY pinned DESC, favorite DESC, {column} {direction}, title ASC"
    );
    if let Some(limit) = limit {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), map_library_item)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The library, with no narrowing at all.
pub fn list_items(db: &Database) -> AppResult<Vec<LibraryItem>> {
    filter_documents(db, &[], None, None, None)
}

/// Ranks the documents that match a fuzzy search.
///
/// The score is the best of the title's and the author's, so a half-remembered
/// title still finds the book and a half-remembered author finds the rest of
/// the shelf. A document that matches neither is not a match at all.
fn fuzzy_candidates(
    db: &Database,
    where_clause: &str,
    args: &[Box<dyn rusqlite::ToSql>],
    query: &str,
) -> AppResult<Vec<(i64, String, String)>> {
    let conn = lock(db)?;
    let sql = format!("SELECT id, title, author FROM documents WHERE {where_clause}");
    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;

    let matcher = SkimMatcherV2::default().smart_case();
    let mut scored: Vec<(i64, String, String)> = Vec::new();
    for row in rows {
        let (id, title, author) = row?;
        let score = matcher
            .fuzzy_match(&title, query)
            .unwrap_or(0)
            .max(matcher.fuzzy_match(&author, query).unwrap_or(0));
        if score > 0 {
            scored.push((score, id, title));
        }
    }
    drop(stmt);
    drop(conn);

    // The score first, then the title, then the id: the order is total, so the
    // same library always produces the same list.
    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.1.cmp(&b.1))
    });
    Ok(scored)
}

/// Reads the documents with the given ids, in the order they are given.
fn fetch_items_by_ids(db: &Database, ids: &[String]) -> AppResult<Vec<LibraryItem>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
    let conn = lock(db)?;
    let sql = format!("SELECT {LIBRARY_ITEM_COLUMNS} FROM documents WHERE id IN ({placeholders})");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(ids.iter()), map_library_item)?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    drop(conn);

    // `IN` does not preserve the order, so the ranked order is restored here.
    items.sort_by_key(|item| {
        ids.iter()
            .position(|id| id == &item.document.id)
            .unwrap_or(usize::MAX)
    });
    Ok(items)
}

// ── Duplicates ───────────────────────────────────────────────────────────

/// The documents that share a content hash.
///
/// A group of one is not a duplicate, so it is never reported: the reader is
/// offered a merge only when there is something to merge.
pub fn find_duplicates(db: &Database) -> AppResult<Vec<DuplicateGroup>> {
    let hashes: Vec<String> = {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT hash FROM documents
             WHERE trashed_at IS NULL AND hash != ''
             GROUP BY hash
             HAVING COUNT(*) > 1
             ORDER BY hash ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let mut groups = Vec::with_capacity(hashes.len());
    for hash in hashes {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents
             WHERE hash = ?1 AND trashed_at IS NULL
             ORDER BY created_at ASC, id ASC"
        ))?;
        let rows = stmt.query_map(params![hash], map_document)?;
        let documents = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        if documents.len() < 2 {
            continue;
        }
        groups.push(DuplicateGroup { hash, documents });
    }
    Ok(groups)
}

/// Merges duplicates into one document.
///
/// The keeper's metadata wins: its title, its rating, its reading position.
/// The losers' annotations, bookmarks and notes move to it, and the losers
/// themselves are removed.
///
/// **All of it in one transaction.** A half-applied merge loses the reader's
/// marks, and a reader who finds their highlights gone has no way to get them
/// back: the loser rows are already deleted.
pub fn merge_duplicates(db: &Database, keep_id: &str, remove_ids: &[String]) -> AppResult<()> {
    if remove_ids.is_empty() {
        return Err(AppError::InvalidArgument(
            "a merge needs at least one document to remove".into(),
        ));
    }
    if remove_ids.iter().any(|id| id == keep_id) {
        return Err(AppError::InvalidArgument(
            "the document being kept cannot also be removed".into(),
        ));
    }

    let mut conn = lock(db)?;
    let tx = conn.transaction()?;

    require_documents(&tx, std::slice::from_ref(&keep_id.to_string()))?;
    require_documents(&tx, remove_ids)?;

    let placeholders = remove_ids
        .iter()
        .map(|_| "?")
        .collect::<Vec<_>>()
        .join(", ");

    // The marks move to the keeper.
    tx.execute(
        &format!("UPDATE annotations SET document_id = ?1 WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    tx.execute(
        &format!(
            "UPDATE annotation_search SET document_id = ?1 WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    tx.execute(
        &format!("UPDATE bookmarks SET document_id = ?1 WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    tx.execute(
        &format!(
            "UPDATE bookmark_folders SET document_id = ?1 WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    // Re-point saved words without colliding on (lemma, language, document_id, page_number);
    // drop any loser rows that already exist on the keeper (or an earlier-moved loser).
    tx.execute(
        &format!(
            "UPDATE OR IGNORE saved_words SET document_id = ?1 WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    tx.execute(
        &format!("DELETE FROM saved_words WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(remove_ids.iter().cloned()),
    )?;
    tx.execute(
        &format!("UPDATE notes SET document_id = ?1 WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;

    // The reading trail merges without overwriting the keeper's own entries.
    tx.execute(
        &format!(
            "INSERT OR IGNORE INTO bookmark_history (document_id, page_number, first_seen, last_seen, visits)
             SELECT ?1, page_number, first_seen, last_seen, visits
             FROM bookmark_history WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;

    // The collections and tags the losers carried are the keeper's too.
    tx.execute(
        &format!(
            "INSERT OR IGNORE INTO document_collections (document_id, collection_id, added_at)
             SELECT ?1, collection_id, added_at
             FROM document_collections WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;
    tx.execute(
        &format!(
            "INSERT OR IGNORE INTO document_tags (document_id, tag_id)
             SELECT ?1, tag_id
             FROM document_tags WHERE document_id IN ({placeholders})"
        ),
        rusqlite::params_from_iter(
            std::iter::once(keep_id.to_string()).chain(remove_ids.iter().cloned()),
        ),
    )?;

    // The keeper's own reading position wins, so the loser's is dropped
    // rather than merged: two positions for one document is not a position.
    tx.execute(
        &format!("DELETE FROM reading_progress WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(remove_ids.iter().cloned()),
    )?;
    tx.execute(
        &format!("DELETE FROM bookmark_history WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(remove_ids.iter().cloned()),
    )?;

    // The text of a removed book is the text of the keeper, so the keeper's
    // own index rows are kept and the losers' are dropped: a search hit on a
    // document that no longer exists is a data-retention bug.
    tx.execute(
        &format!("DELETE FROM search_index WHERE document_id IN ({placeholders})"),
        rusqlite::params_from_iter(remove_ids.iter().cloned()),
    )?;

    tx.execute(
        &format!("DELETE FROM documents WHERE id IN ({placeholders})"),
        rusqlite::params_from_iter(remove_ids.iter().cloned()),
    )?;

    tx.commit()?;
    Ok(())
}

// ── Missing files ────────────────────────────────────────────────────────

/// The documents whose file is no longer where the library says it is.
///
/// The existence check is a filesystem read, so it lives in
/// [`detect_missing_files_with`], which takes the check as an argument. A test
/// can therefore ask the question without touching the disk.
pub fn detect_missing_files(db: &Database) -> AppResult<Vec<MissingDocument>> {
    detect_missing_files_with(db, |path| std::path::Path::new(path).exists())
}

/// The documents whose file is gone, using a caller-supplied existence check.
pub fn detect_missing_files_with(
    db: &Database,
    exists: impl Fn(&str) -> bool,
) -> AppResult<Vec<MissingDocument>> {
    let rows: Vec<(String, String, String)> = {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT id, title, path FROM documents
             WHERE trashed_at IS NULL
             ORDER BY title ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    Ok(rows
        .into_iter()
        .filter(|(_, _, path)| !exists(path))
        .map(|(id, title, path)| MissingDocument { id, title, path })
        .collect())
}

// ── Statistics ───────────────────────────────────────────────────────────

/// The library statistics panel's data.
///
/// The counts are the *library's*, not the table's: a book in the trash is not
/// one the reader still has, so it is left out. The older [`stats`] command
/// counts every row, and the two can disagree by the size of the trash — the
/// panel is the one that answers "how many books do I have".
///
/// What is added on top of the old command is what the panel needs and the
/// old command never had: pages read, narration minutes, the reading streak,
/// the goal, and the year in review.
pub fn extended_stats(db: &Database) -> AppResult<ExtendedLibraryStats> {
    let base = stats(db)?;
    let (total_documents, total_pages, documents_read, documents_reading, documents_unread) = {
        let conn = lock(db)?;
        conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(pages), 0),
                    COALESCE(SUM(read_status = 'finished'), 0),
                    COALESCE(SUM(read_status = 'reading'), 0),
                    COALESCE(SUM(read_status = 'unread'), 0)
             FROM documents WHERE trashed_at IS NULL",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )?
    };
    let (pages_read, minutes_listened) = reading_totals(db)?;
    let streak = reading_streak(db)?;
    let goals = reading_goals(db)?;
    let days = day_series(db)?;

    Ok(ExtendedLibraryStats {
        total_documents,
        total_pages,
        total_annotations: base.total_annotations,
        total_bookmarks: base.total_bookmarks,
        total_collections: base.total_collections,
        total_tags: base.total_tags,
        documents_read,
        documents_reading,
        documents_unread,
        pages_read,
        minutes_listened,
        streak,
        goals,
        days,
    })
}

/// The pages read and the narration minutes across the library.
///
/// The pages are the fraction of each document the reader has been through:
/// a half-read 412-page book is 206 pages read, not 412 and not 1.
fn reading_totals(db: &Database) -> AppResult<(i64, i64)> {
    let conn = lock(db)?;
    let pages_read: i64 = conn.query_row(
        "SELECT COALESCE(SUM(CAST(ROUND(progress * pages) AS INTEGER)), 0)
         FROM documents WHERE trashed_at IS NULL",
        [],
        |row| row.get(0),
    )?;

    let milliseconds: i64 = conn.query_row(
        "SELECT COALESCE(SUM(c.duration_ms), 0)
         FROM audio_chunks c
         JOIN documents d ON d.id = c.document_id
         WHERE d.trashed_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    Ok((pages_read.max(0), minutes_from_milliseconds(milliseconds)))
}

/// Whole minutes, rounded up.
///
/// Written out rather than using `div_ceil`, which is still unstable for
/// signed integers. A reader who spent forty seconds listening has still spent
/// a minute of their morning on it, and rounding down would report real work
/// as no work at all.
fn minutes_from_milliseconds(milliseconds: i64) -> i64 {
    let ms = milliseconds.max(0);
    (ms + 59_999) / 60_000
}

/// One entry per day of the year in review, oldest first.
///
/// Every day in the window is present, including the days with nothing in
/// them: a year with four hundred reading days and three hundred empty ones
/// is the shape of the year, and a series that only listed the busy days
/// would hide the gaps.
fn day_series(db: &Database) -> AppResult<Vec<DayActivity>> {
    let mut documents_by_day: BTreeMap<String, i64> = BTreeMap::new();
    let mut minutes_by_day: BTreeMap<String, i64> = BTreeMap::new();
    {
        let conn = lock(db)?;
        {
            let mut stmt = conn.prepare(
                "SELECT substr(last_read_at, 1, 10) AS day, COUNT(*)
                 FROM documents
                 WHERE last_read_at IS NOT NULL AND trashed_at IS NULL
                 GROUP BY day",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?;
            for row in rows {
                let (day, count) = row?;
                documents_by_day.insert(day, count);
            }
        }
        {
            let mut stmt = conn.prepare(
                "SELECT substr(c.last_used_at, 1, 10) AS day, COALESCE(SUM(c.duration_ms), 0)
                 FROM audio_chunks c
                 JOIN documents d ON d.id = c.document_id
                 WHERE d.trashed_at IS NULL
                 GROUP BY day",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?;
            for row in rows {
                let (day, milliseconds) = row?;
                minutes_by_day.insert(day, minutes_from_milliseconds(milliseconds));
            }
        }
    }

    let last = chrono::Utc::now().date_naive();
    let first = last
        .checked_sub_signed(chrono::Duration::days(YEAR_IN_REVIEW_DAYS - 1))
        .ok_or_else(|| AppError::Other("the year in review reaches too far back".into()))?;

    let mut days = Vec::with_capacity(YEAR_IN_REVIEW_DAYS as usize);
    for offset in 0..YEAR_IN_REVIEW_DAYS {
        let date = first
            .checked_add_signed(chrono::Duration::days(offset))
            .expect("the window is inside the representable range")
            .format("%Y-%m-%d")
            .to_string();
        days.push(DayActivity {
            documents_read: documents_by_day.get(&date).copied().unwrap_or(0),
            minutes_listened: minutes_by_day.get(&date).copied().unwrap_or(0),
            date,
        });
    }
    Ok(days)
}

/// The reader's reading streak.
///
/// The days the reader read something, with the current and the longest run
/// derived from them — the same shape and the same rule the study suite uses,
/// reused rather than reinvented so the two panels cannot disagree.
pub fn reading_streak(db: &Database) -> AppResult<Streak> {
    let days: Vec<String> = {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT substr(last_read_at, 1, 10) AS day
             FROM documents
             WHERE last_read_at IS NOT NULL AND trashed_at IS NULL
             ORDER BY day ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<Vec<String>>>()?
    };
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    Ok(study::streak_from_days(&days, &today))
}

/// The reader's reading goal, and today's progress towards it.
pub fn reading_goals(db: &Database) -> AppResult<Goals> {
    let stored: Option<(u32, u32)> = {
        let conn = lock(db)?;
        conn.query_row(
            "SELECT target_documents, target_minutes
             FROM reading_goals WHERE period = 'daily'
             ORDER BY created_at ASC, id ASC LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?.max(0) as u32,
                    row.get::<_, i64>(1)?.max(0) as u32,
                ))
            },
        )
        .optional()?
    };

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let documents_read_today: i64 = {
        let conn = lock(db)?;
        conn.query_row(
            "SELECT COUNT(*) FROM documents
             WHERE substr(last_read_at, 1, 10) = ?1 AND trashed_at IS NULL",
            params![today],
            |row| row.get(0),
        )?
    };
    let minutes_read_today: i64 = {
        let conn = lock(db)?;
        let milliseconds: i64 = conn.query_row(
            "SELECT COALESCE(SUM(c.duration_ms), 0)
             FROM audio_chunks c
             JOIN documents d ON d.id = c.document_id
             WHERE substr(c.last_used_at, 1, 10) = ?1 AND d.trashed_at IS NULL",
            params![today],
            |row| row.get(0),
        )?;
        minutes_from_milliseconds(milliseconds)
    };

    Ok(Goals {
        daily_documents: stored.map(|(documents, _)| documents).unwrap_or(0),
        daily_minutes: stored.map(|(_, minutes)| minutes).unwrap_or(0),
        documents_read_today: documents_read_today.max(0) as u32,
        minutes_read_today: minutes_read_today.max(0) as u32,
    })
}

/// Sets the daily reading goal, replacing the previous one.
pub fn set_reading_goal(
    db: &Database,
    target_documents: u32,
    target_minutes: u32,
) -> AppResult<Goals> {
    let conn = lock(db)?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM reading_goals WHERE period = 'daily'
             ORDER BY created_at ASC, id ASC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()?;

    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE reading_goals SET target_documents = ?2, target_minutes = ?3 WHERE id = ?1",
                params![id, target_documents as i64, target_minutes as i64],
            )?;
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO reading_goals (id, period, target_documents, target_minutes)
                 VALUES (?1, 'daily', ?2, ?3)",
                params![id, target_documents as i64, target_minutes as i64],
            )?;
        }
    }
    drop(conn);
    reading_goals(db)
}

// ── Storage ──────────────────────────────────────────────────────────────

/// What the library is using on disk.
pub fn storage_usage(db: &Database) -> AppResult<StorageUsage> {
    let rows: Vec<(String, String, i64)> = {
        let conn = lock(db)?;
        let mut stmt = conn.prepare(
            "SELECT id, title, file_size FROM documents
             WHERE trashed_at IS NULL
             ORDER BY file_size DESC, title ASC, id ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, i64>(2)?))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };

    let total_bytes = rows.iter().map(|(_, _, bytes)| *bytes).sum();
    let documents: Vec<DocumentStorage> = rows
        .into_iter()
        .map(|(id, title, bytes)| DocumentStorage {
            id,
            title,
            bytes: bytes.max(0),
        })
        .collect();
    Ok(StorageUsage {
        total_bytes,
        document_count: documents.len() as i64,
        documents,
    })
}

// ── Grouping ─────────────────────────────────────────────────────────────

/// The documents, grouped by author.
pub fn group_by_author(db: &Database) -> AppResult<Vec<AuthorGroup>> {
    let documents = live_documents(db)?;
    let mut groups: Vec<AuthorGroup> = Vec::new();
    for document in documents {
        let author = document.author.trim().to_string();
        match groups.iter_mut().find(|group| group.author == author) {
            Some(group) => group.documents.push(document),
            None => groups.push(AuthorGroup {
                author,
                documents: vec![document],
            }),
        }
    }
    // Most books first, then by name, so the order is total.
    groups.sort_by(|a, b| {
        b.documents
            .len()
            .cmp(&a.documents.len())
            .then_with(|| a.author.cmp(&b.author))
    });
    Ok(groups)
}

/// The documents, grouped by series.
///
/// A series is inferred from the title's volume marker — `Book 3`, `Vol. II` —
/// so a document with no marker is a series of one.
pub fn group_by_series(db: &Database) -> AppResult<Vec<SeriesGroup>> {
    let documents = live_documents(db)?;
    let mut groups: Vec<SeriesGroup> = Vec::new();
    for document in documents {
        let parsed = split_series_title(&document.title);
        match groups
            .iter_mut()
            .find(|group| group.series == parsed.series)
        {
            Some(group) => group.documents.push(document),
            None => groups.push(SeriesGroup {
                series: parsed.series,
                documents: vec![document],
            }),
        }
    }
    for group in &mut groups {
        // Within a series, the volumes come in order; a document with no
        // volume goes last rather than pretending to be the first.
        group.documents.sort_by(|a, b| {
            let left = split_series_title(&a.title).volume;
            let right = split_series_title(&b.title).volume;
            match (left, right) {
                (Some(l), Some(r)) => l.cmp(&r).then_with(|| a.title.cmp(&b.title)),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => a.title.cmp(&b.title),
            }
        });
    }
    groups.sort_by(|a, b| a.series.cmp(&b.series));
    Ok(groups)
}

/// Every document that is in the library, ordered by title.
fn live_documents(db: &Database) -> AppResult<Vec<Document>> {
    let conn = lock(db)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {DOCUMENT_COLUMNS} FROM documents
         WHERE trashed_at IS NULL
         ORDER BY title ASC, id ASC"
    ))?;
    let rows = stmt.query_map([], map_document)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Splits a title into the series it belongs to and the volume within it.
///
/// The marker is the volume word — `book`, `volume`, `vol`, `part` — followed
/// by a number, in arabic or roman digits. A title with no marker is its own
/// series, which is what makes "Dune" a series of one and "Dune, Book 2" the
/// second volume of "Dune".
pub fn split_series_title(title: &str) -> SeriesTitle {
    let lower = title.to_ascii_lowercase();
    let bytes = lower.as_bytes();

    for keyword in ["volume", "vol", "book", "part", "bk"] {
        let mut from = 0usize;
        while let Some(found) = lower[from..].find(keyword) {
            let start = from + found;
            let end = start + keyword.len();
            let word_before = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
            let word_after = end >= bytes.len() || !bytes[end].is_ascii_alphanumeric();
            if word_before && word_after {
                let mut cursor = end;
                if cursor < bytes.len() && bytes[cursor] == b'.' {
                    cursor += 1;
                }
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                if let Some((length, volume)) = read_number(&lower[cursor..]) {
                    let marker_end = cursor + length;
                    let series = clean_series_name(&title[..start], &title[marker_end..]);
                    let series = if series.is_empty() {
                        title.trim().to_string()
                    } else {
                        series
                    };
                    return SeriesTitle {
                        series,
                        volume: Some(volume),
                    };
                }
            }
            from = end;
        }
    }

    SeriesTitle {
        series: title.trim().to_string(),
        volume: None,
    }
}

/// Reads a number at the start of `text`, in arabic or roman digits.
///
/// Returns the length of the number and its value.
fn read_number(text: &str) -> Option<(usize, u32)> {
    let bytes = text.as_bytes();
    let mut digits = 0usize;
    while digits < bytes.len() && bytes[digits].is_ascii_digit() {
        digits += 1;
    }
    if digits > 0 {
        let value = text[..digits].parse::<u32>().ok()?;
        return Some((digits, value));
    }

    let mut roman = 0usize;
    while roman < bytes.len()
        && matches!(bytes[roman], b'I' | b'V' | b'X' | b'L' | b'C' | b'D' | b'M')
    {
        roman += 1;
    }
    if roman == 0 {
        return None;
    }
    Some((roman, parse_roman(&text[..roman])?))
}

/// Reads a roman numeral.
fn parse_roman(text: &str) -> Option<u32> {
    let mut total = 0u32;
    let mut previous = 0u32;
    for character in text.chars().rev() {
        let value = match character {
            'I' => 1,
            'V' => 5,
            'X' => 10,
            'L' => 50,
            'C' => 100,
            'D' => 500,
            'M' => 1000,
            _ => return None,
        };
        if value < previous {
            total -= value;
        } else {
            total += value;
            previous = value;
        }
    }
    Some(total)
}

/// Joins the two halves of a title into a series name.
fn clean_series_name(before: &str, after: &str) -> String {
    let trimmed_before = before.trim_end_matches(|c: char| {
        c == ':' || c == '-' || c == '–' || c == '—' || c == ',' || c == '·' || c.is_whitespace()
    });
    let trimmed_after = after.trim_start_matches(|c: char| {
        c == ':' || c == '-' || c == '–' || c == '—' || c == ',' || c == '·' || c.is_whitespace()
    });
    let mut name = String::from(trimmed_before);
    if !name.is_empty() && !trimmed_after.is_empty() {
        name.push(' ');
    }
    name.push_str(trimmed_after);
    name.trim().to_string()
}

// ── Shelves ──────────────────────────────────────────────────────────────

/// The most recently added documents.
pub fn recent_documents(db: &Database, limit: Option<i64>) -> AppResult<Vec<Document>> {
    let limit = clamp_limit(limit).unwrap_or(50);
    let conn = lock(db)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {DOCUMENT_COLUMNS} FROM documents
         WHERE trashed_at IS NULL
         ORDER BY created_at DESC, id DESC
         LIMIT ?1"
    ))?;
    let rows = stmt.query_map(params![limit], map_document)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The documents the reader was part-way through, most recent first.
///
/// A document they finished, or one they never opened, is not on this shelf:
/// the shelf is for the books that are waiting for them.
pub fn continue_reading(db: &Database, limit: Option<i64>) -> AppResult<Vec<Document>> {
    let limit = clamp_limit(limit).unwrap_or(50);
    let conn = lock(db)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {DOCUMENT_COLUMNS} FROM documents
         WHERE trashed_at IS NULL
           AND last_read_at IS NOT NULL
           AND progress > 0.0 AND progress < 1.0
         ORDER BY last_read_at DESC, id DESC
         LIMIT ?1"
    ))?;
    let rows = stmt.query_map(params![limit], map_document)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

// ── Batch actions ────────────────────────────────────────────────────────

/// Tags several documents at once.
///
/// Every id is checked against the database *before* anything is written, so a
/// batch of a thousand ids that includes nine that do not exist does not
/// half-apply: it does nothing, and says which id was wrong.
///
/// The tag is created if it does not exist yet, so "tag these with `exam`"
/// works the first time the reader says it.
pub fn batch_tag(db: &Database, ids: &[String], tag: &str) -> AppResult<usize> {
    validate_batch(ids)?;
    let name = validate_name(tag, "tag")?;

    let conn = lock(db)?;
    require_documents(&conn, ids)?;

    let tag_id: Option<String> = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![name],
            |row| row.get(0),
        )
        .optional()?;
    let tag_id = match tag_id {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO tags (id, name, color) VALUES (?1, ?2, '#6366f1')",
                params![id, name],
            )?;
            id
        }
    };

    for id in ids {
        conn.execute(
            "INSERT OR IGNORE INTO document_tags (document_id, tag_id) VALUES (?1, ?2)",
            params![id, tag_id],
        )?;
    }
    Ok(ids.len())
}

/// Moves several documents to the trash at once.
///
/// "Delete" in the library means "flag it", so a batch delete is reversible:
/// the documents go to the trash and can be restored.
pub fn batch_delete(db: &Database, ids: &[String]) -> AppResult<usize> {
    validate_batch(ids)?;
    let conn = lock(db)?;
    require_documents(&conn, ids)?;

    for id in ids {
        conn.execute(
            "UPDATE documents
                SET trashed_at = COALESCE(trashed_at, datetime('now')),
                    updated_at = datetime('now')
              WHERE id = ?1",
            params![id],
        )?;
    }
    Ok(ids.len())
}

/// Moves several documents into one collection at once.
///
/// Each document ends up in that collection and nowhere else, which is what
/// "move" means; the collections it was in are given up.
pub fn batch_move(db: &Database, ids: &[String], collection_id: &str) -> AppResult<usize> {
    validate_batch(ids)?;
    let conn = lock(db)?;
    require_documents(&conn, ids)?;

    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collections WHERE id = ?1",
        params![collection_id],
        |r| r.get(0),
    )?;
    if exists == 0 {
        return Err(AppError::NotFound(format!("collection {collection_id}")));
    }

    for id in ids {
        conn.execute(
            "DELETE FROM document_collections WHERE document_id = ?1 AND collection_id != ?2",
            params![id, collection_id],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO document_collections (document_id, collection_id)
             VALUES (?1, ?2)",
            params![id, collection_id],
        )?;
    }
    Ok(ids.len())
}
