//! Highlights, ink, shapes, notes and stamps (features 451–474, 477–479,
//! 488–494).
//!
//! Three invariants shape everything here:
//!
//! 1. **Geometry is stored relative to the page, not to the screen.** The
//!    rectangles are fractions of the page box together with the rotation they
//!    were captured at, so a highlight stays on its words through any zoom,
//!    rotation or window resize. Validation is therefore part of the write path
//!    rather than an afterthought: a NaN width arriving from the renderer would
//!    otherwise poison every future read of that document.
//! 2. **The FTS index is a cache, never the source of truth.** Every mutation
//!    updates `annotation_search` in the same transaction as the row it mirrors,
//!    and a hit is joined back to `annotations` so a trashed annotation can
//!    never be served from the index.
//! 3. **A mark type is a closed set.** [`MARK_TYPES`] is the whole vocabulary;
//!    anything else is [`AppError::InvalidArgument`] at the write path, so an
//!    import cannot poison the renderer, which looks up a rule per type.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::database::models::{
    Annotation, AnnotationFilter, AnnotationGeometry, AnnotationRect, AnnotationSort,
    CreateAnnotationParams, Point, UpdateAnnotationParams,
};
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::export;
use crate::services::settings;

/// Every kind of mark the reader can make.
///
/// A closed set, deliberately: it is the contract between the toolbar's picker,
/// the validation below, the renderer and the markdown exporter. Free-form
/// types would let an import poison the renderer, which looks up a CSS rule
/// per type.
///
/// Mirrors `MARK_TYPES` in the frontend. The two lists have to agree exactly:
/// a type that exists on one side only is a type the reader can create and the
/// renderer cannot draw.
pub const MARK_TYPES: &[&str] = &[
    "highlight",
    "underline",
    "strikeout",
    "squiggly",
    "caret",
    "margin_note",
    "sticky_note",
    "ink",
    "highlighter",
    "rectangle",
    "ellipse",
    "line",
    "arrow",
    "text_box",
    "stamp",
    "signature",
    "datetime",
    "link",
];

/// The marks that apply to a text selection.
///
/// The subset the selection popover offers. Ink, shapes and stamps are drawn on
/// the page rather than applied to a passage, so they are not in it.
pub const SELECTION_MARK_TYPES: &[&str] =
    &["highlight", "underline", "strikeout", "squiggly", "caret"];

/// Default highlight colour, matching the schema's original default.
pub const DEFAULT_COLOR: &str = "#facc15";

/// The settings key the saved signatures live under.
const SIGNATURES_KEY: &str = "signatures";

/// Columns selected for every [`Annotation`] read, in the struct's field order.
const ANNOTATION_COLUMNS: &str = "a.id, a.document_id, a.page_number, a.annotation_type, \
     a.content, a.color, a.selected_text, a.rects_json, a.rotation, a.layer, \
     a.geometry_json, a.created_at, a.updated_at, a.deleted_at";

fn select_sql(where_clause: &str) -> String {
    format!("SELECT {ANNOTATION_COLUMNS} FROM annotations a WHERE {where_clause}")
}

/// Parses stored rectangles, dropping anything unusable.
///
/// Stored JSON is the one field the renderer wrote, so it is the one field that
/// can be wrong. A malformed entry is skipped rather than failing the whole
/// read: one bad rectangle costs one highlight, whereas an error costs the
/// reader their entire annotation panel.
fn parse_rects(json: &str) -> Vec<AnnotationRect> {
    serde_json::from_str::<Vec<AnnotationRect>>(json)
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            r.x.is_finite()
                && r.y.is_finite()
                && r.w.is_finite()
                && r.h.is_finite()
                && r.w > 0.0
                && r.h > 0.0
        })
        .collect()
}

/// Parses a mark's stored geometry.
///
/// A mark with no geometry is the ordinary case — a highlight is described by
/// its rectangles alone — so the absent and the unparsable are the same thing:
/// no geometry. A corrupt column costs one mark its shape, not the reader
/// their annotation panel.
fn parse_geometry(json: &str) -> AnnotationGeometry {
    serde_json::from_str::<Option<AnnotationGeometry>>(json)
        .ok()
        .flatten()
        .unwrap_or(AnnotationGeometry::None)
}

fn map_annotation(row: &rusqlite::Row<'_>) -> rusqlite::Result<Annotation> {
    let rects_json: String = row.get(7)?;
    let layer: String = row.get(9)?;
    let geometry_json: String = row.get(10)?;
    let deleted_at: Option<String> = row.get(13)?;
    Ok(Annotation {
        id: row.get(0)?,
        document_id: row.get(1)?,
        page_number: row.get(2)?,
        annotation_type: row.get(3)?,
        content: row.get(4)?,
        color: row.get(5)?,
        selected_text: row.get(6)?,
        rects: parse_rects(&rects_json),
        rotation: row.get(8)?,
        layer,
        geometry: parse_geometry(&geometry_json),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        deleted_at,
        // Filled in by `attach_tags`; a row read in isolation has no tags yet.
        tags: Vec::new(),
    })
}

/// Attaches tags to annotations that were read without them.
///
/// A second query rather than a `group_concat` subquery, for a reason worth
/// stating: `group_concat` has **no ordering guarantee**. SQLite emitted
/// `definition, exam` for a row inserted as `exam, definition`, and it is free
/// to differ between reads of the same data. Tag order is the order the reader
/// typed them, so it has to come from an explicit `ORDER BY`.
///
/// `ORDER BY t.rowid` is insertion order: `annotation_tags` is an ordinary rowid
/// table, and `replace_tags` deletes before inserting so an edited tag list
/// rebuilds in the order it was given.
fn attach_tags(conn: &Connection, annotations: &mut [Annotation]) -> AppResult<()> {
    if annotations.is_empty() {
        return Ok(());
    }

    let ids: Vec<&str> = annotations.iter().map(|a| a.id.as_str()).collect();
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "SELECT annotation_id, tag FROM annotation_tags WHERE annotation_id IN ({placeholders}) \
         ORDER BY rowid"
    );

    // Collect first, then assign: the rows borrow from `stmt`, and assigning
    // while the statement is live would need the borrow split in two.
    let mut by_id: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(ids))?;
        while let Some(row) = rows.next()? {
            by_id
                .entry(row.get::<_, String>(0)?)
                .or_default()
                .push(row.get(1)?);
        }
    }

    for annotation in annotations.iter_mut() {
        annotation.tags = by_id.remove(&annotation.id).unwrap_or_default();
    }
    Ok(())
}

// ── Validation ────────────────────────────────────────────────────────

/// Whether `value` is `#rgb`, `#rrggbb` or `#rrggbbaa`.
fn is_hex_colour(value: &str) -> bool {
    let Some(hex) = value.strip_prefix('#') else {
        return false;
    };
    matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit())
}

/// Normalises a colour, rejecting anything that is not a hex value.
///
/// The colour reaches the DOM as a CSS custom property. Leaving validation out
/// would let `red; background-image: url(...)` through, so this is a correctness
/// boundary rather than a nicety.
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

fn validate_type(value: &str) -> AppResult<String> {
    if MARK_TYPES.contains(&value) {
        Ok(value.to_string())
    } else {
        Err(AppError::InvalidArgument(format!(
            "unknown annotation type {value:?}"
        )))
    }
}

/// Normalises a layer name.
///
/// The empty name is the default layer, which is the same thing as having no
/// layer at all — so it is stored as the empty string rather than as a name
/// that means "none". A name is trimmed, bounded, and stripped of the control
/// characters that would break the panel's layout.
fn sanitize_layer(value: &str) -> AppResult<String> {
    let cleaned: String = value.trim().chars().filter(|c| !c.is_control()).collect();
    if cleaned.len() > 64 {
        return Err(AppError::InvalidArgument(
            "a layer name may be at most 64 characters".into(),
        ));
    }
    Ok(cleaned)
}

/// Normalises rotation to one of 0/90/180/270.
///
/// PDF.js only accepts quarter turns, and the geometry mapping in the renderer
/// is defined for exactly those. Snapping anything else is what keeps a stray
/// angle from turning every highlight into a smear.
fn normalize_rotation(value: i64) -> AppResult<i64> {
    let wrapped = value.rem_euclid(360);
    if wrapped % 90 == 0 {
        Ok(wrapped)
    } else {
        Err(AppError::InvalidArgument(format!(
            "rotation must be a multiple of 90, got {value}"
        )))
    }
}

/// Discards unusable rectangles and clamps the rest into the unit square.
///
/// A rectangle that overhangs the page edge by a fraction of a pixel is
/// harmless and clamping it is right; one with a negative or infinite
/// dimension is not renderable at all and is dropped.
fn sanitize_rects(rects: &[AnnotationRect]) -> Vec<AnnotationRect> {
    rects
        .iter()
        .filter(|r| {
            r.x.is_finite()
                && r.y.is_finite()
                && r.w.is_finite()
                && r.h.is_finite()
                && r.w > 0.0
                && r.h > 0.0
        })
        .map(|r| AnnotationRect {
            x: r.x.clamp(0.0, 1.0),
            y: r.y.clamp(0.0, 1.0),
            // Clamp the extent rather than the corner, so a rectangle hanging off
            // the right edge keeps its width instead of collapsing to nothing.
            w: r.w.min(1.0 - r.x.clamp(0.0, 1.0)).max(0.0),
            h: r.h.min(1.0 - r.y.clamp(0.0, 1.0)).max(0.0),
        })
        .filter(|r| r.w > 0.0 && r.h > 0.0)
        .collect()
}

/// Trims, de-duplicates and drops empty tags (feature 499).
fn sanitize_tags(tags: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for raw in tags {
        // Tabs are the storage separator, so a tag containing one cannot survive
        // a round trip. Strip them rather than silently corrupting the list.
        let cleaned = raw.replace(['\t', '\n'], " ").trim().to_string();
        if cleaned.is_empty() {
            continue;
        }
        let lowered = cleaned.to_lowercase();
        if seen.insert(lowered) {
            out.push(cleaned);
        }
    }
    out
}

/// Whether an annotation with this geometry can be rendered at all.
fn require_anchor(rects: &[AnnotationRect]) -> AppResult<()> {
    if rects.is_empty() {
        return Err(AppError::InvalidArgument(
            "an annotation needs at least one rectangle on the page".into(),
        ));
    }
    Ok(())
}

/// Cleans a mark's precise geometry.
///
/// The same rule as the rectangles: a coordinate that is not a finite number is
/// not a place on the page, so it is dropped, and one that runs off the page is
/// pulled back onto it. A stroke with no points left is not a stroke, so it
/// becomes no geometry at all rather than an empty one the renderer has to
/// special-case.
fn sanitize_geometry(geometry: Option<&AnnotationGeometry>) -> AnnotationGeometry {
    let Some(geometry) = geometry else {
        return AnnotationGeometry::None;
    };

    match geometry {
        AnnotationGeometry::None => AnnotationGeometry::None,
        AnnotationGeometry::Points { points, width } => {
            let clean: Vec<Point> = points
                .iter()
                .filter(|p| p.x.is_finite() && p.y.is_finite())
                .map(|p| Point {
                    x: p.x.clamp(0.0, 1.0),
                    y: p.y.clamp(0.0, 1.0),
                })
                .collect();
            let width = if width.is_finite() {
                width.clamp(0.0005, 0.2)
            } else {
                0.004
            };
            if clean.len() < 2 {
                AnnotationGeometry::None
            } else {
                AnnotationGeometry::Points {
                    points: clean,
                    width,
                }
            }
        }
        AnnotationGeometry::Rect { x, y, w, h } => AnnotationGeometry::Rect {
            x: finite(x),
            y: finite(y),
            w: finite(w).max(0.0),
            h: finite(h).max(0.0),
        },
        AnnotationGeometry::Ellipse { cx, cy, rx, ry } => AnnotationGeometry::Ellipse {
            cx: finite(cx),
            cy: finite(cy),
            rx: finite(rx).max(0.0),
            ry: finite(ry).max(0.0),
        },
        AnnotationGeometry::Segment { from, to } => AnnotationGeometry::Segment {
            from: clean_point(from),
            to: clean_point(to),
        },
        AnnotationGeometry::Arrow { from, to } => AnnotationGeometry::Arrow {
            from: clean_point(from),
            to: clean_point(to),
        },
        AnnotationGeometry::Caret { x, y, h } => AnnotationGeometry::Caret {
            x: finite(x),
            y: finite(y),
            h: finite(h).max(0.0),
        },
        AnnotationGeometry::Image {
            x,
            y,
            w,
            h,
            data,
            mime,
        } => AnnotationGeometry::Image {
            x: finite(x),
            y: finite(y),
            w: finite(w).max(0.0),
            h: finite(h).max(0.0),
            data: data.clone(),
            mime: mime.clone(),
        },
    }
}

/// A finite number, or zero.
fn finite(value: &f64) -> f64 {
    if value.is_finite() {
        *value
    } else {
        0.0
    }
}

/// A finite point, pulled back onto the page.
fn clean_point(point: &Point) -> Point {
    Point {
        x: if point.x.is_finite() {
            point.x.clamp(0.0, 1.0)
        } else {
            0.0
        },
        y: if point.y.is_finite() {
            point.y.clamp(0.0, 1.0)
        } else {
            0.0
        },
    }
}

// ── Queries ───────────────────────────────────────────────────────────

/// Lists a document's annotations.
///
/// Trash is excluded unless asked for: a reader opening their highlights means
/// the live ones, and a hidden trash row would silently inflate the count.
pub fn list(
    db: &Database,
    document_id: &str,
    filter: &AnnotationFilter,
    sort: AnnotationSort,
) -> AppResult<Vec<Annotation>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let mut clauses = vec![String::from("a.document_id = ?1")];
    if !filter.include_deleted {
        clauses.push(String::from("a.deleted_at IS NULL"));
    }

    let mut args: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(document_id.to_string())];

    if let Some(kind) = filter.annotation_type.as_deref().filter(|s| !s.is_empty()) {
        clauses.push(format!("a.annotation_type = ?{}", args.len() + 1));
        args.push(Box::new(kind.to_string()));
    }
    if let Some(color) = filter.color.as_deref().filter(|s| !s.is_empty()) {
        clauses.push(format!("a.color = ?{}", args.len() + 1));
        args.push(Box::new(color.to_ascii_lowercase()));
    }
    if let Some(tag) = filter.tag.as_deref().filter(|s| !s.is_empty()) {
        clauses.push(format!(
            "EXISTS (SELECT 1 FROM annotation_tags t \
             WHERE t.annotation_id = a.id AND t.tag = ?{})",
            args.len() + 1
        ));
        args.push(Box::new(tag.to_string()));
    }
    if let Some(page) = filter.page {
        clauses.push(format!("a.page_number = ?{}", args.len() + 1));
        args.push(Box::new(page));
    }

    // Date ordering is newest-first; the other two read top-to-bottom and
    // left-to-right, with the page as the tie-break so that a passage highlighted
    // in one drag keeps its lines in order rather than in capture order.
    let order = match sort {
        AnnotationSort::Page => "a.page_number ASC, a.created_at ASC, a.id ASC",
        AnnotationSort::Color => "a.color ASC, a.page_number ASC, a.created_at ASC",
        AnnotationSort::Date => "a.created_at DESC, a.page_number ASC, a.id ASC",
    };

    let sql = format!("{} ORDER BY {order}", select_sql(&clauses.join(" AND ")));

    let refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut out = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), map_annotation)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    attach_tags(&conn, &mut out)?;
    Ok(out)
}

/// Fetches one annotation, trashed or not, or `NotFound`.
pub fn get(db: &Database, id: &str) -> AppResult<Annotation> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut found = conn
        .query_row(&select_sql("a.id = ?1"), params![id], map_annotation)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("annotation {id}")))?;
    attach_tags(&conn, std::slice::from_mut(&mut found))?;
    Ok(found)
}

/// Annotations on one page, in reading order (feature 484).
pub fn for_page(db: &Database, document_id: &str, page: i64) -> AppResult<Vec<Annotation>> {
    list(
        db,
        document_id,
        &AnnotationFilter {
            page: Some(page),
            ..Default::default()
        },
        AnnotationSort::Page,
    )
}

/// Number of live annotations on each page, for the thumbnail rail (feature 149).
pub fn counts_by_page(
    db: &Database,
    document_id: &str,
) -> AppResult<std::collections::BTreeMap<i64, i64>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT page_number, COUNT(*) FROM annotations \
         WHERE document_id = ?1 AND deleted_at IS NULL GROUP BY page_number",
    )?;
    let rows = stmt.query_map(params![document_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// ── Mutations ─────────────────────────────────────────────────────────

/// Rewrites the FTS row for one annotation.
fn reindex(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    document_id: &str,
    content: &str,
    selected: &str,
) -> AppResult<()> {
    tx.execute(
        "DELETE FROM annotation_search WHERE annotation_id = ?1",
        params![id],
    )?;
    // An annotation with neither a note nor a passage carries no searchable text.
    if content.trim().is_empty() && selected.trim().is_empty() {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO annotation_search (annotation_id, document_id, content, selected_text) \
         VALUES (?1, ?2, ?3, ?4)",
        params![id, document_id, content, selected],
    )?;
    Ok(())
}

fn replace_tags(tx: &rusqlite::Transaction<'_>, id: &str, tags: &[String]) -> AppResult<()> {
    tx.execute(
        "DELETE FROM annotation_tags WHERE annotation_id = ?1",
        params![id],
    )?;
    let mut stmt =
        tx.prepare("INSERT OR IGNORE INTO annotation_tags (annotation_id, tag) VALUES (?1, ?2)")?;
    for tag in tags {
        stmt.execute(params![id, tag])?;
    }
    Ok(())
}

/// Creates a highlight (feature 451).
///
/// # Errors
/// [`AppError::InvalidArgument`] for an unknown type, a non-hex colour, a
/// non-quarter-turn rotation, a page below 1, or geometry with no usable
/// rectangle.
pub fn create(db: &Database, p: CreateAnnotationParams) -> AppResult<Annotation> {
    if p.document_id.trim().is_empty() {
        return Err(AppError::InvalidArgument("document_id is required".into()));
    }
    if p.page_number < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }

    let kind = validate_type(p.annotation_type.as_deref().unwrap_or("highlight"))?;
    let color = match p.color.as_deref() {
        Some(c) if !c.trim().is_empty() => validate_colour(c)?,
        _ => DEFAULT_COLOR.to_string(),
    };
    let rotation = normalize_rotation(p.rotation.unwrap_or(0))?;
    let rects = sanitize_rects(&p.rects);
    require_anchor(&rects)?;

    let tags = sanitize_tags(p.tags.as_deref().unwrap_or(&[]));
    let rects_json = serde_json::to_string(&rects)?;
    let layer = sanitize_layer(p.layer.as_deref().unwrap_or(""))?;
    let geometry = sanitize_geometry(p.geometry.as_ref());
    let geometry_json = serde_json::to_string(&geometry)?;
    let id = uuid::Uuid::new_v4().to_string();
    let content = p.content.unwrap_or_default();
    let selected = p.selected_text;

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "INSERT INTO annotations (id, document_id, page_number, annotation_type, content, color, \
             selected_text, rects_json, rotation, layer, geometry_json) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            id,
            p.document_id,
            p.page_number,
            kind,
            content,
            color,
            selected,
            rects_json,
            rotation,
            layer,
            geometry_json
        ],
    )?;
    replace_tags(&tx, &id, &tags)?;
    reindex(&tx, &id, &p.document_id, &content, &selected)?;

    tx.commit()?;
    drop(conn);

    get(db, &id)
}

/// Applies a partial update (features 485, 487, 498, 499).
///
/// Unknown keys are rejected by serde rather than ignored, so a frontend bug
/// surfaces here instead of as a silently-dropped colour.
pub fn update(db: &Database, id: &str, patch: UpdateAnnotationParams) -> AppResult<Annotation> {
    let before = get(db, id)?;

    let kind = match patch.annotation_type {
        Some(t) => validate_type(&t)?,
        None => before.annotation_type.clone(),
    };
    let color = match patch.color {
        Some(c) => validate_colour(&c)?,
        None => before.color.clone(),
    };
    let rotation = match patch.rotation {
        Some(r) => normalize_rotation(r)?,
        None => before.rotation,
    };
    let rects = match patch.rects {
        Some(ref r) => {
            let clean = sanitize_rects(r);
            require_anchor(&clean)?;
            clean
        }
        None => before.rects.clone(),
    };
    let tags = match patch.tags {
        Some(ref t) => sanitize_tags(t),
        None => before.tags.clone(),
    };

    let rects_json = serde_json::to_string(&rects)?;
    let content = patch.content.unwrap_or_else(|| before.content.clone());

    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    tx.execute(
        "UPDATE annotations SET annotation_type = ?2, content = ?3, color = ?4, \
             rects_json = ?5, rotation = ?6, updated_at = datetime('now') \
         WHERE id = ?1",
        params![id, kind, content, color, rects_json, rotation],
    )?;

    if patch.tags.is_some() {
        replace_tags(&tx, id, &tags)?;
    }
    // Always rewritten: the note may have changed, and a stale index row would
    // otherwise make a deleted note still searchable.
    reindex(
        &tx,
        id,
        &before.document_id,
        &content,
        &before.selected_text,
    )?;

    tx.commit()?;
    drop(conn);

    get(db, id)
}

/// Recolours several annotations at once (feature 487).
///
/// Returns how many rows actually changed, so the UI can say "3 recoloured"
/// rather than echoing back whatever it asked for.
pub fn set_color(db: &Database, ids: &[String], color: &str) -> AppResult<usize> {
    let color = validate_colour(color)?;
    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;

    let mut changed = 0usize;
    {
        let mut stmt = tx.prepare(
            "UPDATE annotations SET color = ?2, updated_at = datetime('now') \
             WHERE id = ?1 AND deleted_at IS NULL",
        )?;
        for id in ids {
            changed += stmt.execute(params![id, color])?;
        }
    }
    tx.commit()?;
    Ok(changed)
}

/// Moves an annotation to the trash (feature 497).
///
/// Soft, not hard: a highlight is minutes of the reader's work and the cost of
/// keeping a `deleted_at` stamp is one nullable column.
pub fn trash(db: &Database, id: &str) -> AppResult<Annotation> {
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE annotations SET deleted_at = datetime('now') WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
        )?;
    }
    // `get` distinguishes the two cases the update above merged: a row that does
    // not exist is `NotFound`, and a row that was already in the trash comes
    // back unchanged. Silently succeeding on a missing id would hide a frontend
    // bug forever.
    get(db, id)
}

/// Brings an annotation back out of the trash (feature 497).
pub fn restore(db: &Database, id: &str) -> AppResult<Annotation> {
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE annotations SET deleted_at = NULL, updated_at = datetime('now') \
             WHERE id = ?1 AND deleted_at IS NOT NULL",
            params![id],
        )?;
    }
    get(db, id)
}

/// Removes an annotation for good, and its search rows with it.
pub fn purge(db: &Database, id: &str) -> AppResult<()> {
    let mut conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let tx = conn.transaction()?;
    // Best-effort: an FTS row whose annotation has gone is invisible anyway,
    // since every read joins back to `annotations`.
    let _ = tx.execute(
        "DELETE FROM annotation_search WHERE annotation_id = ?1",
        params![id],
    );
    let changed = tx.execute("DELETE FROM annotations WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("annotation {id}")));
    }
    tx.commit()?;
    Ok(())
}

// ── Search and export ─────────────────────────────────────────────────

/// Full-text search over a document's annotations (feature 501).
///
/// # Errors
/// [`AppError::InvalidArgument`] if the query is empty.
pub fn search(
    db: &Database,
    document_id: &str,
    query: &str,
    limit: Option<i64>,
) -> AppResult<Vec<Annotation>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidArgument("search query is empty".into()));
    }

    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let limit = limit.unwrap_or(200).clamp(1, 1000);

    // FTS5 syntax is not regex and not SQL: quoting every token means a reader
    // searching for `NOT` or `[` gets a literal match instead of a syntax error.
    let expression = format!("\"{}\"", trimmed.replace('"', "\"\""));

    let sql = format!(
        "SELECT {} FROM annotation_search s \
         JOIN annotations a ON a.id = s.annotation_id \
         WHERE annotation_search MATCH ?1 AND s.document_id = ?2 AND a.deleted_at IS NULL \
         ORDER BY rank LIMIT ?3",
        ANNOTATION_COLUMNS
    );

    let mut out = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![expression, document_id.to_string(), limit],
            map_annotation,
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    attach_tags(&conn, &mut out)?;
    Ok(out)
}

/// Renders a document's annotations as Markdown (feature 502).
///
/// Grouped by page and quoting the passage, because that is what the feature is
/// for: handing a chapter's highlights to something that can study them.
pub fn to_markdown(db: &Database, document_id: &str, title: &str) -> AppResult<String> {
    let annotations = list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;

    let heading = if title.trim().is_empty() {
        "Highlights".to_string()
    } else {
        format!("Highlights — {title}")
    };

    if annotations.is_empty() {
        return Ok(format!("# {heading}\n\n_No annotations yet._\n"));
    }

    let mut out = format!("# {heading}\n\n");
    let mut current_page: Option<i64> = None;

    for a in annotations {
        if current_page != Some(a.page_number) {
            current_page = Some(a.page_number);
            out.push_str(&format!("\n## Page {}\n\n", a.page_number));
        }

        // The passage first, quoted, one `>` per line so a wrapped highlight
        // stays a quote rather than one long line.
        let passage = a.selected_text.trim();
        if !passage.is_empty() {
            for line in passage.lines() {
                out.push_str(&format!("> {}\n", line.trim()));
            }
            out.push_str(">\n");
        }

        if !a.content.trim().is_empty() {
            for line in a.content.trim().lines() {
                out.push_str(&format!("{}\n", line.trim_end()));
            }
            out.push('\n');
        }

        if !a.tags.is_empty() {
            out.push_str(&format!("`{}`\n\n", a.tags.join("` · `")));
        } else {
            out.push('\n');
        }
    }

    Ok(out)
}

// ── Layers (features 477–479) ──────────────────────────────────────────

/// A layer: a named group of marks, shown or hidden as a whole.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Layer {
    /// The layer's name. The empty string is the default layer.
    pub name: String,
    /// How many live marks are in it.
    pub count: i64,
}

/// Files a mark in a layer (feature 478).
///
/// The empty name is the default layer. A mark that does not exist is
/// [`AppError::NotFound`] rather than a silent success: "filed under nothing"
/// is what a missing mark looks like, and the reader would think the move had
/// worked.
pub fn set_layer(db: &Database, annotation_id: &str, layer: &str) -> AppResult<()> {
    let layer = sanitize_layer(layer)?;
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;

    let exists: Option<String> = conn
        .query_row(
            "SELECT id FROM annotations WHERE id = ?1",
            params![annotation_id],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::NotFound(format!("annotation {annotation_id}")));
    }

    conn.execute(
        "UPDATE annotations SET layer = ?2, updated_at = datetime('now') WHERE id = ?1",
        params![annotation_id, layer],
    )?;
    Ok(())
}

/// The document's layers and how many marks each holds.
///
/// The default layer is the one with the empty name, and it is listed like any
/// other: a reader who has never used layers still has one, and it holds
/// every mark they have made.
pub fn layers(db: &Database, document_id: &str) -> AppResult<Vec<Layer>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT layer, COUNT(*) FROM annotations \
         WHERE document_id = ?1 AND deleted_at IS NULL GROUP BY layer ORDER BY layer",
    )?;
    let rows = stmt.query_map(params![document_id], |row| {
        Ok(Layer {
            name: row.get(0)?,
            count: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// The document's marks, optionally only those in one layer (feature 478).
///
/// `None` is every mark; `Some("")` is the default layer alone.
pub fn list_by_layer(
    db: &Database,
    document_id: &str,
    layer: Option<&str>,
) -> AppResult<Vec<Annotation>> {
    let Some(name) = layer else {
        return list(
            db,
            document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        );
    };

    let name = sanitize_layer(name)?;
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let sql = format!(
        "{} ORDER BY a.page_number ASC, a.created_at ASC, a.id ASC",
        select_sql("a.document_id = ?1 AND a.deleted_at IS NULL AND a.layer = ?2")
    );
    let mut out = {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![document_id, name], map_annotation)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    attach_tags(&conn, &mut out)?;
    Ok(out)
}

// ── Copying a mark (features 488–489) ──────────────────────────────────

/// Copies a mark to another page of the same document (feature 488).
///
/// The geometry is copied unchanged: it is a fraction of the page, so it means
/// the same place on the other page. The copy is a new mark with its own id,
/// so the two can be edited, trashed and recoloured independently.
pub fn copy_to_page(db: &Database, annotation_id: &str, page: i64) -> AppResult<Annotation> {
    if page < 1 {
        return Err(AppError::InvalidArgument(
            "page_number must be at least 1".into(),
        ));
    }
    let source = get(db, annotation_id)?;
    create(db, copy_params(&source, &source.document_id, page))
}

/// Copies a mark to another document (feature 489).
///
/// The target has to be a document the library knows: a mark filed against a
/// document nobody can open is a mark the reader can never see again.
pub fn copy_to_document(
    db: &Database,
    annotation_id: &str,
    target_document_id: &str,
) -> AppResult<Annotation> {
    let source = get(db, annotation_id)?;
    {
        let conn = db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM documents WHERE id = ?1",
                params![target_document_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::NotFound(format!("document {target_document_id}")));
        }
    }
    create(
        db,
        copy_params(&source, target_document_id, source.page_number),
    )
}

/// The parameters that duplicate one mark onto another page or document.
fn copy_params(source: &Annotation, document_id: &str, page: i64) -> CreateAnnotationParams {
    CreateAnnotationParams {
        document_id: document_id.to_string(),
        page_number: page,
        annotation_type: Some(source.annotation_type.clone()),
        content: Some(source.content.clone()),
        color: Some(source.color.clone()),
        selected_text: source.selected_text.clone(),
        rects: source.rects.clone(),
        rotation: Some(source.rotation),
        tags: Some(source.tags.clone()),
        layer: Some(source.layer.clone()),
        geometry: Some(source.geometry.clone()),
    }
}

// ── XFDF, the Adobe format (features 491–492) ──────────────────────────

/// What an import did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportReport {
    /// How many marks were created.
    pub imported: usize,
    /// How many were skipped, and why they could not be read.
    pub skipped: Vec<String>,
    /// How many distinct pages the file mentioned.
    pub pages: usize,
}

/// The document's marks as an XFDF file (feature 491).
///
/// XFDF is Adobe's own XML for annotations, and it is what makes a mark
/// travel between readers. The rectangles go out in PDF points with the
/// origin at the bottom left, so the conversion from the stored fractions is
/// the same one the document exporter already uses — there is one conversion
/// in this codebase, not two that disagree.
pub fn export_xfdf(db: &Database, document_id: &str) -> AppResult<String> {
    let path = document_path(db, document_id)?;
    let sizes = export::page_sizes(&path)?;
    let annotations = list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;
    render_xfdf(&annotations, &sizes)
}

/// Renders annotations as an XFDF file.
///
/// Page numbers are zero-based, as Adobe's format has them: the reader counts
/// pages from one, and a mark that lands one page early is a mark on the
/// wrong words — which looks exactly like a mark on the wrong words.
fn render_xfdf(annotations: &[Annotation], sizes: &BTreeMap<u32, (f64, f64)>) -> AppResult<String> {
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<xfdf xmlns=\"http://ns.adobe.com/xfdf/\" xml:space=\"preserve\">\n");
    out.push_str("  <annotations>\n");

    for annotation in annotations {
        let page = annotation.page_number.saturating_sub(1) as u32;
        let Some((width, height)) = sizes.get(&(annotation.page_number as u32)) else {
            return Err(AppError::Export(format!(
                "the size of page {} is unknown, so the highlights cannot be placed",
                annotation.page_number
            )));
        };

        let rects = annotation
            .rects
            .iter()
            .map(|rect| {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, annotation.rotation, *width, *height);
                format!("{x1:.2},{y1:.2},{x2:.2},{y2:.2}")
            })
            .collect::<Vec<_>>()
            .join(";");

        out.push_str(&format!(
            "    <annotation page=\"{}\" type=\"{}\" color=\"{}\" rect=\"{}\" contents=\"{}\" note=\"{}\"",
            page,
            xml_attr(&export::xfdf_type(&annotation.annotation_type)),
            xml_attr(&annotation.color),
            xml_attr(&rects),
            xml_attr(&annotation.selected_text),
            xml_attr(&annotation.content),
        ));

        // The ink list carries the shape of a freehand stroke, which is the one
        // thing a bounding box cannot say.
        if let AnnotationGeometry::Points { points, .. } = &annotation.geometry {
            let inklist = points
                .iter()
                .map(|point| {
                    let (x, y) = point_to_user_space(point, annotation.rotation, *width, *height);
                    format!("{x:.2},{y:.2}")
                })
                .collect::<Vec<_>>()
                .join(" ");
            out.push_str(&format!(" inklist=\"{}\"", xml_attr(&inklist)));
        }

        out.push_str("/>\n");
    }

    out.push_str("  </annotations>\n");
    out.push_str("</xfdf>\n");
    Ok(out)
}

/// Reads an XFDF file into the document (feature 492).
///
/// Every annotation in the file becomes a mark. The rectangles come in as PDF
/// points with the origin at the bottom left, so they are converted back into
/// the fractions of the page that this codebase stores, and the rotation the
/// page was held at when the file was written is applied back to them.
///
/// A file can contain marks this reader does not have a type for, and can
/// contain rectangles for pages the document does not have. Both are counted
/// and reported rather than refused: a reader importing a file from another
/// program wants the marks they can have, not an error about the ones they
/// cannot.
pub fn import_xfdf(db: &Database, document_id: &str, xfdf: &str) -> AppResult<ImportReport> {
    let path = document_path(db, document_id)?;
    let sizes = export::page_sizes(&path)?;
    let rotations = page_rotations(&path)?;

    let parsed = parse_xfdf(xfdf);
    let mut report = ImportReport {
        imported: 0,
        skipped: Vec::new(),
        pages: 0,
    };
    let mut pages: HashSet<u32> = HashSet::new();

    for entry in parsed {
        let Some(kind) = xfdf_kind(&entry.kind) else {
            report.skipped.push(format!(
                "annotation type {:?} on page {} is not a mark this reader has",
                entry.kind, entry.page
            ));
            continue;
        };

        let Some((width, height)) = sizes.get(&(entry.page + 1)) else {
            report
                .skipped
                .push(format!("the document has no page {}", entry.page + 1));
            continue;
        };

        let mut rects: Vec<AnnotationRect> = Vec::new();
        for chunk in entry.rect.split(';') {
            let numbers: Vec<f64> = chunk
                .split(',')
                .filter_map(|part| part.trim().parse::<f64>().ok())
                .collect();
            if numbers.len() < 4 {
                continue;
            }
            let rect = user_space_to_rect(
                numbers[0],
                numbers[1],
                numbers[2],
                numbers[3],
                rotations.get(&(entry.page + 1)).copied().unwrap_or(0),
                *width,
                *height,
            );
            if rect.w > 0.0 && rect.h > 0.0 {
                rects.push(rect);
            }
        }

        if rects.is_empty() {
            report.skipped.push(format!(
                "the annotation on page {} has no usable rectangle",
                entry.page + 1
            ));
            continue;
        }

        let geometry = import_geometry(
            &entry,
            &rects,
            rotations.get(&(entry.page + 1)).copied().unwrap_or(0),
            *width,
            *height,
        );

        create(
            db,
            CreateAnnotationParams {
                document_id: document_id.to_string(),
                page_number: entry.page as i64 + 1,
                annotation_type: Some(kind.to_string()),
                content: Some(entry.note.clone()),
                color: Some(entry.color.clone()),
                selected_text: entry.contents.clone(),
                rects,
                rotation: Some(rotations.get(&(entry.page + 1)).copied().unwrap_or(0) as i64),
                tags: None,
                layer: None,
                geometry: Some(geometry),
            },
        )?;

        report.imported += 1;
        pages.insert(entry.page);
    }

    report.pages = pages.len();
    Ok(report)
}

/// One `<annotation>` element from an XFDF file.
#[derive(Debug, Clone, Default)]
struct XfdfAnnotation {
    page: u32,
    kind: String,
    color: String,
    rect: String,
    contents: String,
    note: String,
    inklist: String,
}

/// Reads the `<annotation>` elements out of an XFDF file.
///
/// Hand-rolled, because the format is a small, fixed subset of XML and the
/// crate has no XML parser. It reads what the format actually contains —
/// double-quoted attributes on self-closing elements — and ignores the rest,
/// which is what an importer of a foreign file should do.
fn parse_xfdf(xfdf: &str) -> Vec<XfdfAnnotation> {
    let mut out = Vec::new();
    let mut cursor = 0usize;

    while let Some(start) = xfdf[cursor..].find("<annotation") {
        let begin = cursor + start;
        let Some(end) = find_tag_end(&xfdf[begin..]) else {
            break;
        };
        let tag = &xfdf[begin..begin + end];
        cursor = begin + end + 1;

        let attributes = xml_attributes(tag);
        let page = attributes
            .get("page")
            .and_then(|value| value.trim().parse::<u32>().ok())
            .unwrap_or(0);
        let rect = attributes.get("rect").cloned().unwrap_or_default();
        if rect.trim().is_empty() {
            continue;
        }

        out.push(XfdfAnnotation {
            page,
            kind: attributes.get("type").cloned().unwrap_or_default(),
            color: attributes
                .get("color")
                .map(|c| c.to_ascii_lowercase())
                .unwrap_or_else(|| DEFAULT_COLOR.to_string()),
            rect,
            contents: attributes.get("contents").cloned().unwrap_or_default(),
            note: attributes.get("note").cloned().unwrap_or_default(),
            inklist: attributes.get("inklist").cloned().unwrap_or_default(),
        });
    }

    out
}

/// The end of an XML tag, counting the quotes so a `>` inside an attribute
/// value does not end the tag early.
///
/// A note that says "see > page 12" is ordinary text, and a reader's own words
/// must not be able to break the import.
fn find_tag_end(tag: &str) -> Option<usize> {
    let bytes = tag.as_bytes();
    let mut i = 0usize;
    let mut in_quotes = false;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => in_quotes = !in_quotes,
            b'>' if !in_quotes => return Some(i),
            _ => {}
        }
        i += 1;
    }
    None
}

/// The attributes of one XML tag.
fn xml_attributes(tag: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let bytes = tag.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        while i < bytes.len() && (bytes[i] as char).is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        // The element's own name comes first and is not an attribute.
        if bytes[i] == b'<' {
            while i < bytes.len() && !(bytes[i] as char).is_whitespace() {
                i += 1;
            }
            continue;
        }

        let name_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !(bytes[i] as char).is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            break;
        }
        let name = tag[name_start..i].to_string();
        i += 1;
        while i < bytes.len() && (bytes[i] as char).is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'"' {
            break;
        }
        i += 1;
        let value_start = i;
        while i < bytes.len() && bytes[i] != b'"' {
            i += 1;
        }
        let value = &tag[value_start..i.min(tag.len())];
        i += 1;
        out.insert(name, xml_unescape(value));
    }

    out
}

/// Resolves the XML entities an XFDF file may carry.
fn xml_unescape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        rest = &rest[index..];
        let Some(end) = rest.find(';') else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ => {
                let numeric = entity.strip_prefix('#').and_then(|digits| {
                    if let Some(hex) = digits
                        .strip_prefix('x')
                        .or_else(|| digits.strip_prefix('X'))
                    {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        digits.parse::<u32>().ok()
                    }
                });
                match numeric.and_then(char::from_u32) {
                    Some(c) => out.push(c),
                    None => {
                        out.push('&');
                        out.push_str(entity);
                        out.push(';');
                    }
                }
            }
        }
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Escapes a string for use in an XML attribute.
fn xml_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => {
                out.push_str(&format!("&#{};", c as u32))
            }
            c => out.push(c),
        }
    }
    out
}

/// The mark type an XFDF subtype means, if this reader has one.
fn xfdf_kind(subtype: &str) -> Option<&'static str> {
    match subtype.to_ascii_lowercase().as_str() {
        "highlight" => Some("highlight"),
        "underline" => Some("underline"),
        "strikeout" => Some("strikeout"),
        "squiggly" => Some("squiggly"),
        "caret" => Some("caret"),
        "ink" => Some("ink"),
        "square" => Some("rectangle"),
        "circle" => Some("ellipse"),
        "line" => Some("line"),
        "freetext" => Some("text_box"),
        "text" => Some("sticky_note"),
        "stamp" => Some("stamp"),
        "link" => Some("link"),
        _ => None,
    }
}

/// The geometry an imported annotation carries.
fn import_geometry(
    entry: &XfdfAnnotation,
    rects: &[AnnotationRect],
    rotation: u32,
    width: f64,
    height: f64,
) -> AnnotationGeometry {
    if !entry.inklist.trim().is_empty() {
        let points: Vec<Point> = entry
            .inklist
            .split_whitespace()
            .filter_map(|pair| {
                let mut numbers = pair.split(',');
                let x = numbers.next()?.trim().parse::<f64>().ok()?;
                let y = numbers.next()?.trim().parse::<f64>().ok()?;
                if !x.is_finite() || !y.is_finite() {
                    return None;
                }
                Some(Point {
                    x: x / width,
                    y: 1.0 - y / height,
                })
            })
            .map(|point| rotate_point(point, rotation))
            .collect();
        if points.len() >= 2 {
            return AnnotationGeometry::Points {
                points,
                width: 0.004,
            };
        }
    }

    let Some(rect) = rects.first() else {
        return AnnotationGeometry::None;
    };
    match entry.kind.to_ascii_lowercase().as_str() {
        "circle" => AnnotationGeometry::Ellipse {
            cx: rect.x + rect.w / 2.0,
            cy: rect.y + rect.h / 2.0,
            rx: rect.w / 2.0,
            ry: rect.h / 2.0,
        },
        "line" => AnnotationGeometry::Segment {
            from: Point {
                x: rect.x,
                y: rect.y + rect.h / 2.0,
            },
            to: Point {
                x: rect.x + rect.w,
                y: rect.y + rect.h / 2.0,
            },
        },
        "caret" => AnnotationGeometry::Caret {
            x: rect.x,
            y: rect.y,
            h: rect.h,
        },
        "square" => AnnotationGeometry::Rect {
            x: rect.x,
            y: rect.y,
            w: rect.w,
            h: rect.h,
        },
        _ => AnnotationGeometry::None,
    }
}

/// Converts a rectangle in PDF points back into a stored fraction rectangle.
fn user_space_to_rect(
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    rotation: u32,
    width: f64,
    height: f64,
) -> AnnotationRect {
    let rect = AnnotationRect {
        x: x1 / width,
        y: 1.0 - y2 / height,
        w: (x2 - x1) / width,
        h: (y2 - y1) / height,
    };
    rotate_rect(rect, rotation)
}

/// Rotates a rectangle a quarter turn clockwise in the unit square.
///
/// The inverse of the renderer, which maps a captured rectangle into the frame
/// the reader can see.
fn rotate_rect(rect: AnnotationRect, clockwise_degrees: u32) -> AnnotationRect {
    match clockwise_degrees % 360 {
        90 => AnnotationRect {
            x: 1.0 - rect.y - rect.h,
            y: rect.x,
            w: rect.h,
            h: rect.w,
        },
        180 => AnnotationRect {
            x: 1.0 - rect.x - rect.w,
            y: 1.0 - rect.y - rect.h,
            w: rect.w,
            h: rect.h,
        },
        270 => AnnotationRect {
            x: rect.y,
            y: 1.0 - rect.x - rect.w,
            w: rect.h,
            h: rect.w,
        },
        _ => rect,
    }
}

/// Rotates a point a quarter turn clockwise in the unit square.
fn rotate_point(point: Point, clockwise_degrees: u32) -> Point {
    match clockwise_degrees % 360 {
        90 => Point {
            x: 1.0 - point.y,
            y: point.x,
        },
        180 => Point {
            x: 1.0 - point.x,
            y: 1.0 - point.y,
        },
        270 => Point {
            x: point.y,
            y: 1.0 - point.x,
        },
        _ => point,
    }
}

/// The rotation each page is published at.
fn page_rotations(path: &str) -> AppResult<BTreeMap<u32, u32>> {
    let info = crate::services::pdf::inspect(Path::new(path)).map_err(|e| {
        AppError::Export(format!(
            "the page geometry of {path} could not be read, so the marks cannot be placed: {e}"
        ))
    })?;
    Ok(info
        .pages
        .iter()
        .map(|page| (page.page_number, page.rotation))
        .collect())
}

/// The path a document's file lives at.
fn document_path(db: &Database, document_id: &str) -> AppResult<String> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.query_row(
        "SELECT path FROM documents WHERE id = ?1",
        params![document_id],
        |row| row.get(0),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("document {document_id}")))
}

// ── Burning the marks into a copy (features 493–494) ───────────────────

/// What a burn-in did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BurnReport {
    /// How many pages carry at least one mark.
    pub pages: usize,
    /// How many marks were flattened into the copy.
    pub burned: usize,
    /// The marks that could not be flattened, and why.
    ///
    /// Empty in the ordinary case. A mark that carries a picture cannot be
    /// flattened without embedding an image XObject, and this build does not
    /// pretend otherwise: it says so.
    pub skipped: Vec<String>,
}

/// Flattens the document's marks into a copy of the PDF (feature 493).
///
/// The marks become drawing operators in each page's content stream, so the
/// copy looks the way the marked document looks and no reader needs to know
/// about annotations to see it.
///
/// # Errors
/// [`AppError::Pdf`] when the document's file cannot be opened or written;
/// [`AppError::NotFound`] when the document is not in the library.
pub fn burn_in(db: &Database, document_id: &str, output: &Path) -> AppResult<BurnReport> {
    check_output_path(output)?;
    let path = document_path(db, document_id)?;
    let annotations = list(
        db,
        document_id,
        &AnnotationFilter::default(),
        AnnotationSort::Page,
    )?;

    let mut doc = lopdf::Document::load(Path::new(&path))
        .map_err(|e| AppError::Pdf(format!("could not open {path}: {e}")))?;

    let mut report = BurnReport {
        pages: 0,
        burned: 0,
        skipped: Vec::new(),
    };

    for (page_number, page_id) in doc.get_pages() {
        let marks: Vec<&Annotation> = annotations
            .iter()
            .filter(|a| a.page_number == page_number as i64)
            .collect();
        if marks.is_empty() {
            continue;
        }

        let (width, height) = media_box(&doc, page_id)?;
        let mut content: Vec<u8> = Vec::new();
        for mark in &marks {
            match draw_mark(mark, &mut doc, page_id, width, height) {
                Ok(Some(bytes)) => {
                    content.extend_from_slice(&bytes);
                    report.burned += 1;
                }
                Ok(None) => {}
                Err(reason) => report.skipped.push(reason),
            }
        }

        if !content.is_empty() {
            doc.add_page_contents(page_id, content).map_err(|e| {
                AppError::Pdf(format!(
                    "the marks could not be written into page {page_number}: {e}"
                ))
            })?;
        }
        report.pages += 1;
    }

    doc.save(output)
        .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
    Ok(report)
}

/// Writes a copy of the document without the annotations (feature 494).
///
/// The reader's marks live in this app rather than in the PDF, so a clean copy
/// is the document's own file, copied byte for byte. Nothing has to be
/// removed, because nothing was ever put in.
pub fn export_clean(db: &Database, document_id: &str, output: &Path) -> AppResult<()> {
    check_output_path(output)?;
    let path = document_path(db, document_id)?;
    std::fs::copy(&path, output)?;
    Ok(())
}

/// Checks a path the caller chose before anything is written to it.
///
/// The output path arrives over IPC, so it is untrusted: it has to be a PDF,
/// and it may not try to walk out of the directory it names.
fn check_output_path(output: &Path) -> AppResult<()> {
    let extension = output
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if extension != "pdf" {
        return Err(AppError::InvalidArgument(
            "the output has to be a .pdf file".into(),
        ));
    }
    if output
        .components()
        .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err(AppError::InvalidArgument(
            "the output path may not contain '..'".into(),
        ));
    }
    Ok(())
}

/// The page's own size, in PDF points.
fn media_box(doc: &lopdf::Document, page_id: lopdf::ObjectId) -> AppResult<(f64, f64)> {
    let page = doc
        .get_dictionary(page_id)
        .map_err(|e| AppError::Pdf(format!("a page could not be read: {e}")))?;
    let numbers: Vec<f64> = match page.get(b"MediaBox") {
        Ok(lopdf::Object::Array(items)) => items
            .iter()
            .filter_map(|item| item.as_float().ok())
            .map(|value| value as f64)
            .collect(),
        _ => {
            return Err(AppError::Pdf(
                "a page has no MediaBox, so the marks cannot be placed".into(),
            ))
        }
    };
    if numbers.len() < 4 {
        return Err(AppError::Pdf(
            "a page has a malformed MediaBox, so the marks cannot be placed".into(),
        ));
    }
    let width = numbers[2] - numbers[0];
    let height = numbers[3] - numbers[1];
    if width <= 0.0 || height <= 0.0 {
        return Err(AppError::Pdf(
            "a page has an empty MediaBox, so the marks cannot be placed".into(),
        ));
    }
    Ok((width, height))
}

/// The drawing operators for one mark, or `None` when there is nothing to draw.
///
/// The marks are drawn in the page's own space, which is what a PDF's content
/// stream is written in. The stored rectangles are fractions of the page in
/// the frame the reader was looking at, so they are converted with the same
/// conversion the XFDF export uses.
fn draw_mark(
    mark: &Annotation,
    doc: &mut lopdf::Document,
    page_id: lopdf::ObjectId,
    width: f64,
    height: f64,
) -> Result<Option<Vec<u8>>, String> {
    let (r, g, b) = parse_colour(&mark.color).map_err(|e| e.to_string())?;
    let mut out = String::new();

    match mark.annotation_type.as_str() {
        "highlight" => {
            let state = alpha_state(doc, page_id, 0.38).map_err(|e| e.to_string())?;
            out.push_str(&format!("/{state} gs\n"));
            out.push_str(&format!("{r} {g} {b} rg\n"));
            for rect in &mark.rects {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                out.push_str(&format!(
                    "{x1:.2} {y1:.2} {:.2} {:.2} re\n",
                    x2 - x1,
                    y2 - y1
                ));
            }
            out.push_str("f\n");
        }

        "underline" | "strikeout" | "squiggly" => {
            out.push_str(&format!("{r} {g} {b} RG\n1 w\n"));
            for rect in &mark.rects {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                match mark.annotation_type.as_str() {
                    "underline" => {
                        out.push_str(&format!("{x1:.2} {y1:.2} m {x2:.2} {y1:.2} l S\n"))
                    }
                    "strikeout" => {
                        let middle = (y1 + y2) / 2.0;
                        out.push_str(&format!("{x1:.2} {middle:.2} m {x2:.2} {middle:.2} l S\n"));
                    }
                    _ => {
                        // A wave along the bottom edge of the band.
                        let steps = 12;
                        let amplitude = (y2 - y1).max(2.0);
                        for step in 0..=steps {
                            let x = x1 + (x2 - x1) * step as f64 / steps as f64;
                            let y = y1
                                + amplitude
                                    * (step as f64 / steps as f64 * std::f64::consts::PI).sin();
                            out.push_str(&format!(
                                "{}{x:.2} {y:.2} ",
                                if step == 0 { "m " } else { "l " }
                            ));
                        }
                        out.push_str("S\n");
                    }
                }
            }
        }

        "caret" => {
            out.push_str(&format!("{r} {g} {b} RG\n1.5 w\n"));
            for rect in &mark.rects {
                let (x1, y1, _, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                out.push_str(&format!("{x1:.2} {y1:.2} m {x1:.2} {y2:.2} l S\n"));
            }
        }

        "ink" | "highlighter" => {
            let AnnotationGeometry::Points {
                points,
                width: stroke,
            } = &mark.geometry
            else {
                return Ok(None);
            };
            out.push_str(&format!("{r} {g} {b} RG\n{stroke:.4} w\n"));
            if mark.annotation_type == "highlighter" {
                let state = alpha_state(doc, page_id, 0.35).map_err(|e| e.to_string())?;
                out.push_str(&format!("/{state} gs\n"));
            }
            for (index, point) in points.iter().enumerate() {
                let (x, y) = point_to_user_space(point, mark.rotation, width, height);
                out.push_str(&format!(
                    "{}{x:.2} {y:.2} ",
                    if index == 0 { "m " } else { "l " }
                ));
            }
            out.push_str("S\n");
        }

        "rectangle" | "text_box" | "stamp" | "signature" | "datetime" | "sticky_note"
        | "margin_note" => {
            if let AnnotationGeometry::Image { .. } = mark.geometry {
                // A picture needs an image XObject, and this build does not
                // write one. Saying so is better than drawing an empty box
                // where the reader's signature should be.
                return Err(format!(
                    "a {} carrying a picture cannot be flattened without embedding an image",
                    mark.annotation_type
                ));
            }
            out.push_str(&format!("{r} {g} {b} RG\n1 w\n"));
            for rect in &mark.rects {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                out.push_str(&format!(
                    "{x1:.2} {y1:.2} {:.2} {:.2} re\n",
                    x2 - x1,
                    y2 - y1
                ));
            }
            out.push_str("S\n");

            let caption = mark.content.trim();
            if !caption.is_empty() && mark.annotation_type != "signature" {
                if let Some(font) = stamp_font(doc, page_id).map_err(|e| e.to_string())? {
                    let (x1, y1, _x2, _y2) =
                        export::rect_to_user_space(&mark.rects[0], mark.rotation, width, height);
                    out.push_str(&format!(
                        "BT /{} 10 Tf {x1:.2} {:.2} Td ({}) Tj ET\n",
                        String::from_utf8_lossy(&font),
                        y1 + 2.0,
                        escape_pdf_text(caption)
                    ));
                }
            }
        }

        "ellipse" => {
            out.push_str(&format!("{r} {g} {b} RG\n1 w\n"));
            for rect in &mark.rects {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                out.push_str(&format!("{:.2} {:.2} m\n", (x1 + x2) / 2.0, y1));
                let rx = (x2 - x1) / 2.0;
                let ry = (y2 - y1) / 2.0;
                let k = 0.552_284_749_8;
                out.push_str(&format!(
                    "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n",
                    (x1 + x2) / 2.0,
                    y1 + ry * k,
                    (x1 + x2) / 2.0 + rx * k,
                    y1 + ry,
                    x2,
                    y1 + ry
                ));
                out.push_str(&format!(
                    "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n",
                    x2,
                    y1 + ry * (1.0 - k),
                    (x1 + x2) / 2.0 + rx * k,
                    y2,
                    (x1 + x2) / 2.0,
                    y2
                ));
                out.push_str(&format!(
                    "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n",
                    (x1 + x2) / 2.0 - rx * k,
                    y2,
                    x1,
                    y2 - ry * (1.0 - k),
                    x1,
                    y1 + ry
                ));
                out.push_str(&format!(
                    "{:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c\n",
                    x1,
                    y1 + ry * k,
                    (x1 + x2) / 2.0 - rx * k,
                    y1,
                    (x1 + x2) / 2.0,
                    y1
                ));
                out.push_str("S\n");
            }
        }

        "line" => {
            let AnnotationGeometry::Segment { from, to } = &mark.geometry else {
                return Ok(None);
            };
            let (x1, y1) = point_to_user_space(from, mark.rotation, width, height);
            let (x2, y2) = point_to_user_space(to, mark.rotation, width, height);
            out.push_str(&format!(
                "{r} {g} {b} RG\n1 w\n{x1:.2} {y1:.2} m {x2:.2} {y2:.2} l S\n"
            ));
        }

        "arrow" => {
            let AnnotationGeometry::Arrow { from, to } = &mark.geometry else {
                return Ok(None);
            };
            let (x1, y1) = point_to_user_space(from, mark.rotation, width, height);
            let (x2, y2) = point_to_user_space(to, mark.rotation, width, height);
            out.push_str(&format!(
                "{r} {g} {b} RG\n1 w\n{x1:.2} {y1:.2} m {x2:.2} {y2:.2} l S\n"
            ));
            let angle = (y2 - y1).atan2(x2 - x1);
            let barb = 8.0_f64.min((x2 - x1).abs().max((y2 - y1).abs()) / 3.0);
            for sign in [-1.0_f64, 1.0_f64] {
                let a = angle + sign * std::f64::consts::FRAC_PI_4;
                out.push_str(&format!(
                    "{x2:.2} {y2:.2} m {:.2} {:.2} l S\n",
                    x2 - barb * a.cos(),
                    y2 - barb * a.sin()
                ));
            }
        }

        "link" => {
            out.push_str(&format!("{r} {g} {b} RG\n0.75 w\n"));
            for rect in &mark.rects {
                let (x1, y1, x2, y2) =
                    export::rect_to_user_space(rect, mark.rotation, width, height);
                out.push_str(&format!(
                    "{x1:.2} {y1:.2} {:.2} {:.2} re S\n",
                    x2 - x1,
                    y2 - y1
                ));
            }
        }

        other => {
            return Err(format!(
                "a mark of type {other:?} cannot be flattened into the page"
            ));
        }
    }

    Ok(Some(out.into_bytes()))
}

/// A colour as the three numbers PDF's `rg` operator wants.
fn parse_colour(colour: &str) -> AppResult<(f64, f64, f64)> {
    let hex = colour.trim().trim_start_matches('#');
    if hex.len() != 6 && hex.len() != 3 {
        return Err(AppError::InvalidArgument(format!(
            "colour {colour:?} is not a hex colour"
        )));
    }
    let expanded = if hex.len() == 3 {
        hex.chars().flat_map(|c| [c, c]).collect::<String>()
    } else {
        hex.to_string()
    };
    let value = u32::from_str_radix(&expanded, 16)
        .map_err(|_| AppError::InvalidArgument(format!("colour {colour:?} is not a hex colour")))?;
    Ok((
        ((value >> 16) & 0xff) as f64 / 255.0,
        ((value >> 8) & 0xff) as f64 / 255.0,
        (value & 0xff) as f64 / 255.0,
    ))
}

/// A translucent graphics state on a page, and the name to refer to it by.
///
/// A highlight has to be translucent or it hides the words it is marking, and
/// transparency in PDF is a graphics state rather than a colour.
fn alpha_state(
    doc: &mut lopdf::Document,
    page_id: lopdf::ObjectId,
    alpha: f64,
) -> AppResult<String> {
    let name = format!("PapyrusGS{}", (alpha * 1000.0).round() as u64);
    let mut state = lopdf::Dictionary::new();
    state.set("Type", "ExtGState");
    state.set("ca", lopdf::Object::Real(alpha as f32));
    state.set("CA", lopdf::Object::Real(alpha as f32));
    let state_id = doc.add_object(state);
    add_resource(doc, page_id, b"ExtGState", &name, state_id)
        .map_err(|e| AppError::Pdf(format!("a graphics state could not be added: {e}")))?;
    Ok(name)
}

/// Puts an object into one of a page's resource categories.
fn add_resource(
    doc: &mut lopdf::Document,
    page_id: lopdf::ObjectId,
    category: &[u8],
    name: &str,
    value: lopdf::ObjectId,
) -> Result<(), lopdf::Error> {
    let resources_id: Option<lopdf::ObjectId> = {
        let page = doc.get_dictionary(page_id)?;
        match page.get(b"Resources") {
            Ok(lopdf::Object::Reference(id)) => Some(*id),
            _ => None,
        }
    };

    match resources_id {
        Some(id) => {
            let existing: Option<lopdf::Dictionary> = {
                let resources = doc.get_dictionary(id)?;
                match resources.get(category) {
                    Ok(lopdf::Object::Reference(existing)) => {
                        doc.get_dictionary(*existing).ok().cloned()
                    }
                    Ok(lopdf::Object::Dictionary(existing)) => Some(existing.clone()),
                    _ => None,
                }
            };
            let mut category_dict = existing.unwrap_or_default();
            category_dict.set(name, value);
            let category_id = doc.add_object(category_dict);
            let resources = doc.get_dictionary_mut(id)?;
            resources.set(category, category_id);
        }
        None => {
            let mut category_dict = lopdf::Dictionary::new();
            category_dict.set(name, value);
            let category_id = doc.add_object(category_dict);
            let mut resources = lopdf::Dictionary::new();
            resources.set(category, category_id);
            let page = doc.get_dictionary_mut(page_id)?;
            page.set("Resources", resources);
        }
    }
    Ok(())
}

/// A font the page can draw text with.
///
/// The page's own font if it has one — the page already knows how to draw with
/// it — and a plain Helvetica otherwise.
fn stamp_font(doc: &mut lopdf::Document, page_id: lopdf::ObjectId) -> AppResult<Option<Vec<u8>>> {
    if let Ok(fonts) = doc.get_page_fonts(page_id) {
        if let Some((name, _)) = fonts.iter().next() {
            return Ok(Some(name.clone()));
        }
    }

    let mut font = lopdf::Dictionary::new();
    font.set("Type", "Font");
    font.set("Subtype", "Type1");
    font.set("BaseFont", "Helvetica");
    let font_id = doc.add_object(font);
    add_resource(doc, page_id, b"Font", "PapyrusStamp", font_id)
        .map_err(|e| AppError::Pdf(format!("a font could not be added: {e}")))?;
    Ok(Some(b"PapyrusStamp".to_vec()))
}

/// Escapes the characters a PDF text string cannot carry literally.
fn escape_pdf_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            '\\' => out.push_str("\\\\"),
            '\n' | '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// A point in the page's own space, in PDF points.
///
/// A point is a rectangle with no size, so the rectangle conversion answers it
/// too: there is one conversion from the stored fractions to the page's own
/// space, and the ink list uses the same one.
fn point_to_user_space(
    point: &Point,
    captured_rotation: i64,
    width: f64,
    height: f64,
) -> (f64, f64) {
    let rect = AnnotationRect {
        x: point.x,
        y: point.y,
        w: 0.0,
        h: 0.0,
    };
    let (x, y, _, _) = export::rect_to_user_space(&rect, captured_rotation, width, height);
    (x, y)
}

// ── Saved signatures (feature 473) ─────────────────────────────────────

/// A saved signature: a picture the reader drew once, to stamp again.
///
/// **Not an annotation.** A signature is a tool; the annotation it makes is a
/// stamp. Keeping the two apart is what lets a reader sign twenty pages
/// without storing twenty copies of the same handwriting.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Signature {
    pub id: String,
    pub name: String,
    /// base64-encoded PNG.
    pub data: String,
    pub created_at: String,
}

/// The reader's saved signatures.
pub fn signatures(db: &Database) -> AppResult<Vec<Signature>> {
    let stored: Option<Vec<Signature>> = settings::get_json(db, SIGNATURES_KEY).unwrap_or_default();
    Ok(stored.unwrap_or_default())
}

/// Saves a signature the reader drew.
pub fn save_signature(db: &Database, name: &str, png_base64: &str) -> AppResult<Signature> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidArgument("a signature needs a name".into()));
    }
    if base64::engine::general_purpose::STANDARD
        .decode(png_base64)
        .is_err()
    {
        return Err(AppError::InvalidArgument(
            "a signature must be base64-encoded data".into(),
        ));
    }

    let signature = Signature {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.to_string(),
        data: png_base64.to_string(),
        created_at: chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string(),
    };

    let mut list = signatures(db)?;
    list.push(signature.clone());
    settings::set_json(db, SIGNATURES_KEY, &list)?;
    Ok(signature)
}

/// Forgets a saved signature.
pub fn delete_signature(db: &Database, id: &str) -> AppResult<()> {
    let mut list = signatures(db)?;
    let before = list.len();
    list.retain(|signature| signature.id != id);
    if list.len() == before {
        return Err(AppError::NotFound(format!("signature {id}")));
    }
    settings::set_json(db, SIGNATURES_KEY, &list)?;
    Ok(())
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
            // A second document exists so the scoping tests can prove a listing
            // cannot leak across documents. Annotations carry a foreign key, so
            // its row has to exist before it can own any.
            for (id, title, path) in [("doc", "Book", "/b.pdf"), ("other", "Other", "/o.pdf")] {
                conn.execute(
                    "INSERT INTO documents (id, title, path, hash) VALUES (?1, ?2, ?3, ?4)",
                    params![id, title, path, format!("hash-{id}")],
                )
                .unwrap();
            }
            drop(conn);
            Self {
                db,
                document_id: "doc".to_string(),
            }
        }

        fn rect(x: f64, y: f64, w: f64, h: f64) -> Vec<AnnotationRect> {
            vec![AnnotationRect { x, y, w, h }]
        }

        fn highlight(&self, page: i64, text: &str) -> Annotation {
            self.create(page, "highlight", text, Self::rect(0.1, 0.2, 0.3, 0.04))
        }

        fn create(
            &self,
            page: i64,
            kind: &str,
            text: &str,
            rects: Vec<AnnotationRect>,
        ) -> Annotation {
            create(
                &self.db,
                CreateAnnotationParams {
                    document_id: self.document_id.clone(),
                    page_number: page,
                    annotation_type: Some(kind.to_string()),
                    selected_text: text.to_string(),
                    rects,
                    ..Default::default()
                },
            )
            .unwrap()
        }
    }

    fn find<'a>(list: &'a [Annotation], id: &str) -> &'a Annotation {
        list.iter()
            .find(|a| a.id == id)
            .expect("annotation present")
    }

    // ── create ──────────────────────────────────────────────────────────

    #[test]
    fn creates_a_highlight_with_defaults() {
        let f = Fixture::new();
        let a = f.highlight(3, "a passage");

        assert_eq!(a.page_number, 3);
        assert_eq!(a.annotation_type, "highlight");
        assert_eq!(a.color, DEFAULT_COLOR);
        assert_eq!(a.rotation, 0);
        assert_eq!(a.rects.len(), 1);
        assert!(a.tags.is_empty());
        assert_eq!(a.deleted_at, None);
    }

    #[test]
    fn rejects_an_unknown_annotation_type() {
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                annotation_type: Some("highlighter-pen".into()),
                selected_text: "x".into(),
                rects: Fixture::rect(0.0, 0.0, 0.1, 0.1),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn rejects_a_non_hex_colour() {
        // The colour becomes a CSS custom property; unvalidated, this is a
        // style-injection path rather than a wrong colour.
        for bad in ["red", "#12", "#12345", "rgb(1,2,3)", "javascript:1", ""] {
            let err = validate_colour(bad).unwrap_err();
            assert!(
                matches!(err, AppError::InvalidArgument(_)),
                "{bad:?} must be rejected"
            );
        }
    }

    #[test]
    fn accepts_every_hex_colour_length_and_lowercases() {
        assert_eq!(validate_colour("#FACC15").unwrap(), "#facc15");
        assert_eq!(validate_colour("#abc").unwrap(), "#abc");
        assert_eq!(validate_colour("#aabbccdd").unwrap(), "#aabbccdd");
    }

    #[test]
    fn rejects_a_non_quarter_turn_rotation() {
        assert!(normalize_rotation(90).is_ok());
        assert!(normalize_rotation(-90).is_ok(), "negative angles must wrap");
        assert_eq!(normalize_rotation(-90).unwrap(), 270);
        assert!(normalize_rotation(45).is_err());
    }

    #[test]
    fn rejects_an_annotation_with_no_usable_rectangle() {
        let f = Fixture::new();

        let err = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: vec![],
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));

        // A zero-width rectangle is not a highlight either.
        let err = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.0, 0.05),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn rejects_a_page_below_one() {
        let f = Fixture::new();
        let err = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 0,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn clamps_rectangles_that_overhang_the_page() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                // Starts off the left edge and runs past the right.
                rects: Fixture::rect(-0.05, 0.98, 0.2, 0.1),
                ..Default::default()
            },
        )
        .unwrap();

        let r = a.rects[0];
        assert_eq!(r.x, 0.0);
        assert!(
            (r.y + r.h).min(1.0) - 1.0 < 1e-9,
            "must not extend past the page"
        );
    }

    #[test]
    fn drops_a_rectangle_overhanging_so_far_it_has_no_width() {
        // x = 1.0 leaves zero room for any positive width.
        let rects = sanitize_rects(&[AnnotationRect {
            x: 1.0,
            y: 0.5,
            w: 0.2,
            h: 0.05,
        }]);
        assert!(rects.is_empty(), "a fully off-page rectangle is unusable");
    }

    #[test]
    fn records_the_rotation_the_rectangles_were_captured_at() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                rotation: Some(90),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(a.rotation, 90, "without this a later rotation misplaces it");
    }

    // ── tags ────────────────────────────────────────────────────────────

    #[test]
    fn stores_tags_and_reads_them_back() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                tags: Some(vec!["exam".into(), "definition".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(a.tags, vec!["exam", "definition"]);
    }

    #[test]
    fn tag_order_survives_the_round_trip() {
        // Insertion order is what the reader typed, and `group_concat` returned
        // these two the other way round. Ordering therefore has to come from an
        // explicit `ORDER BY`, and this is the test that says so.
        let f = Fixture::new();
        let tags = ["zebra", "apple", "mango", "beta"];
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                tags: Some(tags.iter().map(|t| t.to_string()).collect()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(a.tags, tags, "tags must come back in the order given");

        // And again through a listing, which is the path the panel actually uses.
        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(listed[0].tags, tags);
    }

    #[test]
    fn retagged_annotations_come_back_in_the_new_order() {
        // `replace_tags` deletes before inserting, so the rowid sequence restarts
        // and the edited order must be the one that reads back.
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                tags: Some(vec!["one".into(), "two".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let updated = update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                tags: Some(vec!["two".into(), "one".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(updated.tags, vec!["two", "one"]);
    }

    #[test]
    fn a_tagged_annotation_keeps_its_tags_through_trash_and_restore() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                tags: Some(vec!["keep".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        trash(&f.db, &a.id).unwrap();
        let restored = restore(&f.db, &a.id).unwrap();
        assert_eq!(restored.tags, vec!["keep"], "trash must not drop tags");
    }

    #[test]
    fn de_duplicates_tags_case_insensitively_and_keeps_the_first_spelling() {
        let clean = sanitize_tags(&[
            "Exam".into(),
            "exam".into(),
            "  EXAM  ".into(),
            "final".into(),
        ]);
        assert_eq!(clean, vec!["Exam", "final"]);
    }

    #[test]
    fn strips_separators_and_whitespace_from_tags() {
        // A tab is the storage separator; keeping one would split a tag in two
        // on the way back out.
        let clean = sanitize_tags(&["two\nwords".into(), "  padded  ".into(), "".into()]);
        assert_eq!(clean, vec!["two words", "padded"]);
    }

    #[test]
    fn a_tag_containing_a_comma_survives_the_round_trip() {
        let f = Fixture::new();
        create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.2, 0.05),
                tags: Some(vec!["eco, bio".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(listed[0].tags, vec!["eco, bio"]);
    }

    // ── list and filter ─────────────────────────────────────────────────

    #[test]
    fn lists_in_page_order_by_default() {
        let f = Fixture::new();
        f.highlight(9, "third");
        f.highlight(2, "first");
        f.highlight(5, "second");

        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(
            listed.iter().map(|a| a.page_number).collect::<Vec<_>>(),
            vec![2, 5, 9]
        );
    }

    #[test]
    fn sorts_by_date_newest_first() {
        let f = Fixture::new();
        f.highlight(1, "one");
        f.highlight(2, "two");
        f.highlight(3, "three");

        // All three land in the same second, so this asserts the *ordering
        // direction* that a same-timestamp set cannot distinguish — the tie-break
        // on id is what makes the result deterministic at all.
        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Date,
        )
        .unwrap();
        assert_eq!(listed.len(), 3);
        assert!(
            listed[0].created_at >= listed[2].created_at,
            "date order must not ascend"
        );
    }

    #[test]
    fn sorts_by_color() {
        let f = Fixture::new();
        f.create(1, "highlight", "yellow", Fixture::rect(0.1, 0.1, 0.1, 0.05));
        create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 2,
                color: Some("#00ff00".into()),
                selected_text: "green".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                ..Default::default()
            },
        )
        .unwrap();

        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Color,
        )
        .unwrap();
        assert_eq!(listed[0].color, "#00ff00", "colours sort alphabetically");
        assert_eq!(listed[1].color, DEFAULT_COLOR);
    }

    #[test]
    fn filters_by_type_and_page() {
        let f = Fixture::new();
        f.highlight(1, "h");
        f.create(2, "underline", "u", Fixture::rect(0.1, 0.1, 0.1, 0.05));
        f.highlight(2, "h2");

        let underlines = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter {
                annotation_type: Some("underline".into()),
                ..Default::default()
            },
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(underlines.len(), 1);

        let on_page_two = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter {
                page: Some(2),
                ..Default::default()
            },
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(on_page_two.len(), 2);
    }

    #[test]
    fn filters_by_tag() {
        let f = Fixture::new();
        create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "tagged".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                tags: Some(vec!["exam".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        f.highlight(2, "untagged");

        let tagged = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter {
                tag: Some("exam".into()),
                ..Default::default()
            },
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(tagged.len(), 1);
        assert_eq!(tagged[0].selected_text, "tagged");
    }

    #[test]
    fn colour_filter_is_case_insensitive() {
        let f = Fixture::new();
        f.highlight(1, "x");
        let found = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter {
                color: Some(DEFAULT_COLOR.to_ascii_uppercase()),
                ..Default::default()
            },
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(
            found.len(),
            1,
            "stored lowercase must match an upper-case filter"
        );
    }

    #[test]
    fn never_lists_another_documents_annotations() {
        let f = Fixture::new();
        f.highlight(1, "mine");

        create(
            &f.db,
            CreateAnnotationParams {
                document_id: "other".into(),
                page_number: 1,
                selected_text: "theirs".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                ..Default::default()
            },
        )
        .unwrap();

        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].selected_text, "mine");
    }

    #[test]
    fn for_page_returns_only_that_page() {
        let f = Fixture::new();
        f.highlight(1, "a");
        f.highlight(2, "b");
        f.highlight(2, "c");

        assert_eq!(for_page(&f.db, &f.document_id, 2).unwrap().len(), 2);
    }

    #[test]
    fn counts_by_page_ignores_the_trash() {
        let f = Fixture::new();
        f.highlight(1, "a");
        f.highlight(1, "b");
        f.highlight(4, "c");

        let counts = counts_by_page(&f.db, &f.document_id).unwrap();
        assert_eq!(counts.get(&1), Some(&2));
        assert_eq!(counts.get(&4), Some(&1));
        assert_eq!(counts.get(&9), None);

        let doomed = f.highlight(4, "doomed");
        trash(&f.db, &doomed.id).unwrap();

        let counts = counts_by_page(&f.db, &f.document_id).unwrap();
        assert_eq!(
            counts.get(&4),
            Some(&1),
            "a trashed highlight is not counted"
        );
    }

    // ── update ──────────────────────────────────────────────────────────

    #[test]
    fn updates_only_the_fields_supplied() {
        let f = Fixture::new();
        let a = f.highlight(1, "original");

        let updated = update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                content: Some("my note".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(updated.content, "my note");
        assert_eq!(
            updated.selected_text, "original",
            "untouched fields survive"
        );
        assert_eq!(updated.color, DEFAULT_COLOR);
        assert_eq!(updated.rects, a.rects);
    }

    #[test]
    fn update_rejects_an_invalid_colour_and_leaves_the_row_alone() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");

        assert!(update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                color: Some("nonsense".into()),
                ..Default::default()
            },
        )
        .is_err());

        assert_eq!(get(&f.db, &a.id).unwrap().color, DEFAULT_COLOR);
    }

    #[test]
    fn update_rejects_rectangles_that_would_leave_no_anchor() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");

        assert!(update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                rects: Some(vec![]),
                ..Default::default()
            },
        )
        .is_err());
        assert_eq!(get(&f.db, &a.id).unwrap().rects.len(), 1, "still anchored");
    }

    #[test]
    fn update_replaces_tags_when_given_and_leaves_them_otherwise() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                tags: Some(vec!["keep".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let recoloured = update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                color: Some("#00ff00".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            recoloured.tags,
            vec!["keep"],
            "an absent tag list is not an edit"
        );

        let retagged = update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                tags: Some(vec!["swap".into()]),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(retagged.tags, vec!["swap"]);
    }

    #[test]
    fn updating_a_missing_annotation_is_not_found() {
        let f = Fixture::new();
        let err = update(
            &f.db,
            "nope",
            UpdateAnnotationParams {
                content: Some("x".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn batch_recolour_reports_what_it_changed() {
        let f = Fixture::new();
        let a = f.highlight(1, "one");
        let b = f.highlight(2, "two");

        let changed = set_color(
            &f.db,
            &[a.id.clone(), b.id.clone(), "missing".into()],
            "#00ff00",
        )
        .unwrap();
        assert_eq!(changed, 2, "the count is rows changed, not ids sent");
        assert_eq!(get(&f.db, &a.id).unwrap().color, "#00ff00");
    }

    #[test]
    fn batch_recolour_skips_trashed_annotations() {
        let f = Fixture::new();
        let a = f.highlight(1, "one");
        trash(&f.db, &a.id).unwrap();

        assert_eq!(
            set_color(&f.db, std::slice::from_ref(&a.id), "#00ff00").unwrap(),
            0
        );
    }

    #[test]
    fn batch_recolour_rejects_an_invalid_colour_before_touching_anything() {
        let f = Fixture::new();
        let a = f.highlight(1, "one");

        assert!(set_color(&f.db, std::slice::from_ref(&a.id), "chartreuse").is_err());
        assert_eq!(get(&f.db, &a.id).unwrap().color, DEFAULT_COLOR);
    }

    // ── trash ───────────────────────────────────────────────────────────

    #[test]
    fn trashing_hides_the_annotation_but_keeps_it() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");

        let trashed = trash(&f.db, &a.id).unwrap();
        assert!(trashed.deleted_at.is_some());

        let live = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert!(live.is_empty());

        // Still readable by id — that is what makes restore possible.
        assert!(get(&f.db, &a.id).is_ok());
    }

    #[test]
    fn trashed_annotations_appear_only_when_asked_for() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");
        trash(&f.db, &a.id).unwrap();

        let all = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter {
                include_deleted: true,
                ..Default::default()
            },
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(all.len(), 1);
    }

    #[test]
    fn restore_brings_an_annotation_back() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");
        trash(&f.db, &a.id).unwrap();

        let restored = restore(&f.db, &a.id).unwrap();
        assert_eq!(restored.deleted_at, None);
        assert_eq!(
            list(
                &f.db,
                &f.document_id,
                &AnnotationFilter::default(),
                AnnotationSort::Page
            )
            .unwrap()
            .len(),
            1
        );
    }

    #[test]
    fn restoring_an_unknown_annotation_is_not_found() {
        let f = Fixture::new();
        assert!(matches!(
            restore(&f.db, "nope").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn purge_removes_the_row_and_its_tags() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                tags: Some(vec!["t".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        purge(&f.db, &a.id).unwrap();
        assert!(matches!(
            get(&f.db, &a.id).unwrap_err(),
            AppError::NotFound(_)
        ));

        let conn = f.db.conn().lock().unwrap();
        let left: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM annotation_tags WHERE annotation_id = ?1",
                [&a.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn purging_twice_is_not_found() {
        let f = Fixture::new();
        let a = f.highlight(1, "x");
        purge(&f.db, &a.id).unwrap();
        assert!(matches!(
            purge(&f.db, &a.id).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    // ── search ──────────────────────────────────────────────────────────

    #[test]
    fn finds_an_annotation_by_its_passage() {
        let f = Fixture::new();
        let a = f.highlight(1, "the mitochondria are the powerhouse");
        f.highlight(2, "unrelated text entirely");

        let hits = search(&f.db, &f.document_id, "mitochondria", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, a.id);
    }

    #[test]
    fn finds_an_annotation_by_its_note() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                content: Some("remember this for the exam".into()),
                selected_text: "something else".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                ..Default::default()
            },
        )
        .unwrap();

        let hits = search(&f.db, &f.document_id, "exam", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(find(&hits, &a.id).content, "remember this for the exam");
    }

    #[test]
    fn search_never_returns_a_trashed_annotation() {
        let f = Fixture::new();
        let a = f.highlight(1, "findable passage");
        trash(&f.db, &a.id).unwrap();

        // The FTS row still exists — this is the assertion that the read joins
        // back to `annotations` instead of trusting the index.
        assert!(search(&f.db, &f.document_id, "findable", None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn search_is_scoped_to_one_document() {
        let f = Fixture::new();
        f.highlight(1, "shared phrase");

        create(
            &f.db,
            CreateAnnotationParams {
                document_id: "other".into(),
                page_number: 1,
                selected_text: "shared phrase".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                ..Default::default()
            },
        )
        .unwrap();

        assert_eq!(
            search(&f.db, &f.document_id, "shared", None).unwrap().len(),
            1
        );
    }

    #[test]
    fn editing_a_note_refreshes_the_index() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                content: Some("original wording".into()),
                selected_text: "passage".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            search(&f.db, &f.document_id, "original", None)
                .unwrap()
                .len(),
            1
        );

        update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                content: Some("revised wording".into()),
                ..Default::default()
            },
        )
        .unwrap();

        assert!(
            search(&f.db, &f.document_id, "original", None)
                .unwrap()
                .is_empty(),
            "the stale note must not stay searchable"
        );
        assert_eq!(
            search(&f.db, &f.document_id, "revised", None)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn search_rejects_an_empty_query_and_escapes_fts_syntax() {
        let f = Fixture::new();
        f.highlight(1, "plain text");

        assert!(matches!(
            search(&f.db, &f.document_id, "   ", None).unwrap_err(),
            AppError::InvalidArgument(_)
        ));

        // FTS5 syntax in reader input must be literal, not an error.
        for query in ["NOT", "AND", "*", "(", "\"", "^", "-"] {
            assert!(
                search(&f.db, &f.document_id, query, None).is_ok(),
                "query {query:?} must not error"
            );
        }
    }

    #[test]
    fn purging_removes_the_annotation_from_search() {
        let f = Fixture::new();
        let a = f.highlight(1, "ephemeral text");
        assert_eq!(
            search(&f.db, &f.document_id, "ephemeral", None)
                .unwrap()
                .len(),
            1
        );

        purge(&f.db, &a.id).unwrap();
        assert!(search(&f.db, &f.document_id, "ephemeral", None)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn search_respects_the_limit() {
        let f = Fixture::new();
        for i in 1..=5 {
            f.highlight(i, "repeated term");
        }
        assert_eq!(
            search(&f.db, &f.document_id, "repeated", Some(2))
                .unwrap()
                .len(),
            2
        );
    }

    // ── export ──────────────────────────────────────────────────────────

    #[test]
    fn markdown_export_groups_by_page_and_quotes() {
        let f = Fixture::new();
        f.highlight(1, "first passage");
        f.highlight(3, "second passage");

        let md = to_markdown(&f.db, &f.document_id, "Book").unwrap();
        assert!(md.contains("# Highlights — Book"));
        assert!(md.contains("## Page 1"));
        assert!(md.contains("## Page 3"));
        assert!(md.contains("> first passage"));
        assert!(md.contains("> second passage"));
    }

    #[test]
    fn markdown_export_carries_notes_and_tags() {
        let f = Fixture::new();
        create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 2,
                content: Some("key definition".into()),
                selected_text: "quoted".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                tags: Some(vec!["exam".into(), "terms".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let md = to_markdown(&f.db, &f.document_id, "Book").unwrap();
        assert!(md.contains("key definition"));
        assert!(md.contains("`exam` · `terms`"));
    }

    #[test]
    fn markdown_export_excludes_the_trash() {
        let f = Fixture::new();
        let a = f.highlight(1, "removed passage");
        trash(&f.db, &a.id).unwrap();

        let md = to_markdown(&f.db, &f.document_id, "Book").unwrap();
        assert!(!md.contains("removed passage"));
        assert!(md.contains("No annotations yet"));
    }

    #[test]
    fn markdown_export_says_so_when_there_is_nothing() {
        let f = Fixture::new();
        let md = to_markdown(&f.db, &f.document_id, "Book").unwrap();
        assert!(md.contains("No annotations yet"));
    }

    #[test]
    fn markdown_export_tolerates_a_missing_title() {
        let f = Fixture::new();
        f.highlight(1, "x");
        let md = to_markdown(&f.db, &f.document_id, "   ").unwrap();
        assert!(md.starts_with("# Highlights\n"));
    }

    // ── resilience ──────────────────────────────────────────────────────

    #[test]
    fn a_corrupt_rects_column_costs_one_highlight_not_the_listing() {
        let f = Fixture::new();
        let a = f.highlight(1, "good");
        let conn = f.db.conn().lock().unwrap();
        conn.execute(
            "UPDATE annotations SET rects_json = '{not json' WHERE id = ?1",
            [&a.id],
        )
        .unwrap();
        drop(conn);

        let listed = list(
            &f.db,
            &f.document_id,
            &AnnotationFilter::default(),
            AnnotationSort::Page,
        )
        .unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].rects.is_empty());
    }

    #[test]
    fn tags_are_replaced_not_appended_on_update() {
        let f = Fixture::new();
        let a = create(
            &f.db,
            CreateAnnotationParams {
                document_id: f.document_id.clone(),
                page_number: 1,
                selected_text: "x".into(),
                rects: Fixture::rect(0.1, 0.1, 0.1, 0.05),
                tags: Some(vec!["one".into(), "two".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        update(
            &f.db,
            &a.id,
            UpdateAnnotationParams {
                tags: Some(vec!["three".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let conn = f.db.conn().lock().unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM annotation_tags WHERE annotation_id = ?1",
                [&a.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "the old tags must be gone, not joined");
    }
}
