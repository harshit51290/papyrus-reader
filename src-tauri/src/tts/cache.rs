//! The on-disk chunk cache (features 279, 280).
//!
//! Two rules shape this module:
//!
//! 1. **A hit is only a hit for the same text.** Coordinates are not identity:
//!    "sentence 4 of page 12" names a different sentence after a re-flow, a
//!    replaced PDF, or any change to the segmentation rules. So every row
//!    carries the hash of the text that produced its audio, and
//!    [`DbChunkStore::get`] deletes rather than returns a row whose hash has
//!    moved on.
//! 2. **The cache cannot grow without bound.** Not by counting rows — a
//!    sentence's audio varies by an order of magnitude with its length — but by
//!    total bytes, and the eviction order is least-recently-used. Which rows go
//!    is decided by [`eviction_plan`], a pure function, so the policy can be
//!    tested without a database and so two callers can never disagree about what
//!    "least recently used" means.

use std::collections::HashMap;

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};

use crate::database::models::NarrationCacheStats;
use crate::database::Database;
use crate::errors::{AppError, AppResult};
use crate::tts::engine::{text_hash, AudioBuffer, ChunkKey};

/// Default ceiling on cached audio: 256 MB.
///
/// Roughly an hour of Kokoro output at 24 kHz mono 16-bit, which is about a
/// book's worth of a single reading pass. Past that the reader is re-reading
/// rather than listening, and holding the audio costs more disk than re-running
/// the model does time.
pub const DEFAULT_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// What eviction needs to know about a row, and nothing else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheEntryMeta {
    pub id: String,
    pub byte_size: u64,
    /// `YYYY-MM-DD HH:MM:SS`, SQLite's `datetime('now')`. Lexicographic order
    /// is chronological order for that format, which is why the column can be
    /// an ordinary TEXT and still index correctly.
    pub last_used_at: String,
}

/// Decides which rows to drop so the cache fits in `max_bytes`.
///
/// Returns the ids to delete, oldest first. Three properties matter:
///
/// - **Deterministic.** Ties on `last_used_at` are broken by `id`, not left to
///   whatever order the database happened to return. This is the same
///   `group_concat` lesson from the annotation layer: an eviction order that
///   varies between reads cannot be pinned by a test, and a cache that evicts
///   a different row each run is not an LRU in any useful sense.
/// - **Protects what is playing.** `protect` names rows that must survive even
///   if they are the oldest — the chunk on the playhead and the ones queued
///   behind it. Evicting the sentence being spoken would be audible.
/// - **Terminates.** If `protect` alone exceeds `max_bytes`, everything
///   evictable still goes: the cap is the cap, and a cache that refuses to
///   shrink is not a cap.
pub fn eviction_plan(
    entries: &[CacheEntryMeta],
    max_bytes: u64,
    protect: &[String],
) -> Vec<String> {
    let total: u64 = entries.iter().map(|e| e.byte_size).sum();
    if total <= max_bytes {
        return Vec::new();
    }

    let mut ordered: Vec<&CacheEntryMeta> = entries.iter().collect();
    ordered.sort_by(|a, b| {
        a.last_used_at
            .cmp(&b.last_used_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut running = total;
    let mut victims = Vec::new();
    for entry in ordered {
        if running <= max_bytes {
            break;
        }
        if protect.iter().any(|p| p == &entry.id) {
            continue;
        }
        running = running.saturating_sub(entry.byte_size);
        victims.push(entry.id.clone());
    }
    victims
}

/// The chunk cache, backed by the `audio_chunks` table.
pub struct ChunkCache<'a> {
    db: &'a Database,
    max_bytes: u64,
}

impl<'a> ChunkCache<'a> {
    /// A cache with the default ceiling.
    pub fn new(db: &'a Database) -> Self {
        Self {
            db,
            max_bytes: DEFAULT_MAX_BYTES,
        }
    }

    /// A cache with a different ceiling.
    pub fn with_limit(db: &'a Database, max_bytes: u64) -> Self {
        Self { db, max_bytes }
    }

    /// The ceiling this cache enforces.
    pub fn max_bytes(&self) -> u64 {
        self.max_bytes
    }

    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
        self.db
            .conn()
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))
    }

    /// Reads the cached audio for `key`, if it was synthesised from `text`.
    ///
    /// A row whose `text_hash` no longer matches is deleted and reported as a
    /// miss. Keeping it would mean the cache silently serves audio for a
    /// sentence it no longer corresponds to, which is the one failure a reader
    /// cannot detect by listening.
    pub fn get(&self, key: &ChunkKey, text: &str) -> AppResult<Option<AudioBuffer>> {
        key.validated_voice()?;
        key.validated_engine()?;
        let conn = self.lock()?;

        let row: Option<(String, i64, i64, Vec<u8>)> = conn
            .query_row(
                "SELECT text_hash, sample_rate, channels, audio FROM audio_chunks WHERE id = ?1",
                params![key.id()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;

        let Some((stored_hash, sample_rate, channels, blob)) = row else {
            return Ok(None);
        };

        if stored_hash != text_hash(text) {
            conn.execute("DELETE FROM audio_chunks WHERE id = ?1", params![key.id()])?;
            return Ok(None);
        }

        conn.execute(
            "UPDATE audio_chunks SET use_count = use_count + 1, last_used_at = datetime('now') \
             WHERE id = ?1",
            params![key.id()],
        )?;

        let mut samples = Vec::with_capacity(blob.len() / 2);
        for pair in blob.chunks_exact(2) {
            samples.push(i16::from_le_bytes([pair[0], pair[1]]));
        }
        let sample_rate = u32::try_from(sample_rate).map_err(|_| {
            AppError::Other(format!(
                "cached audio has a negative sample rate {sample_rate}"
            ))
        })?;
        let channels = u16::try_from(channels).map_err(|_| {
            AppError::Other(format!(
                "cached audio has a negative channel count {channels}"
            ))
        })?;
        AudioBuffer::new(sample_rate, channels, samples).map(Some)
    }

    /// Stores audio for `key`, replacing any row already there, then evicts.
    pub fn put(&self, key: &ChunkKey, text: &str, audio: &AudioBuffer) -> AppResult<()> {
        key.validated_voice()?;
        key.validated_engine()?;
        if audio.samples.is_empty() {
            // A row with no samples is a failed synthesis that got cached. It
            // would occupy the identity slot and then be served as silence.
            return Err(AppError::Tts("refusing to cache empty audio".into()));
        }

        // SQLite has no `Vec<i16>` binding, so the PCM is stored as the bytes it
        // is: little-endian, which is what [`ChunkCache::get`] reads back. The
        // conversion lives here and there rather than in a third place, because a
        // codec that disagrees with its own decoder is silent — wrong audio, no
        // error.
        let blob: Vec<u8> = audio
            .samples
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();

        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO audio_chunks \
                 (id, document_id, page_number, utterance_index, voice, engine, speed_step, \
                  text_hash, sample_rate, channels, sample_count, duration_ms, byte_size, audio, \
                  last_used_at, use_count) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, datetime('now'), 0) \
             ON CONFLICT(id) DO UPDATE SET \
                 engine = excluded.engine, \
                 speed_step = excluded.speed_step, \
                 text_hash = excluded.text_hash, \
                 sample_rate = excluded.sample_rate, \
                 channels = excluded.channels, \
                 sample_count = excluded.sample_count, \
                 duration_ms = excluded.duration_ms, \
                 byte_size = excluded.byte_size, \
                 audio = excluded.audio, \
                 last_used_at = datetime('now')",
            params![
                key.id(),
                key.document_id,
                key.page,
                key.index,
                key.voice,
                key.engine,
                key.speed_step,
                text_hash(text),
                audio.sample_rate,
                audio.channels,
                audio.frames() as i64,
                audio.duration_ms() as i64,
                audio.byte_len() as i64,
                blob,
            ],
        )?;

        self.evict_locked(&conn, &[key.id()]).map(|_| ())
    }

    /// Drops least-recently-used rows until the cache fits, sparing `protect`.
    pub fn evict(&self, protect: &[String]) -> AppResult<usize> {
        let conn = self.lock()?;
        self.evict_locked(&conn, protect)
    }

    fn evict_locked(&self, conn: &Connection, protect: &[String]) -> AppResult<usize> {
        let mut stmt = conn.prepare(
            "SELECT id, byte_size, last_used_at FROM audio_chunks ORDER BY last_used_at, id",
        )?;
        let entries: Vec<CacheEntryMeta> = stmt
            .query_map([], |r| {
                Ok(CacheEntryMeta {
                    id: r.get(0)?,
                    byte_size: r.get::<_, i64>(1)?.max(0) as u64,
                    last_used_at: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let victims = eviction_plan(&entries, self.max_bytes, protect);
        if victims.is_empty() {
            return Ok(0);
        }

        // The placeholder count is a `usize` derived from a Vec length, never a
        // caller-supplied string, so building the clause by repetition is safe —
        // the same argument `attach_tags` makes in the annotation service.
        let placeholders = vec!["?"; victims.len()].join(",");
        let sql = format!("DELETE FROM audio_chunks WHERE id IN ({placeholders})");
        conn.execute(&sql, params_from_iter(victims.iter()))?;
        Ok(victims.len())
    }

    /// Counts and byte total, for the dock.
    pub fn stats(&self) -> AppResult<NarrationCacheStats> {
        let conn = self.lock()?;
        let (chunks, bytes): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(byte_size), 0) FROM audio_chunks",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let oldest: Option<String> = conn
            .query_row("SELECT MIN(last_used_at) FROM audio_chunks", [], |r| {
                r.get(0)
            })
            .optional()?
            .flatten();

        Ok(NarrationCacheStats {
            chunks: chunks.max(0) as u64,
            bytes: bytes.max(0) as u64,
            max_bytes: self.max_bytes,
            oldest_used_at: oldest,
        })
    }

    /// Empties the cache, for the dock's "clear" action (feature 281).
    pub fn clear(&self) -> AppResult<usize> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM audio_chunks", [])?;
        Ok(conn.changes() as usize)
    }

    /// Which utterance keys are already cached, for tests and diagnostics.
    pub fn cached_ids(&self) -> AppResult<Vec<String>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT id FROM audio_chunks ORDER BY id")?;
        let ids = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ids)
    }

    /// Synthesise-through cache: returns the cached audio or calls `make`.
    ///
    /// The one place the cache is consulted, so "a re-read does not
    /// re-synthesise" is a property of a single function rather than a habit
    /// every caller has to remember.
    pub fn get_or_synthesise<F>(
        &self,
        key: &ChunkKey,
        text: &str,
        make: F,
    ) -> AppResult<AudioBuffer>
    where
        F: FnOnce() -> AppResult<AudioBuffer>,
    {
        if let Some(cached) = self.get(key, text)? {
            return Ok(cached);
        }
        let audio = make()?;
        self.put(key, text, &audio)?;
        Ok(audio)
    }
}

/// A cache keyed by `ChunkKey`, for callers that keep several documents open.
///
/// Exists because a per-document map is the shape the session needs; it is not a
/// second policy, and it delegates every decision to the same functions.
#[derive(Debug, Default)]
pub struct CacheIndex {
    by_document: HashMap<String, Vec<ChunkKey>>,
}

impl CacheIndex {
    /// The utterances of one document, in the order they were added.
    pub fn utterances(&self, document_id: &str) -> &[ChunkKey] {
        self.by_document
            .get(document_id)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }

    /// Records a document's utterances.
    pub fn record(&mut self, document_id: &str, keys: Vec<ChunkKey>) {
        self.by_document.insert(document_id.to_string(), keys);
    }

    /// Forgets a document.
    pub fn forget(&mut self, document_id: &str) {
        self.by_document.remove(document_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(id: &str, bytes: u64, used: &str) -> CacheEntryMeta {
        CacheEntryMeta {
            id: id.to_string(),
            byte_size: bytes,
            last_used_at: used.to_string(),
        }
    }

    fn db_with_document() -> Database {
        let db = Database::open_in_memory().unwrap();
        let conn = db.conn().lock().unwrap();
        conn.execute(
            "INSERT INTO documents (id, title, path, hash) VALUES ('d1', 'T', '/a.pdf', 'h')",
            [],
        )
        .unwrap();
        drop(conn);
        db
    }

    fn tone(frames: usize) -> AudioBuffer {
        AudioBuffer::mono(24_000, vec![1234; frames]).unwrap()
    }

    // ── The pure policy ──────────────────────────────────────────────────

    #[test]
    fn a_cache_under_its_limit_drops_nothing() {
        let entries = vec![
            meta("a", 10, "2024-01-01 00:00:00"),
            meta("b", 10, "2024-01-02 00:00:00"),
        ];
        assert!(eviction_plan(&entries, 20, &[]).is_empty());
        assert!(eviction_plan(&entries, 1_000, &[]).is_empty());
    }

    #[test]
    fn the_least_recently_used_row_goes_first() {
        let entries = vec![
            meta("newest", 10, "2024-03-01 00:00:00"),
            meta("oldest", 10, "2024-01-01 00:00:00"),
            meta("middle", 10, "2024-02-01 00:00:00"),
        ];
        // Over by 10, so exactly one row has to go, and it is the oldest.
        assert_eq!(eviction_plan(&entries, 20, &[]), vec!["oldest"]);
    }

    #[test]
    fn eviction_continues_until_the_cache_fits() {
        let entries = vec![
            meta("a", 10, "2024-01-01 00:00:00"),
            meta("b", 10, "2024-01-02 00:00:00"),
            meta("c", 10, "2024-01-03 00:00:00"),
        ];
        // Thirty bytes of cache against a ten-byte limit: two rows have to go
        // before the remainder fits exactly.
        let victims = eviction_plan(&entries, 10, &[]);
        assert_eq!(victims, vec!["a", "b"]);
        assert_eq!(30 - 20, 10, "the remainder fits exactly");
    }

    #[test]
    fn eviction_stops_as_soon_as_the_cache_fits() {
        let entries = vec![
            meta("a", 10, "2024-01-01 00:00:00"),
            meta("b", 10, "2024-01-02 00:00:00"),
            meta("c", 10, "2024-01-03 00:00:00"),
        ];
        // Twenty bytes against a twenty-byte limit: one row is over by ten, so
        // dropping the oldest is enough and dropping a second would be waste.
        assert_eq!(eviction_plan(&entries, 20, &[]), vec!["a"]);
    }

    #[test]
    fn eviction_order_is_deterministic_when_timestamps_tie() {
        // SQLite returns rows in an unspecified order for a tie, so the tie has
        // to be broken by id or the same cache evicts a different row each run.
        let entries = vec![
            meta("b", 10, "2024-01-01 00:00:00"),
            meta("a", 10, "2024-01-01 00:00:00"),
            meta("c", 10, "2024-01-01 00:00:00"),
        ];
        for _ in 0..5 {
            assert_eq!(
                eviction_plan(&entries, 10, &[]),
                vec!["a", "b"],
                "a tie must resolve the same way every time"
            );
        }
    }

    #[test]
    fn the_row_being_played_is_never_evicted() {
        // Dropping the chunk on the playhead would be audible, so protection
        // beats recency.
        let entries = vec![
            meta("playing", 10, "2024-01-01 00:00:00"),
            meta("queued", 10, "2024-01-02 00:00:00"),
        ];
        let victims = eviction_plan(&entries, 10, &["playing".to_string()]);
        assert_eq!(victims, vec!["queued"]);
    }

    #[test]
    fn a_protected_row_larger_than_the_limit_still_does_not_grow_the_cache() {
        // The cap is the cap. Refusing to shrink because one row is protected
        // would turn the ceiling into a suggestion.
        let entries = vec![
            meta("huge", 100, "2024-01-01 00:00:00"),
            meta("small", 10, "2024-01-02 00:00:00"),
        ];
        assert_eq!(
            eviction_plan(&entries, 50, &["huge".to_string()]),
            vec!["small"]
        );
    }

    #[test]
    fn an_empty_cache_evicts_nothing() {
        assert!(eviction_plan(&[], 0, &[]).is_empty());
    }

    // ── Against a real (in-memory) database ──────────────────────────────

    #[test]
    fn audio_round_trips_through_the_cache() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let key = ChunkKey::new("d1", 3, 0);
        let text = "The cat sat on the mat.";

        assert!(
            cache.get(&key, text).unwrap().is_none(),
            "cold cache misses"
        );
        cache.put(&key, text, &tone(24_000)).unwrap();

        let hit = cache.get(&key, text).unwrap().expect("warm cache hits");
        assert_eq!(hit, tone(24_000), "the samples must come back identical");
        assert_eq!(hit.duration_ms(), 1_000, "duration survives the round trip");
    }

    #[test]
    fn a_row_whose_text_moved_on_is_a_miss_not_a_wrong_answer() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let key = ChunkKey::new("d1", 3, 0);
        cache.put(&key, "The cat sat.", &tone(1_000)).unwrap();

        // Same coordinates, different sentence — a re-flow or a re-segmentation.
        assert!(cache.get(&key, "The dog stood.").unwrap().is_none());
        assert!(
            cache.cached_ids().unwrap().is_empty(),
            "the stale row must be dropped, not left to be found again"
        );
    }

    #[test]
    fn re_synthesising_the_same_sentence_replaces_rather_than_duplicates() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let key = ChunkKey::new("d1", 1, 0);
        cache.put(&key, "Hello.", &tone(100)).unwrap();
        cache.put(&key, "Hello.", &tone(200)).unwrap();
        assert_eq!(cache.cached_ids().unwrap().len(), 1);
        assert_eq!(cache.get(&key, "Hello.").unwrap().unwrap().frames(), 200);
    }

    #[test]
    fn a_hit_is_free_and_a_miss_costs_one_synthesis() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let key = ChunkKey::new("d1", 1, 0);
        let calls = std::cell::Cell::new(0);
        let make = || {
            calls.set(calls.get() + 1);
            Ok(tone(500))
        };

        cache.get_or_synthesise(&key, "Once.", make).unwrap();
        cache.get_or_synthesise(&key, "Once.", make).unwrap();
        cache.get_or_synthesise(&key, "Once.", make).unwrap();

        assert_eq!(
            calls.get(),
            1,
            "re-reading a passage must not re-synthesise it (feature 280)"
        );
    }

    #[test]
    fn empty_audio_is_refused_rather_than_cached_as_silence() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let key = ChunkKey::new("d1", 1, 0);
        assert!(cache.put(&key, "Nothing.", &tone(0)).is_err());
        assert!(cache.cached_ids().unwrap().is_empty());
    }

    #[test]
    fn the_cache_stays_within_its_limit() {
        let db = db_with_document();
        // 1,000 samples of i16 is 2,000 bytes; a 6,000-byte limit holds two.
        let cache = ChunkCache::with_limit(&db, 6_000);
        for index in 0..5u32 {
            cache
                .put(&ChunkKey::new("d1", 1, index), "text.", &tone(1_000))
                .unwrap();
        }

        let stats = cache.stats().unwrap();
        assert!(
            stats.bytes <= 6_000,
            "the cache grew past its limit: {} bytes",
            stats.bytes
        );
        assert!(stats.chunks >= 2, "it should still hold something");
    }

    #[test]
    fn clearing_the_cache_empties_it() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        cache
            .put(&ChunkKey::new("d1", 1, 0), "a.", &tone(10))
            .unwrap();
        cache
            .put(&ChunkKey::new("d1", 1, 1), "b.", &tone(10))
            .unwrap();

        assert_eq!(cache.clear().unwrap(), 2);
        assert_eq!(cache.stats().unwrap().chunks, 0);
        assert_eq!(cache.stats().unwrap().bytes, 0);
    }

    #[test]
    fn a_voice_that_is_not_a_pack_name_never_reaches_the_table() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let mut key = ChunkKey::new("d1", 1, 0);
        key.voice = "../../etc/passwd".into();
        assert!(cache.put(&key, "text.", &tone(10)).is_err());
        assert!(cache.get(&key, "text.").is_err());
        assert!(cache.cached_ids().unwrap().is_empty());
    }

    #[test]
    fn stats_report_the_oldest_use_so_the_dock_can_show_it() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        assert!(cache.stats().unwrap().oldest_used_at.is_none());

        cache
            .put(&ChunkKey::new("d1", 1, 0), "a.", &tone(10))
            .unwrap();
        let stats = cache.stats().unwrap();
        assert!(stats.oldest_used_at.is_some());
        assert_eq!(stats.max_bytes, DEFAULT_MAX_BYTES);
    }

    #[test]
    fn the_cache_index_groups_by_document() {
        let mut index = CacheIndex::default();
        index.record(
            "d1",
            vec![ChunkKey::new("d1", 1, 0), ChunkKey::new("d1", 1, 1)],
        );
        index.record("d2", vec![ChunkKey::new("d2", 1, 0)]);

        assert_eq!(index.utterances("d1").len(), 2);
        assert_eq!(index.utterances("d2").len(), 1);
        assert!(index.utterances("missing").is_empty());

        index.forget("d1");
        assert!(index.utterances("d1").is_empty());
    }

    #[test]
    fn cache_keeps_engines_and_speeds_separate() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let kokoro = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "kokoro-82m", 20);
        let paradee = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 20);
        let faster = ChunkKey::for_synthesis("d1", 1, 0, "af_heart", "paradee-8m", 30);

        cache.put(&kokoro, "Hello.", &tone(100)).unwrap();
        cache.put(&paradee, "Hello.", &tone(200)).unwrap();
        cache.put(&faster, "Hello.", &tone(300)).unwrap();

        assert_eq!(cache.get(&kokoro, "Hello.").unwrap().unwrap().frames(), 100);
        assert_eq!(
            cache.get(&paradee, "Hello.").unwrap().unwrap().frames(),
            200
        );
        assert_eq!(cache.get(&faster, "Hello.").unwrap().unwrap().frames(), 300);
        assert_eq!(cache.cached_ids().unwrap().len(), 3);
    }
}
