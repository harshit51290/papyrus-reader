//! Saved searches and search history (features 555 and 556).
//!
//! Both tables record the searches a reader runs rather than the results, and
//! both store a whole [`SearchDefinition`] in one column rather than flattening
//! it into columns. Flattening a scope into `scope_kind` / `document_id` /
//! `page` produces rows that represent states the type cannot — a page with no
//! document — and a saved search that reopens somewhere else is exactly that
//! bug arriving three weeks later.
//!
//! Two invariants worth stating because the schema enforces them:
//!
//! - A saved search's **name is unique**. Saving twice under a name already in
//!   use is refused rather than shadowing the first.
//! - A history row is keyed by the **case-folded query**, not by the run.
//!   Running the same search twice moves the row that is already there to the
//!   top and counts the run; it does not leave two copies of one question.

use rusqlite::{params, OptionalExtension};
use uuid::Uuid;

use crate::database::models::{SavedSearch, SearchDefinition, SearchHistoryEntry, SearchScope};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::search;

/// How many recent queries the history keeps.
///
/// A reader who searches all evening wants the last afternoon of questions, not
/// a year of them, and an unbounded list is a list nobody scrolls.
pub const HISTORY_LIMIT: usize = 50;

/// Saves a named search, or [`AppError::Duplicate`] if the name is taken.
pub fn save(db: &Database, name: &str, definition: &SearchDefinition) -> AppResult<SavedSearch> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidArgument(
            "a saved search needs a name".into(),
        ));
    }

    // Validated through the one query parser, so a search that could never run
    // cannot be saved. `save` is not a place to discover the reader mistyped.
    validate_searchable(definition)?;

    let id = Uuid::new_v4().to_string();
    let encoded = serde_json::to_string(definition)?;
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    match conn.execute(
        "INSERT INTO saved_searches (id, name, definition) VALUES (?1, ?2, ?3)",
        params![id, name, encoded],
    ) {
        Ok(_) => {}
        Err(rusqlite::Error::SqliteFailure(err, _))
            if err.code == rusqlite::ErrorCode::ConstraintViolation =>
        {
            return Err(AppError::Duplicate(format!(
                "a saved search named '{name}' already exists"
            )))
        }
        Err(e) => return Err(e.into()),
    }

    drop(conn);
    get(db, &id)
}

/// Fetches one saved search by id, or [`AppError::NotFound`].
pub fn get(db: &Database, id: &str) -> AppResult<SavedSearch> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let saved = read_saved(&conn, id)?;
    match saved {
        Some(saved) => Ok(saved),
        None => Err(AppError::NotFound(format!("saved search {id}"))),
    }
}

/// Lists saved searches, oldest first, so the reader's list is stable.
///
/// `created_at` has one-second resolution and two saves inside the same second
/// are ordinary, so `rowid` breaks the tie. It is the insertion order, which is
/// the only order a list of saved searches means anything by.
pub fn list(db: &Database) -> AppResult<Vec<SavedSearch>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, name, definition, created_at, updated_at \
         FROM saved_searches ORDER BY created_at ASC, rowid ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;

    rows.collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(id, name, encoded, created_at, updated_at)| {
            Ok(SavedSearch {
                definition: decode_definition(&encoded, "saved search")?,
                id,
                name,
                created_at,
                updated_at,
            })
        })
        .collect()
}

/// Deletes a saved search. Returns whether a row was actually removed.
pub fn delete(db: &Database, id: &str) -> AppResult<bool> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute("DELETE FROM saved_searches WHERE id = ?1", params![id])?;
    Ok(changed > 0)
}

/// Reads and decodes one saved-search row.
fn read_saved(conn: &rusqlite::Connection, id: &str) -> AppResult<Option<SavedSearch>> {
    let row = conn
        .query_row(
            "SELECT id, name, definition, created_at, updated_at \
             FROM saved_searches WHERE id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()?;

    let Some((id, name, encoded, created_at, updated_at)) = row else {
        return Ok(None);
    };

    Ok(Some(SavedSearch {
        definition: decode_definition(&encoded, "saved search")?,
        id,
        name,
        created_at,
        updated_at,
    }))
}

/// Records a query in the history, most recent first.
///
/// Returns the entry as it now stands, so the caller can render the updated
/// list without a second read.
pub fn record_history(
    db: &Database,
    definition: &SearchDefinition,
) -> AppResult<SearchHistoryEntry> {
    validate_searchable(definition)?;

    let query = definition.query.trim();
    // Case-folded here rather than by a SQL `COLLATE NOCASE`, which folds ASCII
    // only: a reader who types the same accented title twice should still get
    // one row.
    let query_key = query.to_lowercase();
    let scope = serde_json::to_string(&definition.scope)?;
    let id = Uuid::new_v4().to_string();

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    // The sequence is a monotonic counter, not a timestamp. Two runs inside the
    // same clock second are ordinary — a reader pressing Enter twice — and
    // ordering ties by timestamp would then put the older row first.
    let next_sequence: i64 = tx.query_row(
        "SELECT COALESCE(MAX(sequence), 0) + 1 FROM search_history",
        [],
        |row| row.get(0),
    )?;

    tx.execute(
        "INSERT INTO search_history (id, query, query_key, scope, sequence) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(query_key) DO UPDATE SET \
             query = excluded.query, \
             scope = excluded.scope, \
             sequence = excluded.sequence, \
             run_count = run_count + 1, \
             last_run_at = datetime('now')",
        params![id, query, query_key, scope, next_sequence],
    )?;

    // Trim to the cap in the same transaction, so the list is never observed
    // holding more than it should between the insert and the delete.
    tx.execute(
        "DELETE FROM search_history \
         WHERE sequence NOT IN (SELECT sequence FROM search_history \
                               ORDER BY sequence DESC LIMIT ?1)",
        params![HISTORY_LIMIT as i64],
    )?;

    tx.commit()?;

    let entry = read_history(&conn, &query_key)?
        .ok_or_else(|| AppError::Other("history entry vanished after insert".into()))?;
    Ok(entry)
}

/// Lists recent queries, most recent first.
pub fn history(db: &Database, limit: Option<i64>) -> AppResult<Vec<SearchHistoryEntry>> {
    let cap = limit
        .filter(|l| *l > 0)
        .map(|l| l.min(HISTORY_LIMIT as i64))
        .unwrap_or(HISTORY_LIMIT as i64);

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, query, scope, created_at, last_run_at, run_count \
         FROM search_history ORDER BY sequence DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![cap], |row| {
        Ok(HistoryRow {
            id: row.get(0)?,
            query: row.get(1)?,
            scope: row.get(2)?,
            created_at: row.get(3)?,
            last_run_at: row.get(4)?,
            run_count: row.get(5)?,
        })
    })?;

    rows.map(|row| {
        let row = row?;
        Ok(SearchHistoryEntry {
            id: row.id,
            query: row.query,
            scope: decode_scope(&row.scope)?,
            created_at: row.created_at,
            last_run_at: row.last_run_at,
            run_count: row.run_count,
        })
    })
    .collect()
}

/// One raw history row, read by name rather than by column position.
struct HistoryRow {
    id: String,
    query: String,
    scope: String,
    created_at: String,
    last_run_at: String,
    run_count: i64,
}

/// Empties the history. Returns how many rows were removed.
pub fn clear_history(db: &Database) -> AppResult<usize> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let removed = conn.execute("DELETE FROM search_history", [])?;
    Ok(removed)
}

fn read_history(
    conn: &rusqlite::Connection,
    query_key: &str,
) -> AppResult<Option<SearchHistoryEntry>> {
    let row = conn
        .query_row(
            "SELECT id, query, scope, created_at, last_run_at, run_count \
             FROM search_history WHERE query_key = ?1",
            params![query_key],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            },
        )
        .optional()?;

    let Some((id, query, scope, created_at, last_run_at, run_count)) = row else {
        return Ok(None);
    };

    Ok(Some(SearchHistoryEntry {
        id,
        query,
        scope: decode_scope(&scope)?,
        created_at,
        last_run_at,
        run_count,
    }))
}

fn decode_scope(encoded: &str) -> AppResult<SearchScope> {
    Ok(serde_json::from_str(encoded)?)
}

fn decode_definition(encoded: &str, what: &str) -> AppResult<SearchDefinition> {
    serde_json::from_str(encoded)
        .map_err(|_| AppError::Other(format!("{what} is stored unreadably")))
}

/// Rejects a query that could never produce results, so neither table fills up
/// with entries the reader can do nothing with.
fn validate_searchable(definition: &SearchDefinition) -> AppResult<()> {
    let parsed = search::parse_query(&definition.query)?;
    if parsed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }
    if definition.options.regex {
        return Err(AppError::InvalidArgument(
            "regex search is not supported by the FTS5 index".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::{CreateDocumentParams, SearchOptions, SearchTarget};

    fn definition(query: &str) -> SearchDefinition {
        SearchDefinition {
            query: query.into(),
            ..Default::default()
        }
    }

    fn scope_of(document_id: &str, page_number: i64) -> SearchScope {
        SearchScope::Page {
            document_id: document_id.into(),
            page_number,
        }
    }

    // ── 555 · saved searches ────────────────────────────────────────────

    #[test]
    fn a_saved_search_round_trips_with_its_scope_and_options() {
        let db = Database::open_in_memory().unwrap();
        let asked = SearchDefinition {
            query: "author:smith entropy".into(),
            scope: scope_of("doc-7", 12),
            target: crate::database::models::SearchTarget::Text,
            options: crate::database::models::SearchOptions {
                case_sensitive: true,
                limit: Some(25),
                ..Default::default()
            },
        };

        let saved = save(&db, "  Smith on entropy  ", &asked).unwrap();

        assert_eq!(saved.name, "Smith on entropy", "the name is trimmed");
        assert_eq!(
            saved.definition, asked,
            "recalling a saved search must re-run the identical query"
        );
        assert_eq!(get(&db, &saved.id).unwrap(), saved);
    }

    #[test]
    fn saved_searches_come_back_oldest_first() {
        let db = Database::open_in_memory().unwrap();
        let first = save(&db, "First", &definition("alpha")).unwrap();
        let second = save(&db, "Second", &definition("beta")).unwrap();

        let listed = list(&db).unwrap();
        assert_eq!(
            listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec![first.id.as_str(), second.id.as_str()]
        );
    }

    #[test]
    fn saving_twice_under_one_name_is_refused() {
        let db = Database::open_in_memory().unwrap();
        save(&db, "Physics", &definition("first")).unwrap();

        let err = save(&db, "Physics", &definition("second")).unwrap_err();
        assert!(
            matches!(err, AppError::Duplicate(_)),
            "expected Duplicate, got {err:?}"
        );

        // The first one is untouched: a refused save must not shadow it.
        let listed = list(&db).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].definition.query, "first");
    }

    #[test]
    fn a_saved_search_needs_a_name() {
        let db = Database::open_in_memory().unwrap();
        for blank in ["", "   ", "\t"] {
            let err = save(&db, blank, &definition("dune")).unwrap_err();
            assert!(matches!(err, AppError::InvalidArgument(_)), "{blank:?}");
        }
        assert!(list(&db).unwrap().is_empty());
    }

    #[test]
    fn a_search_that_could_never_run_is_not_saved() {
        let db = Database::open_in_memory().unwrap();

        assert!(matches!(
            save(&db, "Empty", &definition("   ")).unwrap_err(),
            AppError::InvalidArgument(_)
        ));
        assert!(matches!(
            save(&db, "NoValue", &definition("author:")).unwrap_err(),
            AppError::InvalidArgument(_)
        ));

        let regex = SearchDefinition {
            query: "t.*t".into(),
            options: crate::database::models::SearchOptions {
                regex: true,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(matches!(
            save(&db, "Regex", &regex).unwrap_err(),
            AppError::InvalidArgument(_)
        ));

        assert!(
            list(&db).unwrap().is_empty(),
            "nothing that cannot run should be stored"
        );
    }

    #[test]
    fn a_field_query_can_be_saved_and_reads_back_as_written() {
        let db = Database::open_in_memory().unwrap();
        let asked = definition("author:smith title:physics");
        save(&db, "Physics by Smith", &asked).unwrap();

        let recalled = list(&db).unwrap().remove(0);
        let parsed = search::parse_query(&recalled.definition.query).unwrap();
        assert_eq!(parsed.free_text, "");
        assert_eq!(parsed.filters.len(), 2);
    }

    #[test]
    fn deleting_a_saved_search_reports_whether_it_removed_anything() {
        let db = Database::open_in_memory().unwrap();
        let saved = save(&db, "Physics", &definition("dune")).unwrap();

        assert!(delete(&db, &saved.id).unwrap());
        assert!(!delete(&db, &saved.id).unwrap(), "second delete is a no-op");
        assert!(list(&db).unwrap().is_empty());
        assert!(matches!(
            get(&db, &saved.id).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    // ── 556 · search history ────────────────────────────────────────────

    #[test]
    fn history_comes_back_most_recent_first() {
        let db = Database::open_in_memory().unwrap();
        record_history(&db, &definition("alpha")).unwrap();
        record_history(&db, &definition("beta")).unwrap();
        record_history(&db, &definition("gamma")).unwrap();

        let entries = history(&db, None).unwrap();
        assert_eq!(
            entries.iter().map(|e| e.query.as_str()).collect::<Vec<_>>(),
            vec!["gamma", "beta", "alpha"]
        );
    }

    #[test]
    fn re_running_a_query_moves_it_to_the_top_and_counts_the_run() {
        let db = Database::open_in_memory().unwrap();
        record_history(&db, &definition("alpha")).unwrap();
        record_history(&db, &definition("beta")).unwrap();

        let repeated = record_history(&db, &definition("alpha")).unwrap();

        let entries = history(&db, None).unwrap();
        assert_eq!(entries.len(), 2, "a repeat must not add a second row");
        assert_eq!(entries[0].query, "alpha", "and it must be the most recent");
        assert_eq!(entries[0].run_count, 2);
        assert_eq!(repeated.run_count, 2);
    }

    #[test]
    fn deduplication_ignores_case_and_surrounding_space() {
        let db = Database::open_in_memory().unwrap();
        record_history(&db, &definition("Dune")).unwrap();
        record_history(&db, &definition("  dune  ")).unwrap();
        record_history(&db, &definition("DUNE")).unwrap();

        let entries = history(&db, None).unwrap();
        assert_eq!(entries.len(), 1, "one question, one row");
        assert_eq!(entries[0].run_count, 3);
        // The text shown is the most recent spelling of it.
        assert_eq!(entries[0].query, "DUNE");
    }

    #[test]
    fn deduplication_folds_accents_too() {
        // SQLite's NOCASE folds ASCII only, so a key built by the database would
        // leave two rows for this.
        let db = Database::open_in_memory().unwrap();
        record_history(&db, &definition("Émile")).unwrap();
        record_history(&db, &definition("émile")).unwrap();

        assert_eq!(history(&db, None).unwrap().len(), 1);
    }

    #[test]
    fn history_remembers_the_scope_it_was_run_in() {
        let db = Database::open_in_memory().unwrap();
        let asked = SearchDefinition {
            query: "entropy".into(),
            scope: scope_of("doc-3", 42),
            ..Default::default()
        };
        record_history(&db, &asked).unwrap();

        let entries = history(&db, None).unwrap();
        assert_eq!(entries[0].scope, scope_of("doc-3", 42));
    }

    #[test]
    fn history_is_capped_and_drops_the_oldest() {
        let db = Database::open_in_memory().unwrap();
        for n in 0..(HISTORY_LIMIT as i64 + 10) {
            record_history(&db, &definition(&format!("query {n}"))).unwrap();
        }

        let entries = history(&db, None).unwrap();
        assert_eq!(entries.len(), HISTORY_LIMIT);
        assert_eq!(
            entries[0].query,
            format!("query {}", HISTORY_LIMIT as i64 + 9),
            "the newest survives"
        );
        assert_eq!(
            entries[HISTORY_LIMIT - 1].query,
            "query 10",
            "the oldest were trimmed"
        );

        // The *stored* rows are capped, not merely the read of them. A read
        // limit alone would leave the table growing for the life of the library.
        let stored: i64 = db
            .conn()
            .lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM search_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(stored as usize, HISTORY_LIMIT);
    }

    #[test]
    fn the_history_limit_cannot_be_widened_by_a_caller() {
        let db = Database::open_in_memory().unwrap();
        for n in 0..(HISTORY_LIMIT as i64 + 5) {
            record_history(&db, &definition(&format!("q{n}"))).unwrap();
        }

        assert_eq!(history(&db, Some(100_000)).unwrap().len(), HISTORY_LIMIT);
        assert_eq!(history(&db, Some(3)).unwrap().len(), 3);
    }

    #[test]
    fn clearing_the_history_empties_it_and_reports_the_count() {
        let db = Database::open_in_memory().unwrap();
        record_history(&db, &definition("alpha")).unwrap();
        record_history(&db, &definition("beta")).unwrap();

        assert_eq!(clear_history(&db).unwrap(), 2);
        assert!(history(&db, None).unwrap().is_empty());
        assert_eq!(clear_history(&db).unwrap(), 0, "a second clear is a no-op");
    }

    #[test]
    fn an_unrunnable_query_is_not_recorded() {
        let db = Database::open_in_memory().unwrap();

        assert!(matches!(
            record_history(&db, &definition("  ")).unwrap_err(),
            AppError::InvalidArgument(_)
        ));
        assert!(matches!(
            record_history(&db, &definition("author:")).unwrap_err(),
            AppError::InvalidArgument(_)
        ));
        assert!(history(&db, None).unwrap().is_empty());
    }

    #[test]
    fn saved_searches_and_history_are_independent() {
        let db = Database::open_in_memory().unwrap();
        save(&db, "Physics", &definition("dune")).unwrap();
        record_history(&db, &definition("dune")).unwrap();
        record_history(&db, &definition("physics")).unwrap();

        clear_history(&db).unwrap();

        assert_eq!(
            list(&db).unwrap().len(),
            1,
            "clearing history is not clearing saves"
        );
    }

    // ── recalling what was saved or run ────────────────────────────────

    /// A library holding one book, indexed, plus its id.
    fn seeded_library() -> (Database, String) {
        let db = Database::open_in_memory().unwrap();
        let doc = crate::services::library::create(
            &db,
            CreateDocumentParams {
                title: "A Brief History of Time".into(),
                author: "Stephen Hawking".into(),
                path: "/t.pdf".into(),
                hash: "h".into(),
                pages: 1,
                file_size: 10,
                cover_path: None,
                subject: None,
                keywords: None,
                creator: None,
                producer: None,
            },
        )
        .unwrap();
        search::index_document(&db, &doc.id, &[(1, "the expanding universe".to_string())]).unwrap();
        (db, doc.id)
    }

    #[test]
    fn recalling_a_saved_search_runs_the_same_query() {
        let (db, _) = seeded_library();
        let asked = SearchDefinition {
            query: "author:hawking".into(),
            scope: SearchScope::Library,
            ..Default::default()
        };

        let saved = save(&db, "By author", &asked).unwrap();
        let recalled = list(&db).unwrap().remove(0);
        assert_eq!(recalled, saved);

        let response = search::search(&db, &recalled.definition).unwrap();
        assert_eq!(
            response.total_documents, 1,
            "a saved search that finds nothing on recall is not a saved search"
        );
    }

    #[test]
    fn recalling_a_history_entry_returns_the_reader_to_where_they_were() {
        // A history entry keeps the query and the scope rather than the whole
        // definition, so recalling one means rebuilding the definition from the
        // two. That is the contract this pins: the rebuilt search reaches the
        // same place the reader was.
        let (db, id) = seeded_library();
        let asked = SearchDefinition {
            query: "expanding".into(),
            scope: SearchScope::Page {
                document_id: id.clone(),
                page_number: 1,
            },
            ..Default::default()
        };
        record_history(&db, &asked).unwrap();

        let recalled = history(&db, None).unwrap().remove(0);
        assert_eq!(recalled.query, asked.query);
        assert_eq!(recalled.scope, asked.scope);

        let rebuilt = SearchDefinition {
            query: recalled.query,
            scope: recalled.scope,
            target: SearchTarget::Text,
            options: SearchOptions::default(),
        };
        let response = search::search(&db, &rebuilt).unwrap();
        assert_eq!(response.total_hits, 1);
        assert_eq!(response.groups[0].document_id, id);
    }
}
