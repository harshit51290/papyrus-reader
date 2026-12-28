//! Data models shared across the application.
//!
//! Every struct here derives [`serde::Serialize`] and [`serde::Deserialize`] so
//! that it can be passed over the Tauri IPC bridge as JSON.

use serde::{Deserialize, Serialize};

// ── Document ──────────────────────────────────────────────────────────

/// Read-status enum for a document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadStatus {
    Unread,
    Reading,
    Finished,
}

impl ReadStatus {
    /// Parse the SQLite text representation.
    ///
    /// Named `parse` rather than `from_str` so it does not shadow
    /// [`std::str::FromStr`], which is not implemented for this type.
    pub fn parse(s: &str) -> Self {
        match s {
            "reading" => Self::Reading,
            "finished" => Self::Finished,
            _ => Self::Unread,
        }
    }

    /// Convert to the SQLite text representation.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Unread => "unread",
            Self::Reading => "reading",
            Self::Finished => "finished",
        }
    }
}

/// A PDF document tracked in the library.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Document {
    pub id: String,
    pub title: String,
    pub author: String,
    pub path: String,
    pub hash: String,
    pub pages: i64,
    pub file_size: i64,
    pub cover_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub last_read_at: Option<String>,
    pub progress: f64,
    pub current_page: i64,
    pub rating: i64,
    pub read_status: String,
    pub favorite: bool,
    pub subject: String,
    pub keywords: String,
    pub creator: String,
    pub producer: String,
}

/// Parameters for creating a new document.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateDocumentParams {
    pub title: String,
    pub author: String,
    pub path: String,
    pub hash: String,
    pub pages: i64,
    pub file_size: i64,
    pub cover_path: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
}

/// Parameters for updating a document.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct UpdateDocumentParams {
    pub title: Option<String>,
    pub author: Option<String>,
    pub rating: Option<i64>,
    pub read_status: Option<String>,
    pub favorite: Option<bool>,
    pub current_page: Option<i64>,
    pub progress: Option<f64>,
}

// ── Collection ────────────────────────────────────────────────────────

/// A named collection (folder / shelf) that groups documents.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub icon: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub document_count: Option<i64>,
}

/// Parameters for creating a collection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateCollectionParams {
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub parent_id: Option<String>,
}

// ── Tag ───────────────────────────────────────────────────────────────

/// A tag that can be applied to documents.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: String,
    pub created_at: String,
    pub document_count: Option<i64>,
}

/// Parameters for creating a tag.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateTagParams {
    pub name: String,
    pub color: Option<String>,
}

// ── Annotation ────────────────────────────────────────────────────────

/// One rectangle anchoring an annotation to the page.
///
/// Stored as fractions of the page box rather than in PDF units or CSS pixels,
/// for one reason: those are the only units that stay correct when *any* of zoom,
/// rotation, window size or display scale changes. A highlight recorded in
/// pixels is correct for exactly one moment of one zoom level.
///
/// The frame these fractions are relative to is given by
/// [`Annotation::rotation`] — see there.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AnnotationRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// One point of a mark's geometry, as a fraction of the page.
///
/// The same frame as [`AnnotationRect`]: a fraction of the page box, measured
/// from the top left, in the frame the page was displayed in when the mark was
/// made.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// The precise geometry of a mark, as fractions of the page.
///
/// Separate from the annotation type, and deliberately a union of *geometry
/// kinds* rather than one shape with optional fields: an ink stroke is a list
/// of points, a rectangle is a box, a line is two points, an arrow is two
/// points and a head. One bag of optionals would let a line be drawn with a
/// rectangle's fill.
///
/// Every coordinate is a fraction of the page. The angle that frame was at is
/// stored on the annotation, not here.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnnotationGeometry {
    /// No precise geometry: the mark is described by its rectangles alone.
    None,
    /// A freehand stroke, with the width of the pen that drew it.
    Points { points: Vec<Point>, width: f64 },
    /// A box.
    Rect { x: f64, y: f64, w: f64, h: f64 },
    /// An ellipse, with its centre and its radii.
    Ellipse { cx: f64, cy: f64, rx: f64, ry: f64 },
    /// A line between two points.
    Segment { from: Point, to: Point },
    /// An arrow between two points; the head is drawn from them.
    Arrow { from: Point, to: Point },
    /// A caret: an insertion point and the height of the mark.
    Caret { x: f64, y: f64, h: f64 },
    /// A picture placed on the page: a signature, or an uploaded stamp.
    Image {
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        /// base64-encoded image data.
        data: String,
        mime: String,
    },
}

/// An annotation (highlight, underline, note) on a document page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Annotation {
    pub id: String,
    pub document_id: String,
    pub page_number: i64,
    pub annotation_type: String,
    /// The reader's own note about the passage (feature 498).
    pub content: String,
    pub color: String,
    pub selected_text: String,
    /// One rectangle per line of the selection (feature 451).
    pub rects: Vec<AnnotationRect>,
    /// Free-form labels (feature 499).
    pub tags: Vec<String>,
    /// The page's total rotation, in degrees, when `rects` were captured.
    ///
    /// Necessary, not decorative: a page turned 90° after highlighting would
    /// otherwise place every rectangle against the wrong edges. The angle
    /// cannot be recovered from the rectangles, so it has to be stored.
    pub rotation: i64,
    /// The layer this mark belongs to (feature 478).
    ///
    /// The empty string is the default layer — the one every mark belongs to
    /// until the reader files it somewhere else.
    pub layer: String,
    /// The mark's precise geometry, when it has any (features 461–469).
    ///
    /// `None` for the band marks: a highlight is described by its rectangles
    /// alone.
    pub geometry: AnnotationGeometry,
    pub created_at: String,
    pub updated_at: String,
    /// Set when the annotation is in the trash (feature 497).
    pub deleted_at: Option<String>,
}

/// Parameters for creating an annotation.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateAnnotationParams {
    pub document_id: String,
    pub page_number: i64,
    pub annotation_type: Option<String>,
    pub content: Option<String>,
    pub color: Option<String>,
    pub selected_text: String,
    pub rects: Vec<AnnotationRect>,
    pub rotation: Option<i64>,
    pub tags: Option<Vec<String>>,
    /// The layer to file the mark in; omitted means the default layer.
    pub layer: Option<String>,
    /// The mark's precise geometry, for the kinds that have one.
    pub geometry: Option<AnnotationGeometry>,
}

/// A partial update. Only the fields that are `Some` are written.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateAnnotationParams {
    pub annotation_type: Option<String>,
    pub content: Option<String>,
    pub color: Option<String>,
    pub rects: Option<Vec<AnnotationRect>>,
    pub rotation: Option<i64>,
    pub tags: Option<Vec<String>>,
}

/// Which annotations [`crate::services::annotations::list`] should return.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnnotationFilter {
    pub annotation_type: Option<String>,
    pub color: Option<String>,
    pub tag: Option<String>,
    pub page: Option<i64>,
    /// Include trashed annotations. Off by default — a reader asking for their
    /// highlights means the live ones.
    #[serde(default)]
    pub include_deleted: bool,
}

/// How a listing is ordered (features 481–483).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AnnotationSort {
    /// By page, then top-to-bottom. The reading order.
    #[default]
    Page,
    /// By colour, so a study's colour-coding scheme can be worked through.
    Color,
    /// Most recently created first.
    Date,
}

// ── Bookmark ──────────────────────────────────────────────────────────

/// What a bookmark is for.
///
/// Three kinds, one column. They are all a place in a document, which is why
/// they share a table, but they are not the same thing and the reader treats
/// them differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BookmarkKind {
    /// The reader named it themselves (features 508, 509, 513, 516).
    Named,
    /// The one-click star made it (feature 511).
    Quick,
    /// The position the app keeps for the reader (feature 515).
    Auto,
}

impl BookmarkKind {
    /// Parse the SQLite text representation.
    ///
    /// Named `parse` rather than `from_str` so it does not shadow
    /// [`std::str::FromStr`], which is not implemented for this type.
    pub fn parse(s: &str) -> Self {
        match s {
            "quick" => Self::Quick,
            "auto" => Self::Auto,
            _ => Self::Named,
        }
    }

    /// Convert to the SQLite text representation.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Named => "named",
            Self::Quick => "quick",
            Self::Auto => "auto",
        }
    }
}

/// A bookmark within a document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bookmark {
    pub id: String,
    pub document_id: String,
    pub page_number: i64,
    pub title: String,
    /// The reader's own note about the place (feature 513).
    pub note: String,
    pub color: String,
    /// What the bookmark is for. See [`BookmarkKind`].
    pub kind: BookmarkKind,
    /// The folder the bookmark is filed in (feature 510).
    pub folder_id: Option<String>,
    /// Where on the page the bookmark sits, as a fraction from the top.
    ///
    /// A fraction rather than a pixel count, so it survives a zoom exactly as
    /// the annotation rectangles do.
    pub y_offset: f64,
    pub created_at: String,
    pub updated_at: String,
}

/// Parameters for creating a bookmark.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateBookmarkParams {
    pub document_id: String,
    pub page_number: i64,
    pub title: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub kind: Option<BookmarkKind>,
    pub folder_id: Option<String>,
    pub y_offset: Option<f64>,
}

/// A partial update. Only the fields that are `Some` are written.
///
/// `unfile` is a separate flag rather than a nullable `folder_id` because
/// serde reads an absent key and an explicit `null` as the same thing, so one
/// nullable field cannot say both "leave the folder alone" and "take the
/// bookmark out of its folder".
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateBookmarkParams {
    pub title: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub folder_id: Option<String>,
    /// Files the bookmark out of whatever folder it was in.
    pub unfile: bool,
    pub y_offset: Option<f64>,
}

/// A folder that groups bookmarks (feature 510).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BookmarkFolder {
    pub id: String,
    pub document_id: String,
    pub name: String,
    pub color: String,
    /// The folder this one sits inside, for nesting.
    pub parent_id: Option<String>,
    pub created_at: String,
    /// How many bookmarks are filed in it.
    pub bookmark_count: i64,
}

/// Parameters for creating a bookmark folder.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateBookmarkFolderParams {
    pub document_id: String,
    pub name: String,
    pub color: Option<String>,
    pub parent_id: Option<String>,
}

/// One page the reader has been on (feature 517).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadingPosition {
    pub page_number: i64,
    pub first_seen: String,
    pub last_seen: String,
    pub visits: i64,
}

// ── Reading Progress ──────────────────────────────────────────────────

/// Per-document reading progress tracking.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadingProgress {
    pub id: String,
    pub document_id: String,
    pub current_page: i64,
    pub total_pages: i64,
    pub scroll_position: f64,
    pub zoom_level: f64,
    pub view_mode: String,
    pub updated_at: String,
}

// ── Settings ──────────────────────────────────────────────────────────

/// A single key-value setting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Setting {
    pub key: String,
    pub value: String,
    pub updated_at: String,
}

// ── Search ────────────────────────────────────────────────────────────

/// A search result with snippet context.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResult {
    pub document_id: String,
    pub page_number: i64,
    pub snippet: String,
    pub rank: f64,
}

/// A library search result (document-level).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibrarySearchResult {
    pub document: Document,
    pub score: f64,
}

/// Which library metadata a `field:value` term narrows on (feature 561).
///
/// One vocabulary, deliberately. The field-syntax parser, the metadata matcher
/// and the `field` a metadata hit reports all read this enum, so there is
/// exactly one list of searchable field names in the codebase. Adding a field
/// means adding a variant here plus one arm to [`MetadataField::column`] — never
/// a second list somewhere else that can drift out of step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetadataField {
    Title,
    Author,
    Subject,
    Keywords,
    Creator,
    /// A tag name. Tags live in `tags`, not on `documents`, which is why
    /// [`MetadataField::column`] has nothing to say about this variant.
    Tag,
}

impl MetadataField {
    /// Every field, in the order a reader meets them in the UI.
    pub const ALL: [MetadataField; 6] = [
        MetadataField::Title,
        MetadataField::Author,
        MetadataField::Subject,
        MetadataField::Keywords,
        MetadataField::Creator,
        MetadataField::Tag,
    ];

    /// The `field:` keyword a reader types for this field.
    pub fn keyword(&self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Author => "author",
            Self::Subject => "subject",
            Self::Keywords => "keywords",
            Self::Creator => "creator",
            Self::Tag => "tag",
        }
    }

    /// Reads a `field:` keyword, case-insensitively.
    ///
    /// Returns `None` for an unknown keyword rather than an error, because a
    /// colon is ordinary text in most of the things a reader types — a URL, a
    /// timestamp, `see also: chapter 2`. The caller treats an unknown keyword as
    /// free text, which is what a reader who typed `12:30` meant.
    pub fn from_keyword(raw: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|field| field.keyword().eq_ignore_ascii_case(raw))
    }

    /// The `documents` column this field reads, or `None` when it is not a
    /// column on `documents`.
    ///
    /// Nothing interpolates this into SQL today — metadata is matched in Rust,
    /// so there is no caller-controlled text anywhere near a query. It is kept
    /// because it is the answer to "where does this field actually live", which
    /// is the question anyone adding a field asks first, and getting it wrong
    /// means the field silently never matches anything.
    pub fn column(&self) -> Option<&'static str> {
        match self {
            Self::Title => Some("title"),
            Self::Author => Some("author"),
            Self::Subject => Some("subject"),
            Self::Keywords => Some("keywords"),
            Self::Creator => Some("creator"),
            Self::Tag => None,
        }
    }

    /// How much a match on this field counts for when ranking results.
    ///
    /// A title match is the strongest signal a library search has and a producer
    /// string is the weakest, so the fields are not interchangeable.
    pub fn weight(&self) -> f64 {
        match self {
            Self::Title => 1.0,
            Self::Author => 0.9,
            Self::Tag => 0.8,
            Self::Subject => 0.7,
            Self::Keywords => 0.6,
            Self::Creator => 0.5,
        }
    }
}

/// Search options: the knobs a search runs with, and nothing about *what* is
/// searched — that is [`SearchScope`]'s job.
///
/// Grouping filters here is what keeps scope out of it. Page filtering is the
/// one apparent exception: [`crate::services::search::search`] is the single
/// place that reads `page`, and it reads it to *build* a
/// [`SearchScope::Page`]. Nothing else consults it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SearchOptions {
    /// Match case exactly. Off means the porter tokenizer folds case.
    #[serde(default)]
    pub case_sensitive: bool,
    /// Require whole-word matches.
    #[serde(default)]
    pub whole_word: bool,
    /// Interpret the query as a regular expression.
    #[serde(default)]
    pub regex: bool,
    /// Restrict results to one page (1-based).
    #[serde(default)]
    pub page: Option<i64>,
    /// Cap on returned hits.
    #[serde(default)]
    pub limit: Option<i64>,
    /// Cap on returned hits from any one document, when the scope is the whole
    /// library. One very repetitive book should not fill the result list and
    /// hide the other 299.
    #[serde(default)]
    pub per_document_limit: Option<i64>,
}

/// How far a search reaches (feature 546).
///
/// Three strategies, one discriminated union. A page without a document, or a
/// document with no identity, are states the type cannot represent — which is
/// the whole point, because those are exactly the states a pair of booleans
/// (`all_docs`, `page_only`) starts producing.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SearchScope {
    /// Only one page of one document — what the reader is looking at.
    Page {
        document_id: String,
        page_number: i64,
    },
    /// The whole of one document.
    Document { document_id: String },
    /// Every document in the library (feature 547).
    #[default]
    Library,
    /// Only the documents of one collection (feature 599) — a named slice of
    /// the library, so a search can stay inside it.
    Collection { collection_id: String },
}

impl SearchScope {
    /// The document this scope names, or `None` when it names none.
    pub fn document_id(&self) -> Option<&str> {
        match self {
            Self::Page { document_id, .. } | Self::Document { document_id } => Some(document_id),
            Self::Library | Self::Collection { .. } => None,
        }
    }
}

/// What a search looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchTarget {
    /// Only the indexed page text, through FTS5.
    Text,
    /// Only library metadata — title, author, subject, keywords, creator, tags
    /// (feature 548).
    Metadata,
    /// Both at once. Every hit says which it is.
    #[default]
    All,
}

/// A complete, replayable search: what was asked, where, over what, and with
/// which options.
///
/// One shape serves the live search, the saved search and the history entry, so
/// recalling any of the three re-runs the identical query rather than
/// reconstructing it from fields that might disagree.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct SearchDefinition {
    /// The query as typed, including any `field:value` terms (feature 561).
    pub query: String,
    #[serde(default)]
    pub scope: SearchScope,
    #[serde(default)]
    pub target: SearchTarget,
    #[serde(default)]
    pub options: SearchOptions,
}

/// A search the reader named and can recall (feature 555).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedSearch {
    pub id: String,
    /// Unique. Saving a second search under a name already in use is refused
    /// rather than silently shadowing the first.
    pub name: String,
    pub definition: SearchDefinition,
    pub created_at: String,
    pub updated_at: String,
}

/// One row of the reader's search history (feature 556).
///
/// The history is keyed by the query text, not by the run: running the same
/// search again moves the existing row to the top and counts the run, rather
/// than filling the list with the same question asked five times.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchHistoryEntry {
    pub id: String,
    /// The query as most recently typed for it.
    pub query: String,
    /// The scope it was last run in, so recalling it returns the reader to
    /// where they were.
    pub scope: SearchScope,
    pub created_at: String,
    pub last_run_at: String,
    pub run_count: i64,
}

// ── Sort / Filter ─────────────────────────────────────────────────────

/// Possible sort fields for the library.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SortField {
    Title,
    Author,
    CreatedAt,
    UpdatedAt,
    LastReadAt,
    Progress,
    Rating,
    FileSize,
    Pages,
}

/// Sort direction.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SortDirection {
    Asc,
    Desc,
}

impl SortField {
    /// The SQL column this field maps to.
    ///
    /// The returned `&'static str` is the reason a caller-supplied sort key can
    /// safely be interpolated: it is always one of these literals, never
    /// anything derived from user input.
    pub fn column(&self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Author => "author",
            Self::CreatedAt => "created_at",
            Self::UpdatedAt => "updated_at",
            Self::LastReadAt => "last_read_at",
            Self::Progress => "progress",
            Self::Rating => "rating",
            Self::FileSize => "file_size",
            Self::Pages => "pages",
        }
    }
}

/// Parameters for listing/filtering documents.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ListDocumentsParams {
    pub sort_field: Option<String>,
    pub sort_direction: Option<String>,
    pub read_status: Option<String>,
    pub favorite: Option<bool>,
    pub collection_id: Option<String>,
    pub tag_id: Option<String>,
    pub search_query: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// Library statistics summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryStats {
    pub total_documents: i64,
    pub total_pages: i64,
    pub total_annotations: i64,
    pub total_bookmarks: i64,
    pub total_collections: i64,
    pub total_tags: i64,
    pub documents_read: i64,
    pub documents_reading: i64,
    pub documents_unread: i64,
}

/// Table-of-contents entry from a PDF.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TocEntry {
    pub title: String,
    pub page_number: i64,
    pub level: i64,
    pub children: Vec<TocEntry>,
}

/// PDF page dimensions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageDimensions {
    pub width: f64,
    pub height: f64,
}

/// PDF metadata extracted from the file.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PdfMetadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
    pub creation_date: Option<String>,
    pub modification_date: Option<String>,
    pub page_count: i64,
}

// ── Narration (read-aloud) ─────────────────────────────────────────────

/// A half-open span of page text, measured in UTF-16 code units.
///
/// The unit is not arbitrary. The consumer of this number is the browser's text
/// layer — `Range.setStart` and `String.prototype.slice` — both of which index
/// UTF-16. Storing UTF-8 byte offsets would put the highlight one glyph off for
/// every non-ASCII character, which is to say for most of the documents a reader
/// most wants read aloud.
///
/// `start` is inclusive, `end` is exclusive: every language that reads it works
/// that way, and a span has no other reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CharSpan {
    pub start: u32,
    pub end: u32,
}

impl CharSpan {
    /// An empty span at the origin.
    pub const ZERO: Self = Self { start: 0, end: 0 };

    /// Builds a span, normalising an inverted one to empty rather than wrapping.
    ///
    /// `end < start` can only arrive from a hostile or buggy caller, and the
    /// `u32` subtraction in [`CharSpan::len`] would otherwise report four
    /// billion characters.
    pub fn new(start: u32, end: u32) -> Self {
        if end < start {
            return Self::ZERO;
        }
        Self { start, end }
    }

    /// Length in UTF-16 code units.
    pub fn len(&self) -> u32 {
        self.end.saturating_sub(self.start)
    }

    /// Whether the span covers nothing.
    pub fn is_empty(&self) -> bool {
        self.end <= self.start
    }

    /// Whether `offset` falls inside the span.
    pub fn contains(&self, offset: u32) -> bool {
        offset >= self.start && offset < self.end
    }

    /// Whether this span and `other` share at least one character.
    pub fn overlaps(&self, other: &Self) -> bool {
        self.start < other.end && other.start < self.end
    }

    /// Moves the span by `delta`.
    ///
    /// The length is preserved and only the position moves, and the span stops
    /// at zero rather than wrapping. Sliding a ten-character window 100
    /// characters backwards puts it at `0..10`, not at an offset near four
    /// billion.
    pub fn shifted(&self, delta: i64) -> Self {
        let start = (self.start as i64 + delta).max(0) as u32;
        let len = self.len() as i64;
        Self::new(start, (start as i64 + len) as u32)
    }
}

/// One speakable sentence, and where in the page it came from.
///
/// `text` is what gets *spoken*; `span` is where it *is*. They are allowed to
/// differ — collapsing whitespace is needed for speech, and the span has to stay
/// contiguous in the page for the highlight to be exact — so a struct that
/// conflated them would force one of the two to be wrong.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Utterance {
    /// Document this sentence belongs to.
    pub document_id: String,
    /// 1-based page number, matching every other page number in the app.
    pub page: i64,
    /// 0-based position within the page, in reading order.
    pub index: u32,
    /// Where in the page's text this sentence sits.
    pub span: CharSpan,
    /// The speakable form: whitespace collapsed, no leading or trailing space.
    pub text: String,
}

/// A word inside an utterance, and when it is spoken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WordTiming {
    /// Where the word sits inside the *utterance's spoken text*.
    pub span: CharSpan,
    /// Start of the word, in milliseconds from the start of the chunk.
    pub start_ms: u32,
    /// End of the word, exclusive, in milliseconds from the start of the chunk.
    pub end_ms: u32,
}

impl WordTiming {
    /// How long the word is held for.
    pub fn duration_ms(&self) -> u32 {
        self.end_ms.saturating_sub(self.start_ms)
    }
}

/// How trustworthy a word-level position is.
///
/// A discriminant on purpose. A caller that draws a word-level highlight has to
/// handle every arm, and the honest one says the position was apportioned rather
/// than measured. Kokoro 82M emits a waveform, not an alignment, so there is
/// nothing offline that measures where inside a sentence a word falls.
///
/// Sentence-level positions are always exact and are carried by
/// [`NarrationStatus::span`] regardless of what this says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeechPrecision {
    /// The utterance is a table, a formula, or otherwise has no speakable words,
    /// so there is no word to highlight.
    Unavailable,
    /// Positions are apportioned from each word's length, not measured.
    Proportional,
}

/// Whether the narration is doing anything.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NarrationState {
    /// Nothing is loaded, or the reader stopped it.
    Idle,
    /// Audio is coming out of the device.
    Playing,
    /// Loaded and positioned, but silent until resumed.
    Paused,
    /// The end of the supplied window was reached.
    Exhausted,
}

impl NarrationState {
    /// Whether transport controls should act rather than just report.
    pub fn is_active(self) -> bool {
        matches!(self, Self::Playing | Self::Paused)
    }

    /// Whether the reader is hearing something right now.
    pub fn is_sounding(self) -> bool {
        matches!(self, Self::Playing)
    }

    /// The wire form, for messages that need the string outside Rust.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Playing => "playing",
            Self::Paused => "paused",
            Self::Exhausted => "exhausted",
        }
    }
}

/// What the synthesis engine is, and whether it can run.
///
/// `reason` is the visible degradation. When the Kokoro weights or the text
/// frontend are missing, the dock says *why* rather than showing a play button
/// that produces no sound and no error.
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineInfo {
    /// Whether synthesis will produce audio at all.
    pub available: bool,
    /// Backend name, e.g. `kokoro-82m`.
    pub backend: String,
    /// Execution provider in use, e.g. `cpu`.
    pub provider: String,
    /// Sample rate of the audio this backend produces.
    pub sample_rate: u32,
    /// Voice pack in use.
    pub voice: String,
    /// Why read-aloud is unavailable, when it is.
    pub reason: Option<String>,
    /// Whether a local audio output device is known to be available.
    #[serde(default = "default_true", rename = "audioDeviceAvailable")]
    pub audio_device_available: bool,
}

impl EngineInfo {
    /// The state of a backend that cannot run, and why.
    pub fn unavailable(backend: &str, reason: &str) -> Self {
        Self {
            available: false,
            backend: backend.to_string(),
            provider: "cpu".into(),
            sample_rate: 24_000,
            voice: String::new(),
            reason: Some(reason.to_string()),
            audio_device_available: true,
        }
    }
}

/// One page of extracted text, on its way into the narration window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NarrationPage {
    /// 1-based page number.
    pub page: i64,
    /// The page's plain text, as PDF.js reconstructed it.
    pub text: String,
}

/// The whole of what the dock needs to render, in one read.
///
/// One command returning one object rather than six commands returning six
/// fragments: a dock that renders from five separate reads can show a play
/// button next to a stopped progress bar, and every one of those reads is a
/// race against the playhead.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NarrationStatus {
    /// The document being narrated, or empty when nothing is loaded.
    pub document_id: String,
    /// Whether anything is happening.
    pub state: NarrationState,
    /// Playback rate; 1.0 is the model's natural pace.
    pub speed: f64,
    /// Page of the utterance being spoken.
    pub page: i64,
    /// Ordinal of that utterance within its page.
    pub utterance_index: u32,
    /// The sentence being spoken, ready to display.
    pub text: String,
    /// Where that sentence sits on the page, in UTF-16 units.
    pub span: CharSpan,
    /// How far into the current sentence the playhead is.
    pub elapsed_ms: u64,
    /// How much synthesised audio is queued ahead of the playhead.
    pub buffered_ms: u64,
    /// How many chunks are resident.
    pub queued: usize,
    /// Pages whose text the backend currently holds.
    pub window_pages: Vec<i64>,
    /// Whether a word-level position can be given, and how far to trust it.
    pub word_precision: SpeechPrecision,
    /// The engine's state, so the dock can say why it is unavailable.
    pub engine: EngineInfo,
}

impl NarrationStatus {
    /// The status of nothing: what the dock shows before the reader presses play.
    pub fn empty(engine: EngineInfo) -> Self {
        Self {
            document_id: String::new(),
            state: NarrationState::Idle,
            speed: 1.0,
            page: 0,
            utterance_index: 0,
            text: String::new(),
            span: CharSpan::ZERO,
            elapsed_ms: 0,
            buffered_ms: 0,
            queued: 0,
            window_pages: Vec::new(),
            word_precision: SpeechPrecision::Unavailable,
            engine,
        }
    }

    /// Whether the transport has something to act on.
    pub fn is_active(&self) -> bool {
        self.state.is_active()
    }
}

/// On-disk cache accounting, for the dock (features 279, 280).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NarrationCacheStats {
    /// How many sentences are cached.
    pub chunks: u64,
    /// How much audio that is.
    pub bytes: u64,
    /// The ceiling the cache enforces.
    pub max_bytes: u64,
    /// When the least recently used entry was last needed.
    pub oldest_used_at: Option<String>,
}

impl NarrationCacheStats {
    /// Cache occupancy as a fraction, or 0 when there is no ceiling to be full of.
    pub fn fill_ratio(&self) -> f64 {
        if self.max_bytes == 0 {
            return 0.0;
        }
        (self.bytes as f64 / self.max_bytes as f64).clamp(0.0, 1.0)
    }
}

// ---------------------------------------------------------------------------
// Dictionary (features 361-382, 391-399)
// ---------------------------------------------------------------------------

/// One installed offline dictionary.
///
/// A pack is a whole source (WordNet, a Wiktionary extract, the reader's own
/// glossary). `kind` is what the lookup pipeline branches on when it decides
/// which parsers to run, so it is a closed set rather than free text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DictionaryPack {
    pub id: String,
    pub language: String,
    pub name: String,
    /// `wordnet`, `wiktionary`, `glossary` or `translation`.
    pub kind: String,
    pub version: String,
    pub entry_count: i64,
    pub installed_at: String,
}

/// A headword at one part of speech, carrying its pronunciation.
///
/// Senses are **not** here. A reader asks for "present" and gets two entries back
/// (the noun, the participle), each with its own numbered senses underneath.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DictionaryEntry {
    pub id: String,
    pub pack_id: String,
    /// As the pack spells it, which is what the reader clicked.
    pub headword: String,
    /// The normalised lookup key: lowercased and de-inflected.
    pub lemma: String,
    /// Empty when the pack merges every part of speech into one entry.
    pub pos: String,
    pub ipa: String,
    pub phonetic: String,
    /// Pack-relative pronunciation audio. Empty when the pack ships none, which
    /// is the signal that the Kokoro fallback has to speak the word instead.
    pub audio_key: String,
    pub syllables: i64,
    /// One-based index of the stressed syllable. 0 when unknown.
    pub stress_index: i64,
    /// Rank in a frequency list. 0 means the pack carries no frequency data,
    /// which is a different statement from "the word is rare".
    pub frequency_rank: i64,
    /// Separates two entries sharing a lemma *and* a part of speech.
    pub homograph: i64,
}

/// One numbered sense with its lexical relations.
///
/// The relation lists are newline-separated because they are read whole and
/// written whole. Nothing joins across them, so a join table would buy nothing
/// and cost a migration every time a pack grows a new relation kind.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DictionarySense {
    pub id: String,
    pub entry_id: String,
    pub sense_index: i64,
    pub pos: String,
    pub gloss: String,
    pub examples: String,
    pub synonyms: String,
    pub antonyms: String,
    pub hypernyms: String,
    pub hyponyms: String,
    /// Domain, register and regional flags, one per line.
    pub labels: String,
    pub etymology: String,
}

/// A definition, shaped for the popover.
///
/// This exists rather than shipping `(entry, senses)` because the card needs
/// exactly one part of speech in its heading and a fixed sense order, and
/// deciding that in TypeScript would mean the same grouping code twice.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Definition {
    pub entry: DictionaryEntry,
    pub senses: Vec<DictionarySense>,
}

/// What one lookup produced, including what it failed to find.
///
/// `suggestions` is populated rather than absent when nothing matched, because
/// "no definition for `seperate`" and nothing at all are different experiences.
/// An empty vector here means the lookup succeeded and the word genuinely has
/// no entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LookupResult {
    pub query: String,
    /// The lemma actually searched for, which differs from `query` after
    /// lemmatisation or a correction.
    pub lemma: String,
    pub definitions: Vec<Definition>,
    pub suggestions: Vec<String>,
    /// True when at least one definition came back.
    pub found: bool,
}

/// A word the reader kept, with where they met it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedWord {
    pub id: String,
    pub headword: String,
    pub lemma: String,
    pub language: String,
    pub context: String,
    /// Empty when the word was saved outside a document. Deliberately not a
    /// foreign key: losing a document should not silently delete vocabulary the
    /// learner spent effort collecting.
    pub document_id: String,
    pub page_number: i64,
    pub note: String,
    pub starred: bool,
    pub created_at: String,
    pub last_reviewed_at: Option<String>,
}

impl SavedWord {
    /// Whether the reader pinned this word to the top of the saved list.
    pub fn is_starred(&self) -> bool {
        self.starred
    }
}

/// Arguments for saving a word.
///
/// Object-shaped rather than positional: this crosses the IPC boundary, and a
/// five-argument call whose last two are both strings is one wrong argument away
/// from saving a word with the page in the note field.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SaveWordParams {
    pub headword: String,
    pub lemma: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub document_id: String,
    #[serde(default)]
    pub page_number: i64,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub starred: bool,
}

/// How a word is matched when the saved list is searched or filtered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SavedWordFilter {
    /// Every saved word.
    All,
    /// Pinned to the top.
    Starred,
    /// Met inside a particular document.
    Document,
    /// Never reviewed in a flashcard session.
    Unreviewed,
}

/// A row from the lookup history (feature 438).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DictionaryHistoryEntry {
    pub id: String,
    pub headword: String,
    pub found: bool,
    pub looked_up_at: String,
}

// ---------------------------------------------------------------------------
// Decks and spaced repetition (features 413-432, 761, 762)
// ---------------------------------------------------------------------------

/// A named pile of cards.
///
/// `source` records how the deck came to exist, which is what lets the UI offer
/// "rebuild from saved words" for a deck it generated rather than one the reader
/// wrote by hand. Deleting a generated deck never deletes the saved words.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Deck {
    pub id: String,
    pub name: String,
    /// `manual`, `saved_words` or `import`.
    pub source: String,
    pub created_at: String,
}

/// What a card asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardKind {
    /// Headword on the front, first gloss on the back.
    Basic,
    /// The prompt carries `{{c1::word}}` markers and the UI blanks them out.
    Cloze,
    /// The prompt is a region label over a stored image.
    ImageOcclusion,
}

/// A flashcard plus its live SM-2 state.
///
/// The scheduler state lives on the card row rather than in the review log
/// because every review has to read it to compute the next interval. A card
/// whose state required a join would be read on every keystroke of a session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Card {
    pub id: String,
    pub deck_id: String,
    pub saved_word_id: String,
    pub front: String,
    pub back: String,
    pub kind: CardKind,
    pub audio_key: String,
    pub image_ref: String,
    pub tags: String,
    /// SM-2 ease factor, floored at 1.3 by the scheduler.
    pub ease: f64,
    pub interval_days: f64,
    pub repetitions: i64,
    /// Times the reader forgot a card after having learned it.
    pub lapses: i64,
    /// An ISO-8601 instant, so the due list is one indexed range scan.
    pub due_at: String,
    pub last_reviewed_at: Option<String>,
    pub suspended: bool,
    pub created_at: String,
}

/// One grading event, kept so a learner can see a card's history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardReview {
    pub id: String,
    pub card_id: String,
    /// 0 (again) through 5 (easy), the SM-2 quality scale.
    pub grade: i64,
    pub reviewed_at: String,
    pub ease_after: f64,
    pub interval_after: f64,
}

/// A card plus its history, which is what the review screen renders.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CardWithHistory {
    pub card: Card,
    pub history: Vec<CardReview>,
}

/// Arguments for creating a card.
///
/// `kind` is serde-encoded, so an unrecognised variant fails at the IPC boundary
/// rather than reaching the scheduler as a number nothing matches.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreateCardParams {
    pub deck_id: String,
    pub front: String,
    #[serde(default)]
    pub back: String,
    #[serde(default = "default_card_kind")]
    pub kind: CardKind,
    #[serde(default)]
    pub saved_word_id: String,
    #[serde(default)]
    pub audio_key: String,
    #[serde(default)]
    pub image_ref: String,
    #[serde(default)]
    pub tags: String,
}

fn default_card_kind() -> CardKind {
    CardKind::Basic
}

/// Arguments for grading a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReviewCardParams {
    pub card_id: String,
    /// 0 through 5. Values outside the scale are rejected at the command
    /// boundary rather than clamped, because a silently clamped grade is a
    /// review the reader believes they gave and the scheduler did not receive.
    pub grade: i64,
}

/// Progress counts for the study dashboard (features 762, 809, 810).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeckStats {
    pub deck_id: String,
    pub total: i64,
    pub due_now: i64,
    pub new_cards: i64,
    pub learning: i64,
    pub mature: i64,
    pub suspended: i64,
    /// Cards the reader has seen at least once.
    pub seen: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_status_round_trips_through_text() {
        for status in [
            ReadStatus::Unread,
            ReadStatus::Reading,
            ReadStatus::Finished,
        ] {
            assert_eq!(ReadStatus::parse(status.as_str()), status);
        }
    }

    #[test]
    fn unknown_text_falls_back_to_unread() {
        assert_eq!(ReadStatus::parse("nonsense"), ReadStatus::Unread);
        assert_eq!(ReadStatus::parse(""), ReadStatus::Unread);
    }

    #[test]
    fn every_field_keyword_reads_back_as_its_own_field() {
        // The round trip is the invariant that stops the vocabulary from
        // splitting into two lists that disagree.
        for field in MetadataField::ALL {
            assert_eq!(
                MetadataField::from_keyword(field.keyword()),
                Some(field),
                "{field:?} does not read back from its keyword"
            );
        }
        assert_eq!(MetadataField::ALL.len(), 6, "ALL must list every variant");
    }

    #[test]
    fn field_keywords_are_read_case_insensitively() {
        assert_eq!(
            MetadataField::from_keyword("Author"),
            Some(MetadataField::Author)
        );
        assert_eq!(
            MetadataField::from_keyword("TITLE"),
            Some(MetadataField::Title)
        );
    }

    #[test]
    fn an_unknown_field_keyword_is_not_an_error() {
        // `see also: chapter 2` must not fail to parse just because the prefix
        // is not a field.
        assert_eq!(MetadataField::from_keyword("see"), None);
        assert_eq!(MetadataField::from_keyword("12"), None);
        assert_eq!(MetadataField::from_keyword(""), None);
    }

    #[test]
    fn tag_is_the_one_field_with_no_documents_column() {
        assert_eq!(MetadataField::Tag.column(), None);
        for field in MetadataField::ALL {
            if field == MetadataField::Tag {
                continue;
            }
            assert!(
                field.column().is_some(),
                "{field:?} reads a documents column"
            );
        }
    }

    #[test]
    fn a_title_match_outranks_a_creator_match() {
        assert!(MetadataField::Title.weight() > MetadataField::Creator.weight());
    }

    #[test]
    fn scope_round_trips_through_its_wire_form() {
        // The frontend switches scope as a discriminated union; if either
        // variant loses its payload on the way through JSON the switch silently
        // searches the whole library.
        for scope in [
            SearchScope::Library,
            SearchScope::Document {
                document_id: "d1".into(),
            },
            SearchScope::Page {
                document_id: "d2".into(),
                page_number: 12,
            },
            SearchScope::Collection {
                collection_id: "c1".into(),
            },
        ] {
            let json = serde_json::to_value(&scope).unwrap();
            assert_eq!(
                json["kind"].as_str().unwrap(),
                match scope {
                    SearchScope::Library => "library",
                    SearchScope::Document { .. } => "document",
                    SearchScope::Page { .. } => "page",
                    SearchScope::Collection { .. } => "collection",
                }
            );
            let back: SearchScope = serde_json::from_value(json).unwrap();
            assert_eq!(back, scope);
        }
    }

    #[test]
    fn the_library_is_the_default_scope_and_all_is_the_default_target() {
        let definition = SearchDefinition {
            query: "dune".into(),
            ..Default::default()
        };
        assert_eq!(definition.scope, SearchScope::Library);
        assert_eq!(definition.target, SearchTarget::All);
    }

    // ── Narration ────────────────────────────────────────────────────────

    #[test]
    fn an_inverted_span_collapses_instead_of_wrapping() {
        // `end < start` arrives from the IPC boundary. A wrapping subtraction
        // would report a four-billion-character span and, downstream, a
        // highlight wider than the page.
        let span = CharSpan::new(10, 3);
        assert!(span.is_empty());
        assert_eq!(span.len(), 0);
        assert_eq!(span, CharSpan::ZERO);
    }

    #[test]
    fn a_span_end_is_exclusive_and_abutting_is_not_overlapping() {
        let span = CharSpan::new(10, 20);
        assert_eq!(span.len(), 10);
        assert!(span.contains(10));
        assert!(span.contains(19));
        assert!(!span.contains(20), "the end is exclusive");
        assert!(span.overlaps(&CharSpan::new(19, 30)));
        assert!(!span.overlaps(&CharSpan::new(20, 30)));
    }

    #[test]
    fn shifting_a_span_keeps_its_length_and_stops_at_zero() {
        let span = CharSpan::new(10, 20);
        assert_eq!(span.shifted(5), CharSpan::new(15, 25));
        assert_eq!(span.shifted(-5), CharSpan::new(5, 15));
        assert_eq!(
            span.shifted(-100),
            CharSpan::new(0, 10),
            "a window slides to the start of the page, it does not wrap"
        );
    }

    #[test]
    fn a_span_survives_the_ipc_boundary() {
        // The frontend indexes UTF-16 and Rust must agree, so the wire form is
        // the unit count and nothing else.
        let span = CharSpan::new(6, 26);
        let json = serde_json::to_value(span).unwrap();
        assert_eq!(json, serde_json::json!({ "start": 6, "end": 26 }));
        let back: CharSpan = serde_json::from_value(json).unwrap();
        assert_eq!(back, span);
    }

    #[test]
    fn narration_state_separates_playing_from_paused() {
        // The dock's play and resume buttons are the same control, and it must
        // not have to guess which label to draw from "is it active".
        assert!(NarrationState::Playing.is_active());
        assert!(NarrationState::Paused.is_active());
        assert!(!NarrationState::Idle.is_active());
        assert!(NarrationState::Playing.is_sounding());
        assert!(!NarrationState::Paused.is_sounding());
    }

    #[test]
    fn every_narration_state_has_its_own_wire_form() {
        // Two states sharing a string would make the dock's button lie.
        let states = [
            NarrationState::Idle,
            NarrationState::Playing,
            NarrationState::Paused,
            NarrationState::Exhausted,
        ];
        let names: std::collections::BTreeSet<&str> = states.iter().map(|s| s.as_str()).collect();
        assert_eq!(names.len(), states.len());
        for state in states {
            let json = serde_json::to_value(state).unwrap();
            let back: NarrationState = serde_json::from_value(json).unwrap();
            assert_eq!(back, state);
        }
    }

    #[test]
    fn word_precision_never_claims_to_be_measured() {
        // There is no offline alignment to claim, so the enum must not grow a
        // "measured" arm by accident.
        for precision in [SpeechPrecision::Unavailable, SpeechPrecision::Proportional] {
            let json = serde_json::to_value(precision).unwrap();
            let back: SpeechPrecision = serde_json::from_value(json).unwrap();
            assert_eq!(back, precision);
        }
    }

    #[test]
    fn cache_fill_ratio_is_bounded_and_safe_at_zero() {
        let stats = NarrationCacheStats {
            chunks: 1,
            bytes: 256,
            max_bytes: 100,
            oldest_used_at: None,
        };
        assert_eq!(
            stats.fill_ratio(),
            1.0,
            "over-full clamps, it does not report 2.5"
        );

        let unbounded = NarrationCacheStats {
            chunks: 0,
            bytes: 0,
            max_bytes: 0,
            oldest_used_at: None,
        };
        assert_eq!(
            unbounded.fill_ratio(),
            0.0,
            "no ceiling is not an infinite fraction"
        );
    }

    #[test]
    fn an_unavailable_engine_always_carries_its_reason() {
        // The whole point of the field: a play button that produces nothing must
        // be able to say why.
        let info = EngineInfo::unavailable("kokoro-82m", "model not installed");
        assert!(!info.available);
        assert_eq!(info.reason.as_deref(), Some("model not installed"));
    }
}
