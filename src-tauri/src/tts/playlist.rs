//! The playlist: what gets read, in what order, and how the documents meet
//! (features 340, 341, 342, 343, 344).
//!
//! # The order is written, not sorted
//!
//! [`PlaylistEntry`] carries an explicit `position`. A playlist is therefore a
//! *list the reader has arranged*, not a set that happens to come out in some
//! order. Reordering writes the new positions; it does not sort and hope the
//! sort was stable, because a stable sort of two equal positions is stable in
//! a way the reader did not choose.
//!
//! # A crossfade is a ramp, not a switch
//!
//! [`crossfade_gain`] is a pure function of the position within the fade, and
//! it is the testable part of the whole feature: one at the start, exactly
//! half at the middle, zero at the end. Linear rather than equal-power,
//! because equal-power puts the midpoint at 0.71 — a pair of documents
//! fading into each other would dip audibly in the middle.
//!
//! # The padding is silence, and silence is measured
//!
//! A book that starts the instant the last one stops sounds like a
//! mistake. [`padding_samples`] turns the reader's seconds into the number of
//! samples of silence that is, at the sample rate the audio actually has.

use serde::{Deserialize, Serialize};

use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::services::settings;

/// One document in the playlist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaylistEntry {
    /// The document.
    pub document_id: String,
    /// Where it sits, counting from zero.
    pub position: i64,
}

impl PlaylistEntry {
    /// An entry at a position.
    pub fn new(document_id: impl Into<String>, position: i64) -> Self {
        Self {
            document_id: document_id.into(),
            position,
        }
    }
}

/// The playlist: an ordered list of documents, and how they meet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Playlist {
    /// The playlist's own name. There is one, and it is called `default`.
    pub id: String,
    /// The documents, in the order they are read.
    pub entries: Vec<PlaylistEntry>,
    /// How long two documents overlap, in seconds.
    pub crossfade_seconds: f64,
    /// How much silence comes before the first document, in seconds.
    pub intro_padding_seconds: f64,
    /// How much silence comes after the last one, in seconds.
    pub outro_padding_seconds: f64,
}

/// The playlist's id.
pub const DEFAULT_PLAYLIST_ID: &str = "default";

/// Where the playlist is written.
const PLAYLIST_KEY: &str = "narration.playlist";

impl Playlist {
    /// An empty playlist with the default timings.
    pub fn empty() -> Self {
        Self {
            id: DEFAULT_PLAYLIST_ID.to_string(),
            entries: Vec::new(),
            crossfade_seconds: 2.0,
            intro_padding_seconds: 0.5,
            outro_padding_seconds: 0.5,
        }
    }

    /// The documents, in order.
    pub fn document_ids(&self) -> Vec<String> {
        self.entries
            .iter()
            .map(|entry| entry.document_id.clone())
            .collect()
    }

    /// The document at `position`, if there is one.
    pub fn at(&self, position: i64) -> Option<&PlaylistEntry> {
        self.entries.iter().find(|entry| entry.position == position)
    }
}

// ── The crossfade ───────────────────────────────────────────────────────

/// The gain of the outgoing document at `at` seconds into a fade of
/// `fade_seconds`.
///
/// One at the start of the fade, zero at the end, and exactly half in the
/// middle. Linear, so the two halves of the overlap sum to one and the
/// loudness of the pair does not dip in the middle of the transition.
///
/// A fade of no length is a fade that has already finished, so the gain is
/// zero rather than one.
pub fn crossfade_gain(at: f64, fade_seconds: f64) -> f64 {
    if fade_seconds <= 0.0 {
        return 0.0;
    }
    if at <= 0.0 {
        return 1.0;
    }
    if at >= fade_seconds {
        return 0.0;
    }
    1.0 - (at / fade_seconds)
}

/// The number of samples of silence `seconds` long, at `sample_rate`.
///
/// Zero for a negative or zero length: the reader asked for no padding, and
/// a negative padding is not a thing.
pub fn padding_samples(seconds: f64, sample_rate: u32) -> usize {
    if seconds <= 0.0 || sample_rate == 0 {
        return 0;
    }
    (seconds * f64::from(sample_rate)).round().max(0.0) as usize
}

// ── The order ───────────────────────────────────────────────────────────

/// The playlist in a new order.
///
/// `ids` must be a **permutation** of the playlist's documents: the same
/// documents, in a new order. Anything else is refused rather than guessed
/// at, because a reorder that quietly drops a book is worse than a reorder
/// that says "that is not one of yours".
///
/// The positions are rewritten from zero, so the list the reader sees and the
/// list the app reads cannot disagree about what "third" means.
pub fn reorder(entries: &[PlaylistEntry], ids: &[String]) -> AppResult<Vec<PlaylistEntry>> {
    if ids.len() != entries.len() {
        return Err(AppError::InvalidArgument(format!(
            "the new order names {} documents and the playlist holds {}",
            ids.len(),
            entries.len()
        )));
    }

    for id in ids {
        if !entries.iter().any(|entry| &entry.document_id == id) {
            return Err(AppError::InvalidArgument(format!(
                "{id} is not in the playlist"
            )));
        }
    }

    let mut seen: Vec<&String> = Vec::new();
    for id in ids {
        if seen.contains(&id) {
            return Err(AppError::InvalidArgument(format!(
                "{id} is named twice in the new order"
            )));
        }
        seen.push(id);
    }

    Ok(ids
        .iter()
        .enumerate()
        .map(|(position, id)| PlaylistEntry::new(id.clone(), position as i64))
        .collect())
}

/// Moves an entry to a new position, and renumbers the rest.
///
/// The move the reader's drag produces: one document changes place and every
/// other document keeps its relative order.
pub fn move_to(
    entries: &[PlaylistEntry],
    document_id: &str,
    position: i64,
) -> AppResult<Vec<PlaylistEntry>> {
    let mut ids: Vec<String> = entries
        .iter()
        .map(|entry| entry.document_id.clone())
        .collect();
    let Some(from) = ids.iter().position(|id| id == document_id) else {
        return Err(AppError::InvalidArgument(format!(
            "{document_id} is not in the playlist"
        )));
    };
    if position < 0 || position as usize >= ids.len() {
        return Err(AppError::InvalidArgument(format!(
            "there is no position {position} in a playlist of {}",
            ids.len()
        )));
    }
    let moved = ids.remove(from);
    ids.insert(position as usize, moved);
    reorder(entries, &ids)
}

// ── Storage ─────────────────────────────────────────────────────────────

/// The playlist the reader has arranged.
pub fn playlist(db: &Database) -> AppResult<Playlist> {
    let stored: Option<Playlist> = settings::get_json(db, PLAYLIST_KEY)?;
    Ok(stored.unwrap_or_else(Playlist::empty))
}

/// Writes the playlist.
pub fn set_playlist(db: &Database, playlist: &Playlist) -> AppResult<()> {
    settings::set_json(db, PLAYLIST_KEY, playlist)
}

/// Writes a new order for the playlist.
pub fn reorder_playlist(db: &Database, ids: &[String]) -> AppResult<Playlist> {
    let mut current = playlist(db)?;
    current.entries = reorder(&current.entries, ids)?;
    set_playlist(db, &current)?;
    Ok(current)
}

/// Adds a document to the end of the playlist, or moves it there.
///
/// Idempotent: a document that is already in the playlist is not added twice,
/// and the operation converges on the same list however many times it runs.
pub fn add_document(db: &Database, document_id: &str) -> AppResult<Playlist> {
    let mut current = playlist(db)?;
    if !current
        .entries
        .iter()
        .any(|entry| entry.document_id == document_id)
    {
        current.entries.push(PlaylistEntry::new(
            document_id,
            current.entries.len() as i64,
        ));
        set_playlist(db, &current)?;
    }
    Ok(current)
}

/// Removes a document from the playlist.
pub fn remove_document(db: &Database, document_id: &str) -> AppResult<Playlist> {
    let mut current = playlist(db)?;
    let before = current.entries.len();
    current
        .entries
        .retain(|entry| entry.document_id != document_id);
    if current.entries.len() != before {
        for (position, entry) in current.entries.iter_mut().enumerate() {
            entry.position = position as i64;
        }
        set_playlist(db, &current)?;
    }
    Ok(current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crossfade_is_one_at_the_start_and_zero_at_the_end() {
        assert_eq!(crossfade_gain(0.0, 4.0), 1.0);
        assert_eq!(crossfade_gain(4.0, 4.0), 0.0);
        assert_eq!(crossfade_gain(10.0, 4.0), 0.0, "and stays there");
    }

    #[test]
    fn a_crossfade_is_exactly_half_at_its_midpoint() {
        // Not "about half": exactly half, because a crossfade whose two
        // halves do not sum to one dips in the middle.
        assert_eq!(crossfade_gain(2.0, 4.0), 0.5);
        assert_eq!(crossfade_gain(1.0, 2.0), 0.5);
        assert_eq!(crossfade_gain(0.5, 1.0), 0.5);
    }

    #[test]
    fn a_crossfade_of_no_length_has_already_finished() {
        assert_eq!(crossfade_gain(0.0, 0.0), 0.0);
        assert_eq!(crossfade_gain(0.0, -1.0), 0.0);
    }

    #[test]
    fn a_crossfade_before_its_start_is_still_full() {
        assert_eq!(crossfade_gain(-1.0, 4.0), 1.0);
    }

    #[test]
    fn the_two_halves_of_a_crossfade_sum_to_one() {
        for step in 0..=10 {
            let at = f64::from(step) * 0.4;
            let outgoing = crossfade_gain(at, 4.0);
            // The incoming document is (fade - at) seconds from the end of
            // its own fade.
            let incoming = crossfade_gain(4.0 - at, 4.0);
            assert!(
                (outgoing + incoming - 1.0).abs() < 1e-12,
                "at {at}: {outgoing} + {incoming}"
            );
        }
    }

    #[test]
    fn padding_is_measured_in_samples() {
        assert_eq!(padding_samples(1.0, 24_000), 24_000);
        assert_eq!(padding_samples(0.5, 24_000), 12_000);
        assert_eq!(padding_samples(0.0, 24_000), 0);
        assert_eq!(
            padding_samples(-1.0, 24_000),
            0,
            "a negative padding is not a thing"
        );
        assert_eq!(padding_samples(1.0, 0), 0);
    }

    #[test]
    fn a_reorder_writes_the_new_positions() {
        let entries = vec![
            PlaylistEntry::new("a", 0),
            PlaylistEntry::new("b", 1),
            PlaylistEntry::new("c", 2),
        ];

        let reordered = reorder(&entries, &["c".into(), "a".into(), "b".into()]).unwrap();

        assert_eq!(reordered[0].document_id, "c");
        assert_eq!(reordered[0].position, 0);
        assert_eq!(reordered[1].document_id, "a");
        assert_eq!(reordered[1].position, 1);
        assert_eq!(reordered[2].position, 2);
    }

    #[test]
    fn a_reorder_that_drops_a_document_is_refused() {
        let entries = vec![PlaylistEntry::new("a", 0), PlaylistEntry::new("b", 1)];
        let err = reorder(&entries, &["a".into()]).unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_reorder_that_names_a_document_the_playlist_does_not_hold_is_refused() {
        let entries = vec![PlaylistEntry::new("a", 0), PlaylistEntry::new("b", 1)];
        let err = reorder(&entries, &["a".into(), "z".into()]).unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_reorder_that_names_a_document_twice_is_refused() {
        let entries = vec![PlaylistEntry::new("a", 0), PlaylistEntry::new("b", 1)];
        let err = reorder(&entries, &["a".into(), "a".into()]).unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_move_keeps_the_other_documents_in_their_order() {
        let entries = vec![
            PlaylistEntry::new("a", 0),
            PlaylistEntry::new("b", 1),
            PlaylistEntry::new("c", 2),
        ];

        let moved = move_to(&entries, "c", 0).unwrap();

        assert_eq!(moved[0].document_id, "c");
        assert_eq!(moved[1].document_id, "a");
        assert_eq!(moved[2].document_id, "b");
        assert_eq!(moved[2].position, 2);
    }

    #[test]
    fn a_move_to_a_place_that_does_not_exist_is_refused() {
        let entries = vec![PlaylistEntry::new("a", 0)];
        assert!(move_to(&entries, "a", 5).is_err());
        assert!(move_to(&entries, "z", 0).is_err());
    }

    #[test]
    fn the_playlist_survives_the_session_that_wrote_it() {
        let db = Database::open_in_memory().unwrap();
        let mut list = Playlist::empty();
        list.entries.push(PlaylistEntry::new("d1", 0));
        set_playlist(&db, &list).unwrap();

        let read = playlist(&db).unwrap();
        assert_eq!(read.entries.len(), 1);
        assert_eq!(read.entries[0].document_id, "d1");
    }

    #[test]
    fn adding_the_same_document_twice_leaves_one_entry() {
        let db = Database::open_in_memory().unwrap();
        add_document(&db, "d1").unwrap();
        add_document(&db, "d1").unwrap();

        let list = playlist(&db).unwrap();
        assert_eq!(list.entries.len(), 1);
    }

    #[test]
    fn removing_a_document_renumbers_the_rest() {
        let db = Database::open_in_memory().unwrap();
        add_document(&db, "d1").unwrap();
        add_document(&db, "d2").unwrap();
        add_document(&db, "d3").unwrap();

        remove_document(&db, "d2").unwrap();

        let list = playlist(&db).unwrap();
        assert_eq!(list.entries.len(), 2);
        assert_eq!(list.entries[0].position, 0);
        assert_eq!(list.entries[1].position, 1);
    }
}
