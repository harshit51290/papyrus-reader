//! The narration session: what is loaded, what is playing, and what to do next.
//!
//! This is the piece with no audio device in it, and that is deliberate. The
//! session owns the document window, the ring buffer, the cursor, the transport
//! state and the speed; the [`crate::tts::playback::Player`] owns the speaker.
//! Keeping them apart means every decision about *what should be heard next* can
//! be tested against an in-memory database and a deterministic fake synthesiser,
//! and only the last few milliseconds — handing a buffer to a sound card — are
//! left unexercised.
//!
//! # The cursor is the source of truth, not the queue
//!
//! [`NarrationSession::cursor`] names the utterance being spoken. The ring is a
//! consequence of it: [`fill`](NarrationSession::fill) reads the cursor, asks
//! [`plan_fill`](crate::tts::queue::plan_fill) what that implies, and pushes. So
//! a reader who skips thirty sentences moves one value and the queue catches up
//! on the next fill, and the "which sentence am I on" question never depends on
//! audio that has not been synthesised yet.

use std::collections::VecDeque;

use crate::database::models::{
    CharSpan, EngineInfo, NarrationState, NarrationStatus, SpeechPrecision, Utterance,
};
use crate::errors::AppResult;
use crate::tts::cache::ChunkCache;
use crate::tts::engine::{ChunkKey, SynthesisBackend, SynthesisRequest};
use crate::tts::playback::{DEFAULT_STEP, MAX_STEP, MIN_STEP};
use crate::tts::pronunciation::{self, PronunciationRule};
use crate::tts::queue::{
    plan_fill, Cursor, RingBuffer, SynthesizedChunk, UtteranceStream, NOMINAL_CHUNK_MS,
};

/// One planned utterance ready to be fetched from cache or synthesised without
/// holding the session mutex.
#[derive(Debug, Clone)]
pub struct PlannedChunk {
    pub key: ChunkKey,
    pub utterance: Utterance,
    pub spoken: String,
    pub voice: String,
}

/// One document's narration, loaded and positioned.
#[derive(Debug)]
pub struct NarrationSession {
    document_id: String,
    engine: EngineInfo,
    stream: UtteranceStream,
    ring: RingBuffer,
    cursor: Cursor,
    state: NarrationState,
    speed_step: i32,
    elapsed_ms: u64,
    voice: String,
    pronunciation_rules: Vec<PronunciationRule>,
    /// Incremented whenever queued chunks are invalidated (seek/skip/stop/voice).
    generation: u64,
    /// The last page a range read may step onto (features 273–276).
    end_page: Option<i64>,
    /// The chunks that have finished sounding, oldest first (feature 255).
    history: VecDeque<RetiredChunk>,
}

/// One chunk that has finished sounding, remembered for rewinding (feature 255).
///
/// A second-based skip can only land on a sentence boundary, and the boundaries
/// it could revisit are the ones already heard. Durations come from the
/// synthesised audio, so the backtrack arithmetic is exactly as long as the
/// voice was.
#[derive(Debug, Clone, Copy)]
struct RetiredChunk {
    cursor: Cursor,
    duration_ms: u64,
}

/// How many finished chunks a rewind may walk back through (feature 255).
///
/// Sixteen ordinary sentences is around a minute of speech, which is more than
/// a reader rewinding to dodge a paragraph needs, and keeping the count const
/// is what keeps the memory of the rewind bounded.
const REWIND_HISTORY_LIMIT: usize = 16;

/// Why a seek did or did not move the reader (features 273–276).
///
/// Three answers, not one: a sentence the window never held, and a sentence a
/// range read refuses to step onto, are different refusals a reader — or the
/// dock — must be able to tell apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeekOutcome {
    /// The reader is on `cursor`.
    Moved,
    /// The sentence has never been supplied.
    NotSupplied,
    /// The sentence exists but lies beyond the range bound.
    OutsideRange,
}

impl NarrationSession {
    /// A fresh, idle session for `document_id`.
    pub fn new(document_id: &str, engine: EngineInfo) -> Self {
        let voice = if engine.voice.is_empty() {
            ChunkKey::DEFAULT_VOICE.to_string()
        } else {
            engine.voice.clone()
        };
        Self {
            document_id: document_id.to_string(),
            engine,
            stream: UtteranceStream::new(document_id, UtteranceStream::WINDOW_PAGES),
            ring: RingBuffer::new(),
            cursor: (0, 0),
            state: NarrationState::Idle,
            speed_step: DEFAULT_STEP,
            elapsed_ms: 0,
            voice,
            pronunciation_rules: Vec::new(),
            generation: 0,
            end_page: None,
            history: VecDeque::new(),
        }
    }

    /// Monotonic counter incremented whenever the queue is cleared.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// Updates the engine metadata shown in status snapshots.
    pub fn set_engine(&mut self, engine: EngineInfo) {
        self.engine = engine;
    }

    /// The selected voice id.
    pub fn voice(&self) -> &str {
        &self.voice
    }

    /// Selects a voice for subsequent synthesis, flushing any queued chunks when
    /// the voice changes.
    pub fn set_voice(&mut self, voice: impl Into<String>) {
        let next = voice.into();
        if self.voice != next {
            self.voice = next.clone();
            self.engine.voice = next;
            self.ring.clear();
            self.elapsed_ms = 0;
            self.generation = self.generation.wrapping_add(1);
        }
    }

    /// Sets the pronunciation rules applied before cache lookup and synthesis.
    pub fn set_pronunciation_rules(&mut self, rules: Vec<PronunciationRule>) {
        self.pronunciation_rules = rules;
    }

    /// The document being narrated.
    pub fn document_id(&self) -> &str {
        &self.document_id
    }

    /// The engine this session reports on.
    pub fn engine(&self) -> &EngineInfo {
        &self.engine
    }

    /// Where the reader is.
    pub fn cursor(&self) -> Cursor {
        self.cursor
    }

    /// The transport state.
    pub fn state(&self) -> NarrationState {
        self.state
    }

    /// The selected speed step.
    pub fn speed_step(&self) -> i32 {
        self.speed_step
    }

    /// Milliseconds into the current chunk.
    pub fn elapsed_ms(&self) -> u64 {
        self.elapsed_ms
    }

    /// Records how far into the current chunk the playhead is.
    pub fn set_elapsed_ms(&mut self, elapsed_ms: u64) {
        self.elapsed_ms = elapsed_ms;
    }

    /// The last page this narration may step onto, when a range read set one
    /// (features 273–276).
    pub fn end_page(&self) -> Option<i64> {
        self.end_page
    }

    /// Sets the last page the narration may step onto (features 273–276).
    ///
    /// Stepping past that page exhausts the session, and nothing is queued
    /// beyond it: the reader chose to hear a range of pages, not the document.
    pub fn set_end_page(&mut self, page: i64) {
        self.end_page = Some(page);
    }

    /// Whether `cursor` lies on a page beyond the range bound.
    fn beyond_end(&self, cursor: Cursor) -> bool {
        self.end_page.is_some() && cursor.0 > self.end_page.unwrap()
    }

    /// Adds a page of text to the window and returns how many utterances it held.
    ///
    /// The cursor follows: the first time text arrives, the session moves to the
    /// first sentence of the first page. Without that, `cursor` would sit at its
    /// initial "nowhere yet" value while real utterances existed, and a refused
    /// skip would look like it had moved the reader.
    pub fn supply(&mut self, page: i64, text: &str) -> usize {
        let added = self.stream.supply(page, text);
        if self.stream.get(self.cursor).is_none() {
            if let Some(first) = self.stream.first() {
                self.cursor = first;
            }
        }
        added
    }

    /// Where in the utterance sequence the reader is.
    ///
    /// Never nil, because a session that has been given no text still has to
    /// render a dock; page 0 is the honest "nowhere yet".
    fn anchor_cursor(&self) -> Cursor {
        if self.stream.get(self.cursor).is_some() {
            return self.cursor;
        }
        self.stream.first().unwrap_or((0, 0))
    }

    /// Moves to `cursor` and discards anything queued (features 273–276).
    ///
    /// Used by click-to-read and by the catch-up jump on resume (feature 302).
    /// The queue has to go: those chunks are for sentences the reader chose not
    /// to hear. A range read answers a seek onto a page beyond its bound with
    /// [`SeekOutcome::OutsideRange`] rather than stepping out of what it was
    /// asked to read.
    pub fn seek(&mut self, cursor: Cursor) -> SeekOutcome {
        if self.stream.get(cursor).is_none() {
            return SeekOutcome::NotSupplied;
        }
        if self.beyond_end(cursor) {
            return SeekOutcome::OutsideRange;
        }
        self.cursor = cursor;
        self.elapsed_ms = 0;
        self.ring.clear();
        self.generation = self.generation.wrapping_add(1);
        if self.state == NarrationState::Exhausted {
            self.state = NarrationState::Paused;
        }
        SeekOutcome::Moved
    }

    /// Skips `delta` sentences (features 258, 259).
    ///
    /// Returns whether the move happened. A skip that would leave the window is
    /// refused rather than clamped, because half a skip lands the reader between
    /// two sentences and the highlight then covers nothing.
    ///
    /// A range read (features 273–276) refuses every sentence skip: its edge is
    /// chosen in seconds at the dock, and a skip past the bound would read
    /// pages the reader did not ask to hear.
    pub fn skip(&mut self, delta: i64) -> bool {
        if self.end_page.is_some() {
            return false;
        }
        let from = self.anchor_cursor();
        let Some(target) = self.stream.step(from, delta) else {
            return false;
        };
        self.cursor = target;
        self.elapsed_ms = 0;
        self.ring.clear();
        self.generation = self.generation.wrapping_add(1);
        self.state = NarrationState::Paused;
        true
    }

    /// Skips roughly `seconds` of audio forward (positive) or back (negative)
    /// (features 255, 256).
    ///
    /// Returns whether the playhead moved. The skip is approximate because it
    /// can only land on a sentence boundary: the nearest boundary at or beyond
    /// the asked-for moment going forward, the one at or before it going back.
    /// Zero refuses.
    pub fn skip_seconds(&mut self, seconds: i64) -> bool {
        if seconds == 0 {
            return false;
        }
        if seconds > 0 {
            self.forward_seconds(seconds.unsigned_abs())
        } else {
            self.rewind_seconds(seconds.unsigned_abs())
        }
    }

    /// Moves the playhead back by `seconds`, landing at a boundary.
    ///
    /// The boundaries it can land on are the chunks that finished sounding,
    /// remembered in [`Self::history`]. A rewind smaller than the time already
    /// spent in the current chunk restarts that chunk — the nearest boundary at
    /// or before the target moment. A rewind deeper than the history reaches
    /// lands on the deepest remembered chunk that the window still holds,
    /// rather than pretending the full distance was walked.
    fn rewind_seconds(&mut self, seconds: u64) -> bool {
        let budget = seconds.saturating_mul(1_000);

        if let Some(front) = self.ring.front() {
            if budget <= self.elapsed_ms {
                self.move_to((front.utterance.page, front.utterance.index));
                return true;
            }
        }

        // Walk what has been heard, newest first. The distance back to a chunk's
        // start is the time in the current chunk plus the length of every chunk
        // retired after it began.
        let mut back = self.elapsed_ms;
        let mut deepest: Option<Cursor> = None;
        for retired in self.history.iter().rev() {
            if self.stream.get(retired.cursor).is_none() {
                // The window forgot this page; nothing older is reachable.
                break;
            }
            let distance = back.saturating_add(retired.duration_ms);
            if distance >= budget {
                self.move_to(retired.cursor);
                return true;
            }
            deepest = Some(retired.cursor);
            back = distance;
        }
        match deepest {
            Some(at) => {
                self.move_to(at);
                true
            }
            None => false,
        }
    }

    /// Moves the playhead forward by `seconds`, landing at a boundary.
    ///
    /// The queue's own chunks are measured, so the walk through them is exact;
    /// past the queue the durations are an estimate, which is why this is a
    /// skip and not a seek. Refusal rather than clamping when the stream runs
    /// out, the same answer a sentence skip gives.
    fn forward_seconds(&mut self, seconds: u64) -> bool {
        let budget = seconds.saturating_mul(1_000);
        let estimate = self.guesstimate_chunk_ms();

        let (mut at, mut ahead) = match self.ring.front() {
            Some(front) => (
                (front.utterance.page, front.utterance.index),
                front.duration_ms().saturating_sub(self.elapsed_ms),
            ),
            None => (self.anchor_cursor(), 0),
        };

        // The chunks after the sounding one know their own lengths.
        for chunk in self.ring.iter().skip(1) {
            let target = (chunk.utterance.page, chunk.utterance.index);
            if ahead >= budget {
                self.move_to(target);
                return true;
            }
            ahead = ahead.saturating_add(chunk.duration_ms());
            at = target;
        }

        // Past the queue, the lengths are estimates.
        loop {
            let Some(target) = self.stream.step(at, 1) else {
                return false;
            };
            if self.beyond_end(target) {
                return false;
            }
            if ahead >= budget {
                self.move_to(target);
                return true;
            }
            ahead = ahead.saturating_add(estimate);
            at = target;
        }
    }

    /// Jumps to `cursor`, leaving the rewinder's memory alone (features 255, 256).
    fn move_to(&mut self, cursor: Cursor) {
        self.cursor = cursor;
        self.elapsed_ms = 0;
        self.ring.clear();
        self.generation = self.generation.wrapping_add(1);
        self.state = NarrationState::Paused;
    }

    /// A per-utterance length for pushing past the queue.
    ///
    /// Measured chunks first, remembered ones second, and the queue's own
    /// stand-in last: an estimate arriving at a boundary was never promised to
    /// be exact.
    fn guesstimate_chunk_ms(&self) -> u64 {
        if !self.ring.is_empty() {
            return self.ring.buffered_ms() / self.ring.len() as u64;
        }
        if !self.history.is_empty() {
            let total: u64 = self.history.iter().map(|r| r.duration_ms).sum();
            return total / self.history.len() as u64;
        }
        NOMINAL_CHUNK_MS
    }

    /// Sets the speed, returning the step actually selected.
    pub fn set_speed_step(&mut self, step: i32) -> i32 {
        self.speed_step = step.clamp(MIN_STEP, MAX_STEP);
        self.speed_step
    }

    /// Moves the transport to playing — play, and the resume after a pause
    /// (features 251, 253): the cursor is untouched, so sound picks up where
    /// the pause left it.
    pub fn play(&mut self) {
        self.state = NarrationState::Playing;
    }

    /// Suspends the transport, keeping the queue (feature 252).
    pub fn pause(&mut self) {
        if self.state.is_sounding() {
            self.state = NarrationState::Paused;
        }
    }

    /// Stops and discards everything (feature 254).
    pub fn stop(&mut self) {
        self.state = NarrationState::Idle;
        self.elapsed_ms = 0;
        self.ring.clear();
        self.generation = self.generation.wrapping_add(1);
    }

    /// Retires the finished chunk and moves the cursor on.
    ///
    /// Returns the chunk that finished, so the caller can keep its playhead in
    /// step with the ring. Returns `None` when nothing had finished.
    pub fn advance(&mut self) -> Option<SynthesizedChunk> {
        let finished = self.ring.pop_front()?;
        let from = (finished.utterance.page, finished.utterance.index);
        self.history.push_back(RetiredChunk {
            cursor: from,
            duration_ms: finished.duration_ms(),
        });
        while self.history.len() > REWIND_HISTORY_LIMIT {
            self.history.pop_front();
        }
        self.elapsed_ms = 0;
        match self.stream.step(from, 1) {
            Some(candidate) if self.beyond_end(candidate) => {
                // The range ended (features 273–276). The reader is not lost:
                // they have reached the end of what they asked to hear, and
                // their place is the last sentence inside it.
                self.state = NarrationState::Exhausted;
            }
            Some(next) => {
                self.cursor = next;
                if self.state == NarrationState::Exhausted {
                    self.state = NarrationState::Paused;
                }
            }
            // The window ended. The reader is not lost, they are simply at the
            // end of what has been supplied; more text resumes them.
            None => self.state = NarrationState::Exhausted,
        }
        Some(finished)
    }

    /// Retires every chunk whose measured duration has passed at `elapsed_ms`.
    ///
    /// Returns how many were retired. A loop rather than a single step because a
    /// status poll that arrives late must not leave the cursor behind the voice, and
    /// a reader at 3.0× can finish three sentences between two polls.
    ///
    /// Takes the elapsed time as an argument rather than reading a clock, which is
    /// what makes the playhead testable at all: a test can ask what happens after
    /// four seconds without waiting four seconds.
    pub fn advance_past(&mut self, elapsed_ms: u64) -> usize {
        let mut remaining = elapsed_ms;
        let mut retired = 0usize;
        while let Some(duration) = self.ring.front().map(SynthesizedChunk::duration_ms) {
            if remaining < duration {
                break;
            }
            remaining -= duration;
            self.advance();
            retired += 1;
        }
        let current = self
            .ring
            .front()
            .map(SynthesizedChunk::duration_ms)
            .unwrap_or(0);
        self.elapsed_ms = remaining.min(current);
        retired
    }

    /// Computes the next batch of utterances to fetch or synthesise without
    /// running the cache or ONNX backend under the session lock.
    pub fn plan_next_chunks(&self, engine_name: &str) -> AppResult<Vec<PlannedChunk>> {
        let from = self.anchor_cursor();
        let wanted = plan_fill(&self.stream, &self.ring, from)
            .into_iter()
            .filter(|cursor| !self.beyond_end(*cursor))
            .collect::<Vec<_>>();

        let mut planned = Vec::with_capacity(wanted.len());
        for cursor in wanted {
            let Some(utterance) = self.stream.get(cursor) else {
                continue;
            };
            let spoken =
                pronunciation::apply_pronunciation(&utterance.text, &self.pronunciation_rules)?;
            if spoken.trim().is_empty() {
                continue;
            }
            let key = ChunkKey::for_synthesis(
                &self.document_id,
                cursor.0,
                cursor.1,
                &self.voice,
                engine_name,
                DEFAULT_STEP,
            );
            planned.push(PlannedChunk {
                key,
                utterance: utterance.clone(),
                spoken,
                voice: self.voice.clone(),
            });
        }
        Ok(planned)
    }

    /// Appends a synthesised or cached chunk to the ring buffer.
    pub fn push_chunk(&mut self, chunk: SynthesizedChunk) {
        self.ring.push(chunk);
    }

    /// Synthesises whatever the cursor implies is missing, and queues it.
    ///
    /// Synthesises at natural pace (`1.0×`, step `20`) because `rodio` applies
    /// playback speed at the sink, giving instant speed changes and cache reuse
    /// across speeds. Pronunciation rules are applied before cache lookup and
    /// synthesis so live narration matches audiobook export.
    pub fn fill(
        &mut self,
        cache: &ChunkCache<'_>,
        backend: &dyn SynthesisBackend,
    ) -> AppResult<Vec<SynthesizedChunk>> {
        let engine_name = backend.info().backend;
        let planned = self.plan_next_chunks(&engine_name)?;

        let mut produced = Vec::with_capacity(planned.len());
        for item in planned {
            let hit = cache.get(&item.key, &item.spoken)?;
            let (audio, from_cache) = match hit {
                Some(audio) => (audio, true),
                None => {
                    let audio = backend.synthesize(&SynthesisRequest {
                        text: item.spoken.clone(),
                        voice: item.voice.clone(),
                        speed: 1.0,
                    })?;
                    cache.put(&item.key, &item.spoken, &audio)?;
                    (audio, false)
                }
            };
            if audio.samples.is_empty() {
                continue;
            }

            let chunk = SynthesizedChunk::new(item.key, item.utterance, audio, from_cache);
            self.ring.push(chunk.clone());
            produced.push(chunk);
        }
        Ok(produced)
    }

    /// Whether the ring is far enough ahead to start without a gap.
    pub fn primed(&self) -> bool {
        !self.ring.is_empty()
    }

    /// The resident chunks, for the caller that hands them to a player.
    pub fn ring(&self) -> &RingBuffer {
        &self.ring
    }

    /// The utterance being spoken, if the queue has one.
    pub fn current_utterance(&self) -> Option<&Utterance> {
        self.ring
            .front()
            .map(|c| &c.utterance)
            .or_else(|| self.stream.get(self.cursor))
    }

    /// Cache keys the eviction pass must not drop.
    pub fn protected_ids(&self) -> Vec<String> {
        self.ring.protected_ids()
    }

    /// Everything the dock renders, in one read.
    pub fn status(&self) -> NarrationStatus {
        let front = self.ring.front();
        let utterance = front.map(|c| &c.utterance);
        let span = utterance.map(|u| u.span).unwrap_or(CharSpan::ZERO);
        let text = utterance.map(|u| u.text.clone()).unwrap_or_default();

        let precision = match front {
            Some(chunk) if !chunk.words.is_empty() => SpeechPrecision::Proportional,
            Some(_) => SpeechPrecision::Unavailable,
            None => SpeechPrecision::Unavailable,
        };

        NarrationStatus {
            document_id: self.document_id.clone(),
            state: self.state,
            speed: crate::tts::playback::speed_from_step(self.speed_step),
            page: utterance.map(|u| u.page).unwrap_or(0),
            utterance_index: utterance.map(|u| u.index).unwrap_or(0),
            text,
            span,
            elapsed_ms: self.elapsed_ms,
            buffered_ms: self.ring.buffered_ms(),
            queued: self.ring.len(),
            window_pages: self.stream.pages().to_vec(),
            word_precision: precision,
            engine: self.engine.clone(),
        }
    }

    /// The word-level position of the current chunk, for the highlight.
    ///
    /// `None` when there is no chunk, or when the chunk has no speakable words —
    /// the caller draws a sentence-level highlight from
    /// [`NarrationStatus::span`] in that case, which is always exact.
    pub fn current_word_span(&self) -> Option<CharSpan> {
        self.ring
            .front()?
            .page_span_at(u32::try_from(self.elapsed_ms).ok()?)
    }

    /// The utterance to synthesise for `cursor`, if the window holds it.
    pub fn utterance_at(&self, cursor: Cursor) -> Option<&Utterance> {
        self.stream.get(cursor)
    }

    /// An audio buffer for a cursor, used when handing the very first chunk to a
    /// player that has just been opened.
    pub fn prime_chunk(&self) -> Option<&SynthesizedChunk> {
        self.ring.front()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::models::EngineInfo;
    use crate::database::Database;
    use crate::tts::engine::{AudioBuffer, FakeBackend};
    use std::sync::Arc;

    fn engine() -> EngineInfo {
        EngineInfo {
            available: true,
            backend: "fake".into(),
            provider: "cpu".into(),
            sample_rate: 24_000,
            voice: "af_heart".into(),
            reason: None,
            audio_device_available: true,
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

    fn page(count: usize) -> String {
        (0..count)
            .map(|i| format!("Sentence number {i} has some words in it."))
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn loaded(text: &str) -> NarrationSession {
        let mut session = NarrationSession::new("d1", engine());
        session.supply(1, text);
        session
    }

    // ── Loading ──────────────────────────────────────────────────────────

    #[test]
    fn a_session_with_no_text_still_renders_a_dock() {
        let session = NarrationSession::new("d1", engine());
        let status = session.status();
        assert_eq!(status.state, NarrationState::Idle);
        assert_eq!(status.page, 0);
        assert_eq!(status.span, CharSpan::ZERO);
        assert!(status.text.is_empty());
        assert_eq!(status.speed, 1.0);
        assert_eq!(status.word_precision, SpeechPrecision::Unavailable);
    }

    #[test]
    fn supplying_a_page_puts_it_in_the_window() {
        let session = loaded("One. Two. Three.");
        let status = session.status();
        assert_eq!(status.window_pages, vec![1]);
        assert!(
            !status.is_active(),
            "supplying text does not start playback"
        );
    }

    // ── Filling ──────────────────────────────────────────────────────────

    #[test]
    fn filling_synthesises_ahead_of_the_cursor() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded(&page(20));

        let produced = session.fill(&cache, backend.as_ref()).unwrap();

        assert!(!produced.is_empty(), "playback would starve");
        assert_eq!(
            session.ring().front().unwrap().utterance.text,
            "Sentence number 0 has some words in it."
        );
        assert!(session.primed());
        assert!(produced[0].utterance.page == 1);
    }

    #[test]
    fn filling_twice_synthesises_nothing_the_second_time() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded(&page(20));

        let first = session.fill(&cache, backend.as_ref()).unwrap();
        let calls = backend.call_count();
        let second = session.fill(&cache, backend.as_ref()).unwrap();

        assert!(!first.is_empty());
        assert!(second.is_empty(), "the queue already covers the lookahead");
        assert_eq!(
            backend.call_count(),
            calls,
            "a second fill must not re-synthesise what is already queued"
        );
    }

    #[test]
    fn a_second_session_over_the_same_pages_is_served_from_the_cache() {
        // Re-reading a passage must not re-synthesise it (feature 280).
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());

        let mut first = loaded(&page(6));
        first.fill(&cache, backend.as_ref()).unwrap();
        let calls = backend.call_count();
        assert!(calls > 0);

        let mut second = loaded(&page(6));
        let produced = second.fill(&cache, backend.as_ref()).unwrap();
        assert_eq!(backend.call_count(), calls, "every chunk came from disk");
        assert!(
            produced.iter().all(|c| c.from_cache),
            "and every one says so"
        );
    }

    #[test]
    fn a_failed_synthesis_propagates_rather_than_queueing_silence() {
        struct Broken;
        impl SynthesisBackend for Broken {
            fn info(&self) -> EngineInfo {
                engine()
            }
            fn synthesize(&self, _: &SynthesisRequest) -> AppResult<AudioBuffer> {
                Err(crate::errors::AppError::Tts("no text frontend".into()))
            }
        }

        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let mut session = loaded("One. Two.");
        assert!(session.fill(&cache, &Broken).is_err());
        assert!(!session.primed(), "nothing may be queued on a failure");
    }

    // ── The cursor ───────────────────────────────────────────────────────

    #[test]
    fn advancing_moves_the_cursor_on_and_retires_the_chunk() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("One. Two. Three.");
        session.fill(&cache, backend.as_ref()).unwrap();

        let finished = session.advance().expect("the first chunk finished");
        assert_eq!(finished.utterance.text, "One.");
        assert_eq!(session.cursor(), (1, 1));
        assert_eq!(session.elapsed_ms(), 0);
    }

    #[test]
    fn running_past_the_end_reports_exhausted_rather_than_going_quiet() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("Only one sentence.");
        session.fill(&cache, backend.as_ref()).unwrap();

        session.advance().unwrap();
        assert_eq!(session.state(), NarrationState::Exhausted);
        assert_eq!(
            session.status().text,
            "",
            "there is nothing left to read, and the dock must not claim otherwise"
        );
    }

    #[test]
    fn skipping_moves_the_cursor_and_drops_the_queue() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("One. Two. Three. Four.");
        session.fill(&cache, backend.as_ref()).unwrap();

        assert!(session.skip(2));
        assert_eq!(session.cursor(), (1, 2));
        assert_eq!(session.state(), NarrationState::Paused);
        assert!(
            session.ring().is_empty(),
            "chunks for sentences the reader skipped are not wanted"
        );

        assert!(session.skip(-1));
        assert_eq!(session.cursor(), (1, 1));
    }

    #[test]
    fn a_skip_off_the_end_is_refused_rather_than_half_performed() {
        let mut session = loaded("Only one.");
        assert!(!session.skip(1), "there is no second sentence");
        assert_eq!(session.cursor(), (1, 0), "and the reader did not move");
    }

    #[test]
    fn seeking_outside_the_window_is_refused() {
        let mut session = loaded("One. Two.");
        assert_eq!(session.seek((1, 1)), SeekOutcome::Moved);
        assert_eq!(session.cursor(), (1, 1));
        assert_eq!(
            session.seek((99, 0)),
            SeekOutcome::NotSupplied,
            "a window that never held the sentence says so"
        );
        assert_eq!(session.seek((1, 99)), SeekOutcome::NotSupplied);
        assert_eq!(session.cursor(), (1, 1), "a refused seek changes nothing");
    }

    // ── Reading a range (features 273–276) ───────────────────────────────

    /// A range session over two pages: page 2 lies beyond the bound of a
    /// range that ends on page 1.
    fn loaded_two_pages() -> NarrationSession {
        let mut session = NarrationSession::new("d1", engine());
        session.supply(1, "One. Two. Three.");
        session.supply(2, "Four. Five.");
        session
    }

    #[test]
    fn a_range_read_exhausts_at_its_bound_rather_than_reading_past_it() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded_two_pages();
        session.set_end_page(1);
        session.fill(&cache, backend.as_ref()).unwrap();

        // Every queued chunk of page 1 retires, and the session stops at the
        // bound instead of reaching into page 2.
        let retired = session.advance_past(u64::MAX);
        assert!(
            retired >= 3,
            "all three sentences of page 1 were queued, retired {}",
            retired
        );
        assert_eq!(session.state(), NarrationState::Exhausted);
        assert_eq!(
            session.cursor(),
            (1, 2),
            "the reader keeps their place on the last sentence inside the bound"
        );
    }

    #[test]
    fn a_range_read_never_queues_audio_beyond_its_bound() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded_two_pages();
        session.set_end_page(1);

        session.fill(&cache, backend.as_ref()).unwrap();

        assert!(
            session.ring().iter().all(|chunk| chunk.utterance.page <= 1),
            "the queue must hold page 1 only"
        );
        assert!(
            session.utterance_at((2, 0)).is_some(),
            "the window still holds page 2 for later reads"
        );
    }

    #[test]
    fn a_range_read_refuses_a_sentence_skip() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("One. Two. Three.");
        session.set_end_page(1);
        session.fill(&cache, backend.as_ref()).unwrap();

        assert!(!session.skip(1), "the range read is driven in seconds");
        assert_eq!(session.cursor(), (1, 0), "and the reader did not move");
    }

    #[test]
    fn a_range_read_refuses_a_seek_onto_a_page_it_was_not_asked_to_read() {
        let mut session = loaded_two_pages();
        session.set_end_page(1);

        assert_eq!(
            session.seek((2, 0)),
            SeekOutcome::OutsideRange,
            "the sentence exists, but the range does not cover it"
        );
        assert_eq!(session.cursor(), (1, 0));
        assert_eq!(
            session.seek((1, 1)),
            SeekOutcome::Moved,
            "inside the bound the seek proceeds"
        );
    }

    // ── Second-based skips (features 255, 256) ───────────────────────────

    /// A loaded session whose every chunk lasts exactly one second.
    fn loaded_short() -> NarrationSession {
        let mut session = NarrationSession::new("d1", engine());
        session.supply(1, "One two three four five six.");
        session
    }

    fn filled_long_session() -> NarrationSession {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });
        // Twelve sentences, not twenty: one `fill` queues at most twelve (the
        // ring's plan-fill cap), and the rewind's history cap is sixteen. Past
        // that both the queue and the memory stay honest about exhaustion.
        let mut session = loaded(&page(12));
        session.fill(&cache, backend.as_ref()).unwrap();
        session
    }

    #[test]
    fn a_zero_second_skip_refuses() {
        let mut session = loaded("One. Two.");
        assert!(!session.skip_seconds(0));
    }

    #[test]
    fn a_small_skip_back_restarts_word_for_word_the_sentence_being_read() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });
        let mut session = loaded(&page(20));
        session.fill(&cache, backend.as_ref()).unwrap();
        assert_eq!(
            session.ring().front().unwrap().duration_ms(),
            8_000,
            "eight words at 1,000 ms a word"
        );

        // Six seconds into an eight-second sentence, a two-second rewind
        // restarts that sentence: it is the nearest boundary behind the target.
        session.set_elapsed_ms(6_000);
        assert!(session.skip_seconds(-2));
        assert_eq!(session.cursor(), (1, 0));
        assert_eq!(session.elapsed_ms(), 0);
        assert_eq!(session.state(), NarrationState::Paused);
        assert!(
            session.ring().is_empty(),
            "the queue is rebuilt from the jump"
        );
    }

    #[test]
    fn a_skip_back_lands_on_the_sentence_it_overhung() {
        let mut session = filled_long_session();

        // Retire two sentences (8 s each) and sit three seconds into the third.
        session.advance();
        session.advance();
        session.set_elapsed_ms(3_000);

        // Rewind fifteen seconds: the position that long ago is inside the
        // first sentence heard, and its boundary is where the rewind lands.
        assert!(session.skip_seconds(-15));
        assert_eq!(session.cursor(), (1, 0));
        assert_eq!(session.state(), NarrationState::Paused);
    }

    #[test]
    fn a_silent_session_cannot_rewind_without_anything_remembered() {
        let mut session = loaded_short();
        assert!(
            !session.skip_seconds(-5),
            "nothing has been read, so there is nothing to return to"
        );
        assert_eq!(session.cursor(), (1, 0));
    }

    #[test]
    fn a_rewind_deeper_than_the_memory_holds_lands_on_the_oldest_spot() {
        let mut session = filled_long_session();

        // Everything queued retires; the memory now holds twelve sentences.
        session.advance_past(u64::MAX);
        assert_eq!(session.state(), NarrationState::Exhausted);

        // Five minutes back is far past what was heard; the deepest remembered
        // sentence is the first one, and that is where the rewind lands.
        assert!(session.skip_seconds(-5 * 60));
        assert_eq!(session.cursor(), (1, 0));
    }

    #[test]
    fn a_rewind_forgotten_by_the_window_lands_on_the_newest_spot_it_keeps() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });

        // Three resident pages retire wholly; the memory remembers pages 1–2.
        let mut session = NarrationSession::new("d1", engine());
        for page_number in 1..=3 {
            session.supply(page_number, &page(6));
        }
        session.fill(&cache, backend.as_ref()).unwrap();
        session.advance_past(u64::MAX);

        // The reader turns ahead and page 1 leaves the window: everything it
        // remembered from that page is now unreachable, so the rewind stops at
        // the newest reachable spot, the first sentence of page 2.
        session.supply(4, &page(6));
        assert!(session.skip_seconds(-60));
        assert_eq!(session.cursor(), (2, 0));
    }

    #[test]
    fn a_skip_forward_lands_ahead_by_seconds_not_sentences() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });
        let mut session = loaded(&page(20));
        session.fill(&cache, backend.as_ref()).unwrap();

        // Fifteen seconds ahead of the start of an eight-second sentence is
        // the start of the third sentence.
        assert!(session.skip_seconds(15));
        assert_eq!(session.cursor(), (1, 2));
        assert_eq!(session.state(), NarrationState::Paused);
    }

    #[test]
    fn a_skip_forward_past_the_window_refuses() {
        let mut session = loaded_short();
        assert!(!session.skip_seconds(60), "there is no audio that far on");
        assert_eq!(session.cursor(), (1, 0), "and the reader did not move");
    }

    #[test]
    fn a_skip_forward_records_history_for_later_rewind() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });
        let mut session = loaded(&page(20));
        session.fill(&cache, backend.as_ref()).unwrap();

        assert!(session.skip_seconds(10));
        // The ring is rebuilt from the new cursor, then advanced twice: what
        // rewind notices is the sentences retired since.
        session.fill(&cache, backend.as_ref()).unwrap();
        session.advance_past(10_000);
        session.advance_past(10_000);

        assert!(session.skip_seconds(-5), "some of it can be replayed back");
        assert_eq!(session.elapsed_ms(), 0, "a rewind restarts the sentence");
    }

    // ── Transport ────────────────────────────────────────────────────────

    #[test]
    fn pausing_only_something_that_was_sounding() {
        let mut session = loaded("One.");
        session.play();
        assert_eq!(session.state(), NarrationState::Playing);
        session.pause();
        assert_eq!(session.state(), NarrationState::Paused);
        // Pausing an idle session must not invent a paused one, or the dock
        // offers "resume" for something that never started.
        session.stop();
        session.pause();
        assert_eq!(session.state(), NarrationState::Idle);
    }

    #[test]
    fn stopping_clears_the_queue() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded(&page(6));
        session.fill(&cache, backend.as_ref()).unwrap();
        session.play();

        session.stop();
        assert!(session.ring().is_empty());
        assert_eq!(session.elapsed_ms(), 0);
        assert_eq!(session.state(), NarrationState::Idle);
    }

    #[test]
    fn the_speed_is_pinned_to_the_selectable_grid() {
        let mut session = loaded("One.");
        assert_eq!(session.set_speed_step(999), 60);
        assert_eq!(session.status().speed, 3.0);
        assert_eq!(session.set_speed_step(-5), MIN_STEP);
        assert_eq!(session.status().speed, 0.5);
        assert_eq!(session.set_speed_step(25), 25);
        assert_eq!(session.status().speed, 1.25);
    }

    // ── Status ───────────────────────────────────────────────────────────

    #[test]
    fn the_status_names_the_sentence_being_read() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("The cat sat. The dog ran.");
        session.fill(&cache, backend.as_ref()).unwrap();

        let status = session.status();
        assert_eq!(status.text, "The cat sat.");
        assert_eq!(status.page, 1);
        assert_eq!(status.utterance_index, 0);
        assert!(status.buffered_ms > 0);
        assert!(status.queued > 0);
        assert_eq!(status.word_precision, SpeechPrecision::Proportional);
    }

    #[test]
    fn the_reported_span_covers_exactly_the_sentence_being_read() {
        let text = "The cat sat. The dog ran.";
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded(text);
        session.fill(&cache, backend.as_ref()).unwrap();

        let status = session.status();
        assert_eq!(
            crate::tts::segment::locate(text, status.span).unwrap(),
            status.text
        );
    }

    #[test]
    fn a_word_position_is_available_only_while_words_are_being_spoken() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("one two three four five six seven eight");
        session.fill(&cache, backend.as_ref()).unwrap();

        session.set_elapsed_ms(0);
        assert!(session.current_word_span().is_some());

        // Past the end of the chunk there is no word, and the caller falls back
        // to the sentence-level span rather than inventing one.
        session.set_elapsed_ms(u64::MAX);
        assert!(session.current_word_span().is_none());
        assert!(!session.status().span.is_empty(), "the sentence still is");
    }

    #[test]
    fn a_session_with_no_queue_offers_no_word_position() {
        // Nothing is being spoken, so there is no word to highlight. The dock
        // draws nothing rather than something at the wrong place.
        let session = loaded("One. Two.");
        assert_eq!(
            session.status().word_precision,
            SpeechPrecision::Unavailable
        );
        assert!(session.current_word_span().is_none());
    }

    #[test]
    fn a_word_position_is_never_claimed_to_be_measured() {
        // There is no offline alignment to claim, so the only precision the
        // status can ever report is the estimated one.
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("one two three four five six seven eight");
        session.fill(&cache, backend.as_ref()).unwrap();
        assert_eq!(
            session.status().word_precision,
            SpeechPrecision::Proportional
        );
    }

    #[test]
    fn a_playhead_that_has_not_moved_retires_nothing() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("One. Two. Three.");
        session.fill(&cache, backend.as_ref()).unwrap();
        session.play();

        assert_eq!(session.advance_past(0), 0, "no chunk has finished");
        assert_eq!(session.cursor(), (1, 0));
    }

    #[test]
    fn a_late_playhead_retires_every_chunk_it_passed() {
        // A reader at 3.0× can finish three sentences between two polls. Retiring
        // one per poll would leave the highlight seconds behind the voice.
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("One. Two. Three.");
        session.fill(&cache, backend.as_ref()).unwrap();
        session.play();

        let retired = session.advance_past(60_000);
        assert!(retired >= 3, "expected every queued chunk to be retired");
        assert_eq!(
            session.state(),
            NarrationState::Exhausted,
            "and the session to admit it has run out"
        );
    }

    #[test]
    fn the_session_protects_its_queued_chunks_from_cache_eviction() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded(&page(6));
        session.fill(&cache, backend.as_ref()).unwrap();

        let protected = session.protected_ids();
        assert!(!protected.is_empty());
        assert!(protected.iter().all(|id| id.starts_with("d1:1:")));
    }

    #[test]
    fn advance_past_subtracts_each_retired_chunk_duration() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend {
            ms_per_word: 1_000,
            padding_ms: 0,
            ..FakeBackend::new()
        });
        let mut session = loaded("One. Two. Three.");
        session.fill(&cache, backend.as_ref()).unwrap();
        session.play();

        let retired = session.advance_past(1_200);
        assert_eq!(retired, 1, "1.2s must only retire the first 1.0s chunk");
        assert_eq!(session.cursor(), (1, 1));
        assert_eq!(session.elapsed_ms(), 200);

        let retired_again = session.advance_past(1_500);
        assert_eq!(retired_again, 1);
        assert_eq!(session.cursor(), (1, 2));
        assert_eq!(session.elapsed_ms(), 500);
    }

    #[test]
    fn fill_synthesizes_at_unit_speed_uses_selected_voice_and_applies_pronunciation() {
        let db = db_with_document();
        let cache = ChunkCache::new(&db);
        let backend = Arc::new(FakeBackend::new());
        let mut session = loaded("Papyrus works.");
        session.set_speed_step(40); // 2.0x playback speed
        session.set_voice("bf_isabella");
        session.set_pronunciation_rules(vec![PronunciationRule {
            id: "r1".into(),
            pattern: "papyrus".into(),
            replacement: "pay-puh-rus".into(),
            kind: crate::tts::pronunciation::RuleKind::Exact,
            enabled: true,
        }]);

        let produced = session.fill(&cache, backend.as_ref()).unwrap();
        assert_eq!(produced.len(), 1);
        assert_eq!(produced[0].key.voice, "bf_isabella");
        assert_eq!(produced[0].key.engine, "fake");
        assert_eq!(produced[0].key.speed_step, DEFAULT_STEP);

        let calls = backend.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].speed, 1.0, "rodio owns playback speed");
        assert_eq!(calls[0].voice, "bf_isabella");
        assert_eq!(calls[0].text, "pay-puh-rus works.");
    }
}
