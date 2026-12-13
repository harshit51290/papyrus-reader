//! Bookmarks and reading positions (features 508–517).
//!
//! A bookmark is a *place in a document* the reader wants to come back to. The
//! blueprint asks for several kinds of it, and they are all the same kind of
//! thing, so they share one table and one [`crate::database::models::BookmarkKind`]
//! discriminator rather than three tables.
//!
//! Two things are deliberately *not* bookmarks:
//!
//! - The **reading history** (feature 517) is a trail of pages the reader has
//!   been on, not a set of places they chose to keep. It is an event log, so it
//!   has its own table with one row per page.
//! - The **reading progress** row already holds the document's current page and
//!   zoom. The auto-bookmark holds the position *within* the page, which the
//!   progress row has no column for.
//!
//! The geometry is a fraction of the page, not a pixel count, for the same
//! reason the annotation rectangles are: pixels are correct for exactly one
//! moment of one zoom level.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, OptionalExtension};

use crate::database::models::{
    Bookmark, BookmarkFolder, BookmarkKind, CreateBookmarkFolderParams, CreateBookmarkParams,
    ReadingPosition, UpdateBookmarkParams,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};

/// The default bookmark colour.
pub const DEFAULT_COLOR: &str = "#6366f1";

/// How many pages of reading history a document keeps.
///
/// A long book has hundreds of pages, and a reader who scrolls the whole thing
/// would otherwise leave a trail no one reads. The cap keeps the trail to the
/// recent past, which is the part anyone looks at.
pub const HISTORY_LIMIT: i64 = 200;

/// Columns selected for every [`Bookmark`] read, in the struct's field order.
const BOOKMARK_COLUMNS: &str = "id, document_id, page_number, title, note, color, kind, \
     folder_id, y_offset, created_at, updated_at";

/// The same select-and-fold as every other read, without a folder filter.
///
/// The panel shows the whole set grouped on screen. Filtering to one folder
/// per read and stitching the groups together in the UI would mean a round trip
/// per group to assemble one list.
pub fn list_all(db: &Database, document_id: &str) -> AppResult<Vec<Bookmark>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {BOOKMARK_COLUMNS} FROM bookmarks \
         WHERE document_id = ?1 AND kind != 'auto' \
         ORDER BY page_number ASC, y_offset ASC, created_at ASC, id ASC"
    ))?;
    let rows = stmt.query_map(params![document_id], map_bookmark)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn map_bookmark(row: &rusqlite::Row<'_>) -> rusqlite::Result<Bookmark> {
    let kind: String = row.get(6)?;
    Ok(Bookmark {
        id: row.get(0)?,
        document_id: row.get(1)?,
        page_number: row.get(2)?,
        title: row.get(3)?,
        note: row.get(4)?,
        color: row.get(5)?,
        kind: BookmarkKind::parse(&kind),
        folder_id: row.get(7)?,
        y_offset: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

/// Whether a value is `#rgb`, `#rrggbb` or `#rrggbbaa`.
fn is_hex_colour(value: &str) -> bool {
    let Some(hex) = value.strip_prefix('#') else {
        return false;
    };
    matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// Normalises a colour, rejecting anything that is not a hex value.
///
/// The colour reaches the DOM as a CSS custom property, so this is a
/// correctness check rather than tidiness. The same rule is applied in the
/// annotation service, and both are needed: the browser build never reaches
/// Rust.
fn validate_colour(value: &str) -> AppResult<String> {
    let trimmed = value.trim();
    if is_hex_colour(trimmed) {
        Ok(trimmed.to_ascii_lowercase())
    } else {
        Err(AppError::InvalidArgument(format!(
            "colour {value:?} is not a hex colour"
        )))
    }
}

/// Clamps a position within the page to the unit interval.
fn clamp_offset(value: f64) -> AppResult<f64> {
    if !value.is_finite() {
        return Err(AppError::InvalidArgument(
            "y_offset must be a finite number".into(),
        ));
    }
    Ok(value.clamp(0.0, 1.0))
}

// ── Queries ───────────────────────────────────────────────────────────

/// Lists a document's bookmarks.
///
/// The auto-bookmark is excluded unless it is asked for: it is bookkeeping, and
/// a reader listing their bookmarks wants the places they chose.
pub fn list(
    db: &Database,
    document_id: &str,
    include_auto: bool,
    folder_id: Option<&str>,
) -> AppResult<Vec<Bookmark>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut sql = format!("SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE document_id = ?1");
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(document_id.to_string())];

    if !include_auto {
        sql.push_str(" AND kind != 'auto'");
    }
    match folder_id {
        Some(folder) => {
            sql.push_str(&format!(" AND folder_id = ?{}", args.len() + 1));
            args.push(Box::new(folder.to_string()));
        }
        None => {
            // `None` means the unfiled bookmarks, which is a real group the
            // panel shows. A separate query for "no folder" would be a second
            // round trip for the same rows.
            sql.push_str(" AND folder_id IS NULL");
        }
    }

    // Page order, then top to bottom on the page, then creation order so two
    // bookmarks on the same spot keep a stable order between reads.
    sql.push_str(" ORDER BY page_number ASC, y_offset ASC, created_at ASC, id ASC");

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(refs.as_slice(), map_bookmark)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Fetches one bookmark, or `NotFound`.
pub fn get(db: &Database, id: &str) -> AppResult<Bookmark> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row(
        &format!("SELECT {BOOKMARK_COLUMNS} FROM bookmarks WHERE id = ?1"),
        params![id],
        map_bookmark,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("bookmark {id}")))
}

/// The bookmark the app keeps for the reader's current position (feature 515).
pub fn auto_position(db: &Database, document_id: &str) -> AppResult<Option<Bookmark>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(conn
        .query_row(
            &format!(
                "SELECT {BOOKMARK_COLUMNS} FROM bookmarks \
                 WHERE document_id = ?1 AND kind = 'auto'"
            ),
            params![document_id],
            map_bookmark,
        )
        .optional()?)
}

/// How many bookmarks are on each page, for the rail's markers (feature 149).
pub fn page_counts(db: &Database, document_id: &str) -> AppResult<BTreeMap<i64, i64>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT page_number, COUNT(*) FROM bookmarks \
         WHERE document_id = ?1 AND kind != 'auto' GROUP BY page_number",
    )?;
    let rows = stmt.query_map(params![document_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Lists a document's folders (feature 510).
pub fn list_folders(db: &Database, document_id: &str) -> AppResult<Vec<BookmarkFolder>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT f.id, f.document_id, f.name, f.color, f.parent_id, f.created_at, \
                (SELECT COUNT(*) FROM bookmarks b WHERE b.folder_id = f.id AND b.kind != 'auto') \
         FROM bookmark_folders f WHERE f.document_id = ?1 ORDER BY f.name ASC, f.id ASC",
    )?;
    let rows = stmt.query_map(params![document_id], |row| {
        Ok(BookmarkFolder {
            id: row.get(0)?,
            document_id: row.get(1)?,
            name: row.get(2)?,
            color: row.get(3)?,
            parent_id: row.get(4)?,
            created_at: row.get(5)?,
            bookmark_count: row.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// ── Mutations ─────────────────────────────────────────────────────────

/// Creates a bookmark.
///
/// # Errors
/// [`AppError::InvalidArgument`] for a page below 1, a non-hex colour, or a
/// position that is not a finite number.
pub fn create(db: &Database, p: CreateBookmarkParams) -> AppResult<Bookmark> {
    if p.document_id.trim().is_empty() {
        return Err(AppError::InvalidArgument("document_id is required".into()));
    }
    if p.page_number < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }

    let kind = p.kind.unwrap_or(BookmarkKind::Named);
    let color = match p.color.as_deref() {
        Some(c) if !c.trim().is_empty() => validate_colour(c)?,
        _ => DEFAULT_COLOR.to_string(),
    };
    let y_offset = clamp_offset(p.y_offset.unwrap_or(0.0))?;
    let title = p.title.unwrap_or_default();
    let note = p.note.unwrap_or_default();
    let id = uuid::Uuid::new_v4().to_string();

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO bookmarks (id, document_id, page_number, title, note, color, kind, \
             folder_id, y_offset, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, datetime('now'))",
        params![
            id,
            p.document_id,
            p.page_number,
            title,
            note,
            color,
            kind.as_str(),
            p.folder_id,
            y_offset
        ],
    )?;

    tx.commit()?;
    drop(conn);

    get(db, &id)
}

/// Applies a partial update (features 509, 510, 513).
pub fn update(db: &Database, id: &str, patch: UpdateBookmarkParams) -> AppResult<Bookmark> {
    let before = get(db, id)?;

    let title = patch.title.unwrap_or_else(|| before.title.clone());
    let note = patch.note.unwrap_or_else(|| before.note.clone());
    let color = match patch.color {
        Some(c) => validate_colour(&c)?,
        None => before.color.clone(),
    };
    let y_offset = match patch.y_offset {
        Some(y) => clamp_offset(y)?,
        None => before.y_offset,
    };
    // `unfile` wins over `folder_id`: a caller that asks to unfile has said
    // what it wants, and a folder id alongside it would be a contradiction.
    let (folder_id, unfile) = match (patch.unfile, patch.folder_id) {
        (true, _) => (None, true),
        (false, Some(f)) => (Some(f), false),
        (false, None) => (before.folder_id.clone(), false),
    };

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    if unfile {
        conn.execute(
            "UPDATE bookmarks SET title = ?2, note = ?3, color = ?4, y_offset = ?5, \
                 folder_id = NULL, updated_at = datetime('now') WHERE id = ?1",
            params![id, title, note, color, y_offset],
        )?;
    } else {
        conn.execute(
            "UPDATE bookmarks SET title = ?2, note = ?3, color = ?4, y_offset = ?5, \
                 folder_id = ?6, updated_at = datetime('now') WHERE id = ?1",
            params![id, title, note, color, y_offset, folder_id],
        )?;
    }
    drop(conn);

    get(db, id)
}

/// Deletes a bookmark.
pub fn delete(db: &Database, id: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute("DELETE FROM bookmarks WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("bookmark {id}")));
    }
    Ok(())
}

/// Sets the one-click star for a page (feature 511).
///
/// Idempotent: the caller says whether the page should be starred, and this
/// makes it so. A star that toggles on its own would be a different operation
/// every time it was called, and a double-click would leave the page in a
/// state nobody asked for.
///
/// The star only ever removes what the star itself made. A bookmark the reader
/// named carries their title and their note, and clicking the star beside it
/// must not throw that away.
pub fn set_quick(
    db: &Database,
    document_id: &str,
    page_number: i64,
    starred: bool,
) -> AppResult<Option<Bookmark>> {
    if page_number < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }

    if !starred {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "DELETE FROM bookmarks WHERE document_id = ?1 AND page_number = ?2 AND kind = 'quick'",
            params![document_id, page_number],
        )?;
        return Ok(None);
    }

    // Already starred: return the existing one rather than making a second.
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let existing = conn
            .query_row(
                "SELECT id FROM bookmarks WHERE document_id = ?1 AND page_number = ?2 AND kind = 'quick'",
                params![document_id, page_number],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        if let Some(id) = existing {
            drop(conn);
            return Ok(Some(get(db, &id)?));
        }
    }

    let title = format!("Page {page_number}");
    create(
        db,
        CreateBookmarkParams {
            document_id: document_id.to_string(),
            page_number,
            title: Some(title),
            kind: Some(BookmarkKind::Quick),
            ..Default::default()
        },
    )
    .map(Some)
}

/// Records the position the app keeps for the reader (feature 515).
///
/// One row per document, updated in place. The reader's position is a single
/// fact that changes, not a list of facts that accumulate, so a row that is
/// rewritten is the honest shape for it.
pub fn set_auto_position(
    db: &Database,
    document_id: &str,
    page_number: i64,
    y_offset: f64,
) -> AppResult<Bookmark> {
    if page_number < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }
    let y_offset = clamp_offset(y_offset)?;

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM bookmarks WHERE document_id = ?1 AND kind = 'auto'",
            params![document_id],
            |r| r.get(0),
        )
        .optional()?;

    let id = match existing {
        Some(id) => {
            conn.execute(
                "UPDATE bookmarks SET page_number = ?2, y_offset = ?3, updated_at = datetime('now') \
                 WHERE id = ?1",
                params![id, page_number, y_offset],
            )?;
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO bookmarks (id, document_id, page_number, title, color, kind, y_offset, updated_at) \
                 VALUES (?1, ?2, ?3, '', ?4, 'auto', ?5, datetime('now'))",
                params![id, document_id, page_number, DEFAULT_COLOR, y_offset],
            )?;
            id
        }
    };
    drop(conn);

    get(db, &id)
}

/// Records that the reader was on a page (feature 517).
///
/// Idempotent in the sense that matters: the same page visited twice is one
/// row with two visits, not two rows. A trail of a 583-page book is otherwise
/// 583 rows the moment the reader scrolls to the end.
pub fn record_visit(db: &Database, document_id: &str, page_number: i64) -> AppResult<()> {
    if page_number < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO bookmark_history (document_id, page_number, visits) VALUES (?1, ?2, 1) \
         ON CONFLICT(document_id, page_number) DO UPDATE SET \
             visits = visits + 1, last_seen = datetime('now')",
        params![document_id, page_number],
    )?;

    // Trim the trail to the most recent pages. The subquery keeps the newest
    // `HISTORY_LIMIT` rows and everything else goes.
    tx.execute(
        "DELETE FROM bookmark_history WHERE document_id = ?1 AND page_number NOT IN ( \
             SELECT page_number FROM bookmark_history WHERE document_id = ?1 \
             ORDER BY last_seen DESC LIMIT ?2)",
        params![document_id, HISTORY_LIMIT],
    )?;

    tx.commit()?;
    Ok(())
}

/// The reader's reading trail (feature 517), most recent first.
pub fn history(
    db: &Database,
    document_id: &str,
    limit: Option<i64>,
) -> AppResult<Vec<ReadingPosition>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let limit = limit.unwrap_or(50).clamp(1, HISTORY_LIMIT);

    let mut stmt = conn.prepare(
        "SELECT page_number, first_seen, last_seen, visits FROM bookmark_history \
         WHERE document_id = ?1 ORDER BY last_seen DESC, page_number DESC LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![document_id, limit], |row| {
        Ok(ReadingPosition {
            page_number: row.get(0)?,
            first_seen: row.get(1)?,
            last_seen: row.get(2)?,
            visits: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Creates a bookmark folder (feature 510).
pub fn create_folder(db: &Database, p: CreateBookmarkFolderParams) -> AppResult<BookmarkFolder> {
    if p.document_id.trim().is_empty() {
        return Err(AppError::InvalidArgument("document_id is required".into()));
    }
    let name = p.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::InvalidArgument("a folder needs a name".into()));
    }
    let color = match p.color.as_deref() {
        Some(c) if !c.trim().is_empty() => validate_colour(c)?,
        _ => DEFAULT_COLOR.to_string(),
    };
    let id = uuid::Uuid::new_v4().to_string();

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO bookmark_folders (id, document_id, name, color, parent_id) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, p.document_id, name, color, p.parent_id],
    )?;
    drop(conn);

    Ok(BookmarkFolder {
        id,
        document_id: p.document_id,
        name,
        color,
        parent_id: p.parent_id,
        created_at: String::new(),
        bookmark_count: 0,
    })
}

/// Deletes a folder (feature 510).
///
/// The bookmarks inside are filed rather than destroyed: the database's
/// `ON DELETE SET NULL` does it, and a reader who tidies up a folder did not
/// ask to lose the places they marked.
pub fn delete_folder(db: &Database, id: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute("DELETE FROM bookmark_folders WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("bookmark folder {id}")));
    }
    Ok(())
}

/// The bookmarks on one page, for the rail's markers.
pub fn for_page(db: &Database, document_id: &str, page: i64) -> AppResult<Vec<Bookmark>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, document_id, page_number, title, note, color, kind, folder_id, y_offset, \
                created_at, updated_at FROM bookmarks \
         WHERE document_id = ?1 AND page_number = ?2 AND kind != 'auto' \
         ORDER BY y_offset ASC, created_at ASC",
    )?;
    let rows = stmt.query_map(params![document_id, page], map_bookmark)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Folds a list of bookmarks into per-page counts.
///
/// The frontend needs the same shape for the rail's markers on both the
/// desktop and the browser build, and computing it in one place keeps the two
/// from drifting.
pub fn counts_from(bookmarks: &[Bookmark]) -> BTreeMap<i64, i64> {
    let mut counts: HashMap<i64, i64> = HashMap::new();
    for bookmark in bookmarks {
        if bookmark.kind == BookmarkKind::Auto {
            continue;
        }
        *counts.entry(bookmark.page_number).or_insert(0) += 1;
    }
    counts.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        db: Database,
        document_id: String,
    }

    impl Fixture {
        fn new() -> Self {
            let db = Database::open_in_memory().unwrap();
            let conn = db.conn().lock().unwrap();
            conn.execute(
                "INSERT INTO documents (id, title, path, hash) VALUES ('doc', 'Book', '/b.pdf', 'h')",
                [],
            )
            .unwrap();
            drop(conn);
            Self {
                db,
                document_id: "doc".to_string(),
            }
        }

        /// A second document, for the tests that check scoping.
        fn other_document(&self) -> String {
            let conn = self.db.conn().lock().unwrap();
            conn.execute(
                "INSERT OR IGNORE INTO documents (id, title, path, hash) \
                 VALUES ('other', 'Other', '/o.pdf', 'h2')",
                [],
            )
            .unwrap();
            drop(conn);
            "other".to_string()
        }

        fn create(&self, page: i64, title: &str) -> Bookmark {
            create(
                &self.db,
                CreateBookmarkParams {
                    document_id: self.document_id.clone(),
                    page_number: page,
                    title: Some(title.to_string()),
                    ..Default::default()
                },
            )
            .unwrap()
        }
    }

    // -- create -----------------------------------------------------------

    #[test]
    fn creates_a_named_bookmark() {
        let f = Fixture::new();
        let b = f.create(12, "Chapter three");

        assert_eq!(b.page_number, 12);
        assert_eq!(b.title, "Chapter three");
        assert_eq!(b.kind, BookmarkKind::Named);
        assert_eq!(b.color, DEFAULT_COLOR);
        assert_eq!(b.y_offset, 0.0);
        assert_eq!(b.folder_id, None);
    }

    #[test]
    fn rejects_a_page_below_one() {
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateBookmarkParams {
                document_id: f.document_id.clone(),
                page_number: 0,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn refuses_to_bookmark_a_document_that_does_not_exist() {
        // A bookmark pointing at no document is unreachable data: the panel
        // lists by document, so it would never be shown and never be deleted.
        // The foreign key is what keeps it out.
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateBookmarkParams {
                document_id: "nowhere".into(),
                page_number: 1,
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(
            matches!(err, AppError::Database(_)),
            "expected a database constraint error, got {err:?}"
        );
    }

    #[test]
    fn rejects_a_non_hex_colour() {
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateBookmarkParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                color: Some("red".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn rejects_a_position_that_is_not_a_number() {
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateBookmarkParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                y_offset: Some(f64::NAN),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn clamps_a_position_outside_the_page() {
        let f = Fixture::new();
        let b = create(
            &f.db,
            CreateBookmarkParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                y_offset: Some(1.5),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(b.y_offset, 1.0);
    }

    // -- list -------------------------------------------------------------

    #[test]
    fn lists_in_page_order() {
        let f = Fixture::new();
        f.create(9, "nine");
        f.create(2, "two");
        f.create(5, "five");

        let list = list(&f.db, &f.document_id, false, None).unwrap();
        assert_eq!(
            list.iter().map(|b| b.page_number).collect::<Vec<_>>(),
            vec![2, 5, 9]
        );
    }

    #[test]
    fn lists_the_unfiled_bookmarks_when_no_folder_is_given() {
        let f = Fixture::new();
        f.create(1, "unfiled");
        let folder = create_folder(
            &f.db,
            CreateBookmarkFolderParams {
                document_id: f.document_id.clone(),
                name: "Part one".into(),
                ..Default::default()
            },
        )
        .unwrap();
        update(
            &f.db,
            &f.create(2, "filed").id,
            UpdateBookmarkParams {
                folder_id: Some(folder.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();

        let unfiled = list(&f.db, &f.document_id, false, None).unwrap();
        assert_eq!(unfiled.len(), 1);
        assert_eq!(unfiled[0].title, "unfiled");

        let filed = list(&f.db, &f.document_id, false, Some(&folder.id)).unwrap();
        assert_eq!(filed.len(), 1);
        assert_eq!(filed[0].title, "filed");
    }

    #[test]
    fn never_lists_another_documents_bookmarks() {
        let f = Fixture::new();
        f.create(1, "mine");

        create(
            &f.db,
            CreateBookmarkParams {
                document_id: f.other_document(),
                page_number: 1,
                title: Some("theirs".into()),
                ..Default::default()
            },
        )
        .unwrap();

        let list = list(&f.db, &f.document_id, false, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "mine");
    }

    #[test]
    fn the_auto_bookmark_is_hidden_unless_it_is_asked_for() {
        let f = Fixture::new();
        f.create(1, "mine");
        set_auto_position(&f.db, &f.document_id, 7, 0.25).unwrap();

        assert_eq!(list(&f.db, &f.document_id, false, None).unwrap().len(), 1);
        assert_eq!(list(&f.db, &f.document_id, true, None).unwrap().len(), 2);
    }

    #[test]
    fn page_counts_ignore_the_auto_bookmark() {
        let f = Fixture::new();
        f.create(1, "one");
        f.create(1, "two");
        set_auto_position(&f.db, &f.document_id, 4, 0.0).unwrap();

        let counts = page_counts(&f.db, &f.document_id).unwrap();
        assert_eq!(counts.get(&1), Some(&2));
        assert_eq!(counts.get(&4), None);
    }

    // -- update -----------------------------------------------------------

    #[test]
    fn updates_only_the_fields_supplied() {
        let f = Fixture::new();
        let b = f.create(3, "original");

        let updated = update(
            &f.db,
            &b.id,
            UpdateBookmarkParams {
                title: Some("renamed".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(updated.title, "renamed");
        assert_eq!(updated.note, "", "untouched fields survive");
        assert_eq!(updated.page_number, 3);
    }

    #[test]
    fn updates_the_note() {
        let f = Fixture::new();
        let b = f.create(3, "x");
        let updated = update(
            &f.db,
            &b.id,
            UpdateBookmarkParams {
                note: Some("why this matters".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.note, "why this matters");
    }

    #[test]
    fn clears_the_note_when_given_an_empty_string() {
        // `None` means "leave alone" and `Some("")` means "delete it". A merge
        // that treated them the same would make a note impossible to remove.
        let f = Fixture::new();
        let b = update(
            &f.db,
            &f.create(3, "x").id,
            UpdateBookmarkParams {
                note: Some("a note".into()),
                ..Default::default()
            },
        )
        .unwrap();

        let cleared = update(
            &f.db,
            &b.id,
            UpdateBookmarkParams {
                note: Some(String::new()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(cleared.note, "");
    }

    #[test]
    fn updates_a_missing_bookmark_is_not_found() {
        let f = Fixture::new();
        let err = update(
            &f.db,
            "nope",
            UpdateBookmarkParams {
                title: Some("x".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    // -- delete -----------------------------------------------------------

    #[test]
    fn deletes_a_bookmark() {
        let f = Fixture::new();
        let b = f.create(1, "x");
        delete(&f.db, &b.id).unwrap();
        assert!(get(&f.db, &b.id).is_err());
    }

    #[test]
    fn deleting_a_missing_bookmark_is_not_found() {
        let f = Fixture::new();
        assert!(matches!(
            delete(&f.db, "nope").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    // -- the one-click star -----------------------------------------------

    #[test]
    fn starring_a_page_creates_a_quick_bookmark() {
        let f = Fixture::new();
        let b = set_quick(&f.db, &f.document_id, 12, true).unwrap().unwrap();

        assert_eq!(b.kind, BookmarkKind::Quick);
        assert_eq!(b.page_number, 12);
        assert_eq!(b.title, "Page 12");
    }

    #[test]
    fn starring_a_page_twice_does_not_make_two_bookmarks() {
        // The operation is idempotent: the caller says whether the page should
        // be starred, and the store makes it so. A star that toggled on its own
        // would leave the page in a state nobody asked for.
        let f = Fixture::new();
        let first = set_quick(&f.db, &f.document_id, 12, true).unwrap().unwrap();
        let second = set_quick(&f.db, &f.document_id, 12, true).unwrap().unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(list(&f.db, &f.document_id, false, None).unwrap().len(), 1);
    }

    #[test]
    fn unstarring_removes_the_quick_bookmark() {
        let f = Fixture::new();
        set_quick(&f.db, &f.document_id, 12, true).unwrap();
        assert!(set_quick(&f.db, &f.document_id, 12, false)
            .unwrap()
            .is_none());
        assert!(list(&f.db, &f.document_id, false, None).unwrap().is_empty());
    }

    #[test]
    fn unstarring_never_removes_a_bookmark_the_reader_named() {
        // A named bookmark carries a title and a note. Clicking the star beside
        // it must not throw that away.
        let f = Fixture::new();
        f.create(12, "the good bit");

        set_quick(&f.db, &f.document_id, 12, false).unwrap();

        let list = list(&f.db, &f.document_id, false, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "the good bit");
    }

    #[test]
    fn the_star_does_not_touch_another_pages_quick_bookmark() {
        let f = Fixture::new();
        set_quick(&f.db, &f.document_id, 12, true).unwrap();
        set_quick(&f.db, &f.document_id, 13, false).unwrap();

        let list = list(&f.db, &f.document_id, false, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].page_number, 12);
    }

    // -- the reading position ---------------------------------------------

    #[test]
    fn the_reading_position_is_one_row_that_moves() {
        // A position is a single fact that changes, not a list that grows, so
        // it is rewritten rather than appended.
        let f = Fixture::new();
        let first = set_auto_position(&f.db, &f.document_id, 3, 0.1).unwrap();
        let second = set_auto_position(&f.db, &f.document_id, 4, 0.2).unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.page_number, 4);
        assert_eq!(second.y_offset, 0.2);
        assert_eq!(list(&f.db, &f.document_id, true, None).unwrap().len(), 1);
    }

    #[test]
    fn the_reading_position_is_readable_on_its_own() {
        let f = Fixture::new();
        set_auto_position(&f.db, &f.document_id, 42, 0.75).unwrap();

        let auto = auto_position(&f.db, &f.document_id).unwrap().unwrap();
        assert_eq!(auto.page_number, 42);
        assert_eq!(auto.y_offset, 0.75);
        assert_eq!(auto.kind, BookmarkKind::Auto);
    }

    #[test]
    fn there_is_no_reading_position_until_one_is_recorded() {
        let f = Fixture::new();
        assert!(auto_position(&f.db, &f.document_id).unwrap().is_none());
    }

    // -- the reading trail -------------------------------------------------

    #[test]
    fn the_trail_records_a_page_once_with_a_visit_count() {
        let f = Fixture::new();
        record_visit(&f.db, &f.document_id, 5).unwrap();
        record_visit(&f.db, &f.document_id, 5).unwrap();
        record_visit(&f.db, &f.document_id, 6).unwrap();

        let trail = history(&f.db, &f.document_id, None).unwrap();
        assert_eq!(trail.len(), 2);

        let page_five = trail.iter().find(|p| p.page_number == 5).unwrap();
        assert_eq!(page_five.visits, 2);
    }

    #[test]
    fn the_trail_is_scoped_to_one_document() {
        let f = Fixture::new();
        record_visit(&f.db, &f.document_id, 5).unwrap();
        record_visit(&f.db, &f.other_document(), 5).unwrap();

        assert_eq!(history(&f.db, &f.document_id, None).unwrap().len(), 1);
        assert_eq!(history(&f.db, "other", None).unwrap().len(), 1);
    }

    #[test]
    fn the_trail_is_capped() {
        let f = Fixture::new();
        for page in 1..=(HISTORY_LIMIT + 20) {
            record_visit(&f.db, &f.document_id, page).unwrap();
        }

        let conn = f.db.conn().lock().unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM bookmark_history WHERE document_id = ?1",
                [&f.document_id],
                |r| r.get(0),
            )
            .unwrap();
        drop(conn);

        assert!(
            count <= HISTORY_LIMIT,
            "the trail grew to {count} rows, past the cap of {HISTORY_LIMIT}"
        );
    }

    #[test]
    fn the_trail_keeps_the_most_recent_pages() {
        let f = Fixture::new();
        // Visit an old page, then fill the trail past the cap.
        record_visit(&f.db, &f.document_id, 1).unwrap();
        for page in 2..=(HISTORY_LIMIT + 5) {
            record_visit(&f.db, &f.document_id, page).unwrap();
        }

        let trail = history(&f.db, &f.document_id, None).unwrap();
        assert!(
            !trail.iter().any(|p| p.page_number == 1),
            "the oldest page should have been trimmed away"
        );
    }

    // -- folders -----------------------------------------------------------

    #[test]
    fn creates_a_folder() {
        let f = Fixture::new();
        let folder = create_folder(
            &f.db,
            CreateBookmarkFolderParams {
                document_id: f.document_id.clone(),
                name: "  Part one  ".into(),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(folder.name, "Part one");
        assert_eq!(folder.bookmark_count, 0);
    }

    #[test]
    fn rejects_a_folder_with_no_name() {
        let f = Fixture::new();
        let err = create_folder(
            &f.db,
            CreateBookmarkFolderParams {
                document_id: f.document_id.clone(),
                name: "   ".into(),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn counts_the_bookmarks_in_a_folder() {
        let f = Fixture::new();
        let folder = create_folder(
            &f.db,
            CreateBookmarkFolderParams {
                document_id: f.document_id.clone(),
                name: "Part one".into(),
                ..Default::default()
            },
        )
        .unwrap();

        for page in [1, 2, 3] {
            let b = f.create(page, "x");
            update(
                &f.db,
                &b.id,
                UpdateBookmarkParams {
                    folder_id: Some(folder.id.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        }

        let folders = list_folders(&f.db, &f.document_id).unwrap();
        assert_eq!(folders.len(), 1);
        assert_eq!(folders[0].bookmark_count, 3);
    }

    #[test]
    fn deleting_a_folder_files_its_bookmarks_rather_than_destroying_them() {
        let f = Fixture::new();
        let folder = create_folder(
            &f.db,
            CreateBookmarkFolderParams {
                document_id: f.document_id.clone(),
                name: "Part one".into(),
                ..Default::default()
            },
        )
        .unwrap();

        let b = f.create(1, "keep me");
        update(
            &f.db,
            &b.id,
            UpdateBookmarkParams {
                folder_id: Some(folder.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();

        delete_folder(&f.db, &folder.id).unwrap();

        let kept = get(&f.db, &b.id).unwrap();
        assert_eq!(kept.folder_id, None, "the bookmark survives, unfiled");
        assert_eq!(kept.title, "keep me");
    }

    #[test]
    fn deleting_a_missing_folder_is_not_found() {
        let f = Fixture::new();
        assert!(matches!(
            delete_folder(&f.db, "nope").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    // -- per-page ---------------------------------------------------------

    #[test]
    fn for_page_returns_only_that_page() {
        let f = Fixture::new();
        f.create(1, "a");
        f.create(2, "b");
        f.create(2, "c");

        assert_eq!(for_page(&f.db, &f.document_id, 2).unwrap().len(), 2);
    }

    #[test]
    fn counts_from_folds_a_list_into_page_counts() {
        let f = Fixture::new();
        f.create(1, "a");
        f.create(1, "b");
        f.create(4, "c");

        let bookmarks = list(&f.db, &f.document_id, false, None).unwrap();
        let counts = counts_from(&bookmarks);

        assert_eq!(counts.get(&1), Some(&2));
        assert_eq!(counts.get(&4), Some(&1));
    }
}
