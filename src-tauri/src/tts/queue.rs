//! Streaming ahead of the playhead: the utterance window and the ring buffer.
//!
//! # Why a window rather than the whole document
//!
//! A 400-page paper is roughly 200,000 sentences. Materialising all of them —
//! and then all of their audio — in order to play the first one would allocate a
//! book's worth of memory to answer a question about page one. So a document
//! enters this module a page at a time through [`UtteranceStream::supply`], which
//! keeps at most [`UtteranceStream::WINDOW_PAGES`] pages of text, and forgets
//! the rest.
//!
//! # Why a ring rather than a queue
//!
//! The same reason one level down. [`RingBuffer`] holds at most
//! [`RingBuffer::CAPACITY`] chunks *whatever* their durations turn out to be. A
//! sentence containing a table can run to eight seconds; a queue that grew to
//! hold thirty seconds' worth would then hold four, or one. So the cap is in
//! chunks and the desire is in milliseconds, and [`plan_fill`] reconciles the
//! two.
//!
//! When the reader outruns synthesis — jumping to the end of a chapter, say —
//! the oldest chunks are dropped rather than the queue growing to catch up.
//! Audio the reader has already skipped past is worth nothing, and holding it is
//! exactly the unbounded growth this design exists to prevent.
//! [`RingBuffer::pushed_out`] counts those drops so the loss is visible rather
//! than silent.

use std::collections::{BTreeMap, VecDeque};

use crate::database::models::{CharSpan, Utterance, WordTiming};
use crate::tts::engine::{AudioBuffer, ChunkKey};
use crate::tts::segment::proportional_word_timings;

/// How far ahead of the playhead to keep synthesised audio.
pub const LOOKAHEAD_MS: u64 = 30_000;

/// Stands in for the mean chunk duration before anything has been synthesised,
/// so the very first fill has a budget to plan against.
pub const NOMINAL_CHUNK_MS: u64 = 2_000;

/// One synthesised sentence, ready to play.
#[derive(Debug, Clone)]
pub struct SynthesizedChunk {
    pub key: ChunkKey,
    pub utterance: Utterance,
    pub audio: AudioBuffer,
    /// Word positions within this chunk, apportioned by length. Empty when the
    /// utterance has no speakable words — a table, a formula, a page number.
    pub words: Vec<WordTiming>,
    /// Whether the audio came from the cache rather than the model.
    pub from_cache: bool,
}

impl SynthesizedChunk {
    /// Builds a chunk and apportions its duration across its words.
    pub fn new(key: ChunkKey, utterance: Utterance, audio: AudioBuffer, from_cache: bool) -> Self {
        let words = proportional_word_timings(&utterance.text, audio.duration_ms());
        Self {
            key,
            utterance,
            audio,
            words,
            from_cache,
        }
    }

    /// Length in milliseconds, measured from the audio rather than estimated.
    pub fn duration_ms(&self) -> u64 {
        self.audio.duration_ms()
    }

    /// The word being spoken at `elapsed_ms`, as an offset on the page.
    ///
    /// The last link in the chain: playhead → chunk → utterance → word → page
    /// offset. Every hop is a lookup against something already stored, so the
    /// highlight never re-derives a position from the page.
    pub fn page_span_at(&self, elapsed_ms: u32) -> Option<CharSpan> {
        let index = crate::tts::segment::word_at(&self.words, elapsed_ms)?;
        let word = self.words.get(index)?;
        Some(crate::tts::segment::page_span_of_word(
            self.utterance.span,
            word.span,
        ))
    }
}

/// A fixed-capacity window of synthesised chunks.
#[derive(Debug)]
pub struct RingBuffer {
    chunks: VecDeque<SynthesizedChunk>,
    capacity: usize,
    /// How many chunks have been dropped because the reader outran synthesis.
    pushed_out: u64,
}

impl RingBuffer {
    /// How many chunks may be resident at once.
    ///
    /// Twelve is about half a minute at [`NOMINAL_CHUNK_MS`] each, so it and
    /// [`LOOKAHEAD_MS`] agree for an ordinary sentence. A page of short
    /// sentences reaches the lookahead sooner; a page of long ones reaches the
    /// capacity sooner. Both are correct outcomes, not errors.
    pub const CAPACITY: usize = 12;

    /// A ring with the default capacity.
    pub fn new() -> Self {
        Self::with_capacity(Self::CAPACITY)
    }

    /// A ring with a different capacity, for tests.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            chunks: VecDeque::with_capacity(capacity.max(1)),
            capacity: capacity.max(1),
            pushed_out: 0,
        }
    }

    /// Appends a chunk, returning whatever had to be dropped to make room.
    ///
    /// The *front* goes, not the back: the front is what the reader is about to
    /// hear and the back is what they are about to reach. Dropping the back
    /// would leave the reader waiting on audio that will never arrive.
    pub fn push(&mut self, chunk: SynthesizedChunk) -> Option<SynthesizedChunk> {
        let evicted = if self.chunks.len() >= self.capacity {
            self.pushed_out += 1;
            self.chunks.pop_front()
        } else {
            None
        };
        self.chunks.push_back(chunk);
        evicted
    }

    /// The chunk about to play.
    pub fn front(&self) -> Option<&SynthesizedChunk> {
        self.chunks.front()
    }

    /// Removes the chunk that finished playing.
    pub fn pop_front(&mut self) -> Option<SynthesizedChunk> {
        self.chunks.pop_front()
    }

    /// How many chunks are resident.
    pub fn len(&self) -> usize {
        self.chunks.len()
    }

    /// Whether nothing is queued.
    pub fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }

    /// The resident chunks, front first.
    ///
    /// Read-only view for the second-based skip (features 255, 256), which
    /// walks the queue measuring what is real before it estimates.
    pub fn iter(&self) -> std::collections::vec_deque::Iter<'_, SynthesizedChunk> {
        self.chunks.iter()
    }

    /// Total milliseconds of audio resident.
    pub fn buffered_ms(&self) -> u64 {
        self.chunks.iter().map(SynthesizedChunk::duration_ms).sum()
    }

    /// How many more chunks will fit before something has to be dropped.
    pub fn rooms_left(&self) -> usize {
        self.capacity.saturating_sub(self.chunks.len())
    }

    /// Whether the utterance at `cursor` is already resident.
    ///
    /// Checked against the whole ring, not just the front: after a skip the
    /// cursor may land in the middle of what is queued, and asking for that
    /// sentence again would queue it twice.
    pub fn holds(&self, cursor: Cursor) -> bool {
        self.chunks
            .iter()
            .any(|c| c.utterance.page == cursor.0 && c.utterance.index == cursor.1)
    }

    /// How many chunks have been dropped to keep the reader's place.
    pub fn pushed_out(&self) -> u64 {
        self.pushed_out
    }

    /// Cache keys currently resident, so eviction spares them.
    pub fn protected_ids(&self) -> Vec<String> {
        self.chunks.iter().map(|c| c.key.id()).collect()
    }

    /// Empties the ring.
    pub fn clear(&mut self) {
        self.chunks.clear();
    }
}

impl Default for RingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

/// Where a stream is: a page and an utterance ordinal on it.
pub type Cursor = (i64, u32);

/// A sliding window of a document's utterances.
///
/// The window advances forward and forgets behind. It is not symmetric on
/// purpose: a reader listening to a book moves forward, and keeping the three
/// pages behind costs three pages of text for no benefit — a reader who wants
/// them again supplies them again.
#[derive(Debug)]
pub struct UtteranceStream {
    document_id: String,
    pages: BTreeMap<i64, Vec<Utterance>>,
    /// Page numbers ascending, kept beside the map so ordering is explicit
    /// rather than implied by the container.
    order: Vec<i64>,
    window: usize,
}

impl UtteranceStream {
    /// How many pages of text are resident.
    ///
    /// Three: the page being read, the page being synthesised, and one spare so
    /// a page turn does not outrun the supply.
    pub const WINDOW_PAGES: usize = 3;

    /// An empty stream over `document_id`.
    pub fn new(document_id: &str, window: usize) -> Self {
        Self {
            document_id: document_id.to_string(),
            pages: BTreeMap::new(),
            order: Vec::new(),
            window: window.max(1),
        }
    }

    /// The document this stream belongs to.
    pub fn document_id(&self) -> &str {
        &self.document_id
    }

    /// Segments `text` as page `page` and adds it to the window.
    ///
    /// Re-supplying a page replaces it, which is what happens when the reader
    /// re-flows or the extraction is redone. Replacing rather than merging is
    /// the only way the ordinals stay meaningful.
    pub fn supply(&mut self, page: i64, text: &str) -> usize {
        let utterances = crate::tts::segment::utterances_for_page(&self.document_id, page, text);
        let count = utterances.len();

        if self.pages.insert(page, utterances).is_none() {
            self.order.push(page);
            self.order.sort_unstable();
        }
        self.trim();
        count
    }

    /// Drops pages beyond the window, keeping the highest-numbered ones.
    fn trim(&mut self) {
        while self.order.len() > self.window {
            let oldest = self.order.remove(0);
            self.pages.remove(&oldest);
        }
    }

    /// Page numbers currently resident, ascending.
    pub fn pages(&self) -> &[i64] {
        &self.order
    }

    /// Whether `page` is still resident.
    pub fn contains(&self, page: i64) -> bool {
        self.pages.contains_key(&page)
    }

    /// Every resident utterance, in reading order.
    pub fn utterances(&self) -> impl Iterator<Item = &Utterance> {
        self.order
            .iter()
            .filter_map(|page| self.pages.get(page))
            .flatten()
    }

    /// How many utterances are resident.
    pub fn len(&self) -> usize {
        self.utterances().count()
    }

    /// Whether nothing is resident.
    pub fn is_empty(&self) -> bool {
        self.pages.is_empty()
    }

    /// The utterance at a cursor.
    pub fn get(&self, cursor: Cursor) -> Option<&Utterance> {
        self.pages.get(&cursor.0)?.get(cursor.1 as usize)
    }

    /// The first utterance of the first resident page.
    pub fn first(&self) -> Option<Cursor> {
        let page = *self.order.first()?;
        let utterance = self.pages.get(&page)?.first()?;
        Some((page, utterance.index))
    }

    /// The last utterance of the last resident page.
    pub fn last(&self) -> Option<Cursor> {
        let page = *self.order.last()?;
        let utterance = self.pages.get(&page)?.last()?;
        Some((page, utterance.index))
    }

    /// Moves `offset` utterances from `from`, forwards or backwards.
    ///
    /// Walks off the end of the window and returns `None` rather than guessing.
    /// The caller supplies more text and asks again. This is what powers skip
    /// (features 258, 259) and the catch-up jump on resume (302): a guess here
    /// would put the reader on the wrong sentence and look exactly right.
    pub fn step(&self, from: Cursor, offset: i64) -> Option<Cursor> {
        if offset == 0 {
            return self.get(from).map(|u| (from.0, u.index));
        }

        let flat: Vec<Cursor> = self.utterances().map(|u| (u.page, u.index)).collect();
        let at = flat.iter().position(|c| *c == from)?;
        let target = i64::try_from(at).ok()?.checked_add(offset)?;
        usize::try_from(target)
            .ok()
            .and_then(|i| flat.get(i).copied())
    }
}

/// Decides which utterances to synthesise next.
///
/// Pure, so the scheduling policy is testable with no model, no database and no
/// audio device. Given the stream, what is already queued, and where the reader
/// is, it returns the utterances still needed to reach [`LOOKAHEAD_MS`].
///
/// The budget is measured against the **mean duration of the chunks already
/// resident**, because a ring holds a *count* of chunks while the reader wants a
/// *duration* of audio. Before anything has been synthesised there is no mean, so
/// [`NOMINAL_CHUNK_MS`] stands in. That number is a scheduling heuristic and
/// never leaves this module: every duration reported to the reader comes from the
/// synthesised audio.
pub fn plan_fill(stream: &UtteranceStream, buffer: &RingBuffer, cursor: Cursor) -> Vec<Cursor> {
    let mut plan = Vec::new();
    let mut rooms = buffer.rooms_left();
    let mut budget = buffer.buffered_ms();
    let nominal = mean_chunk_ms(buffer).unwrap_or(NOMINAL_CHUNK_MS);

    let mut walk = Some(cursor);
    while let Some(at) = walk {
        if rooms == 0 || budget >= LOOKAHEAD_MS {
            break;
        }
        if !buffer.holds(at) {
            plan.push(at);
            rooms -= 1;
            budget = budget.saturating_add(nominal);
        }
        walk = stream.step(at, 1);
    }
    plan
}

fn mean_chunk_ms(buffer: &RingBuffer) -> Option<u64> {
    if buffer.is_empty() {
        return None;
    }
    Some(buffer.buffered_ms() / buffer.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utterance(document: &str, page: i64, index: u32, text: &str) -> Utterance {
        Utterance {
            document_id: document.to_string(),
            page,
            index,
            span: CharSpan::new(0, 10),
            text: text.to_string(),
        }
    }

    fn stream(pages: &[(i64, &str)], window: usize) -> UtteranceStream {
        let mut stream = UtteranceStream::new("d1", window);
        for (page, text) in pages {
            stream.supply(*page, text);
        }
        stream
    }

    /// A page with `count` sentences, as text.
    fn page_text(count: usize) -> String {
        (0..count)
            .map(|i| format!("Sentence number {i}."))
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn chunk(page: i64, index: u32, frames: usize) -> SynthesizedChunk {
        SynthesizedChunk::new(
            ChunkKey::new("d1", page, index),
            utterance("d1", page, index, "a sentence"),
            AudioBuffer::mono(24_000, vec![0; frames]).unwrap(),
            false,
        )
    }

    // ── The ring ─────────────────────────────────────────────────────────

    #[test]
    fn a_ring_never_holds_more_than_its_capacity() {
        let mut ring = RingBuffer::with_capacity(3);
        for index in 0..10 {
            ring.push(chunk(1, index, 24_000));
            assert!(ring.len() <= 3, "the ring grew past its capacity");
        }
        assert_eq!(ring.len(), 3);
        assert_eq!(ring.pushed_out(), 7, "seven chunks were dropped to keep up");
    }

    #[test]
    fn the_ring_drops_the_oldest_not_the_newest() {
        // Dropping the back would leave the reader waiting on audio that will
        // never arrive.
        let mut ring = RingBuffer::with_capacity(2);
        ring.push(chunk(1, 0, 24_000));
        ring.push(chunk(1, 1, 24_000));
        let dropped = ring.push(chunk(1, 2, 24_000)).expect("the ring was full");

        assert_eq!(dropped.utterance.index, 0);
        assert_eq!(ring.front().unwrap().utterance.index, 1);
    }

    #[test]
    fn buffered_time_is_the_sum_of_what_is_resident() {
        let mut ring = RingBuffer::with_capacity(4);
        assert_eq!(ring.buffered_ms(), 0);
        ring.push(chunk(1, 0, 24_000)); // one second
        ring.push(chunk(1, 1, 12_000)); // half a second
        assert_eq!(ring.buffered_ms(), 1_500);
    }

    #[test]
    fn the_ring_reports_what_it_holds_so_the_cache_spares_it() {
        let mut ring = RingBuffer::new();
        ring.push(chunk(7, 3, 24));
        ring.push(chunk(7, 4, 24));
        assert_eq!(
            ring.protected_ids(),
            vec![
                "d1:7:3:af_heart:kokoro-82m:20".to_string(),
                "d1:7:4:af_heart:kokoro-82m:20".to_string()
            ]
        );
    }

    #[test]
    fn a_utterance_already_resident_is_recognised_wherever_it_sits() {
        // After a skip the cursor can land in the middle of the queue, so
        // checking only the front would queue that sentence twice.
        let mut ring = RingBuffer::with_capacity(4);
        ring.push(chunk(1, 0, 24));
        ring.push(chunk(1, 1, 24));
        ring.push(chunk(1, 2, 24));

        assert!(ring.holds((1, 0)));
        assert!(ring.holds((1, 2)));
        assert!(!ring.holds((1, 3)));
    }

    #[test]
    fn popping_and_clearing_empty_the_ring() {
        let mut ring = RingBuffer::new();
        ring.push(chunk(1, 0, 24));
        assert!(ring.pop_front().is_some());
        assert!(ring.is_empty());
        ring.push(chunk(1, 1, 24));
        ring.clear();
        assert!(ring.is_empty());
        assert_eq!(ring.buffered_ms(), 0);
    }

    // ── The chunk ────────────────────────────────────────────────────────

    #[test]
    fn a_chunk_measures_its_words_from_its_own_audio() {
        // One second of audio, six words: the timings must span exactly that
        // second, not a nominal guess.
        let c = SynthesizedChunk::new(
            ChunkKey::new("d1", 1, 0),
            Utterance {
                document_id: "d1".into(),
                page: 1,
                index: 0,
                span: CharSpan::new(100, 126),
                text: "one two three four five six".into(),
            },
            AudioBuffer::mono(24_000, vec![0; 24_000]).unwrap(),
            false,
        );
        assert_eq!(c.words.len(), 6);
        assert_eq!(c.words.first().unwrap().start_ms, 0);
        assert_eq!(c.words.last().unwrap().end_ms, 1_000);
        assert_eq!(c.duration_ms(), 1_000);
    }

    #[test]
    fn the_playhead_resolves_to_a_span_on_the_page() {
        let c = chunk(9, 0, 24_000);
        let span = c.page_span_at(0).expect("a word is playing at zero");
        assert!(
            span.end > span.start,
            "the word's span must be a real range, got {span:?}"
        );
        assert!(
            c.page_span_at(2_000).is_none(),
            "past the end of the chunk is not a word"
        );
    }

    #[test]
    fn an_utterance_with_no_speakable_words_yields_no_word_positions() {
        // A page that is nothing but a table must not produce a fake highlight.
        let c = SynthesizedChunk::new(
            ChunkKey::new("d1", 1, 0),
            Utterance {
                document_id: "d1".into(),
                page: 1,
                index: 0,
                span: CharSpan::new(0, 2),
                text: "   ".into(),
            },
            AudioBuffer::mono(24_000, vec![0; 1_000]).unwrap(),
            false,
        );
        assert!(c.words.is_empty());
        assert!(c.page_span_at(0).is_none());
    }

    // ── The stream ───────────────────────────────────────────────────────

    #[test]
    fn supplying_a_page_segments_it_into_indexed_utterances() {
        let s = stream(&[(1, "Alpha. Beta. Gamma.")], 3);
        assert!(s.contains(1));
        assert_eq!(s.len(), 3);
        assert_eq!(s.get((1, 0)).unwrap().text, "Alpha.");
        assert_eq!(s.get((1, 9)), None);
    }

    #[test]
    fn a_full_book_is_not_materialised() {
        // The whole point: page 400 costs three pages of memory, not four
        // hundred, and a 400-page paper is never held in RAM as audio.
        let mut s = UtteranceStream::new("d1", UtteranceStream::WINDOW_PAGES);
        let text = page_text(3);
        for page in 1..=400 {
            s.supply(page, &text);
        }
        assert_eq!(s.pages().len(), UtteranceStream::WINDOW_PAGES);
        assert_eq!(s.len(), 9, "three pages of three sentences");
        assert!(s.contains(400));
        assert!(!s.contains(1), "page one has been forgotten");
    }

    #[test]
    fn re_supplying_a_page_replaces_it_rather_than_merging() {
        let mut s = stream(&[(1, "Alpha. Beta.")], 3);
        s.supply(1, "Only one sentence now.");
        assert_eq!(s.len(), 1);
        assert_eq!(s.get((1, 0)).unwrap().text, "Only one sentence now.");
        assert_eq!(
            s.pages().len(),
            1,
            "re-supplying must not duplicate the page"
        );
    }

    #[test]
    fn stepping_moves_forward_and_backward_across_pages() {
        // Real words, not initials: `A. B. C.` is one name to the abbreviation
        // rule, so a test built from it would measure the wrong thing.
        let s = stream(&[(1, "One. Two. Three."), (2, "Four. Five.")], 3);
        assert_eq!(s.step((1, 0), 1), Some((1, 1)));
        assert_eq!(s.step((1, 1), 1), Some((1, 2)));
        // Across the page boundary.
        assert_eq!(s.step((1, 2), 1), Some((2, 0)));
        assert_eq!(s.step((2, 0), -1), Some((1, 2)));
        assert_eq!(
            s.step((1, 0), 0),
            Some((1, 0)),
            "stepping by zero is a no-op"
        );
    }

    #[test]
    fn stepping_off_the_end_of_the_window_returns_nothing_rather_than_guessing() {
        // Guessing here would jump the reader to the wrong sentence after a
        // long skip, and it would look exactly right while doing it.
        let s = stream(&[(1, "One. Two.")], 1);
        assert_eq!(s.step((1, 1), 1), None, "there is no page 2 to step into");
        assert_eq!(s.step((1, 0), -1), None, "there is nothing before page 1");
        assert_eq!(s.step((9, 0), 1), None, "a cursor outside the window");
    }

    #[test]
    fn first_and_last_bracket_the_window() {
        let s = stream(&[(4, "One. Two."), (5, "Three.")], 3);
        assert_eq!(s.first(), Some((4, 0)));
        assert_eq!(s.last(), Some((5, 0)));
    }

    // ── The fill plan ────────────────────────────────────────────────────

    #[test]
    fn an_empty_buffer_is_filled_up_to_the_lookahead() {
        let s = stream(&[(1, &page_text(40))], 3);
        let ring = RingBuffer::new();
        let plan = plan_fill(&s, &ring, (1, 0));

        assert!(!plan.is_empty(), "playback would starve with an empty ring");
        assert_eq!(plan[0], (1, 0), "it starts where the reader is");
        assert!(
            plan.windows(2).all(|w| w[1].1 == w[0].1 + 1),
            "and runs in reading order"
        );
    }

    #[test]
    fn a_plan_never_exceeds_the_rings_capacity() {
        // The ring is capped in chunks and the lookahead in milliseconds; the
        // cap has to win, or a page of short sentences allocates audio without
        // bound.
        let s = stream(&[(1, &page_text(200))], 3);
        let ring = RingBuffer::new();
        let plan = plan_fill(&s, &ring, (1, 0));
        assert!(
            plan.len() <= RingBuffer::CAPACITY,
            "a 200-sentence page planned {} chunks",
            plan.len()
        );
    }

    #[test]
    fn a_full_ring_is_not_filled_again() {
        let s = stream(&[(1, &page_text(10))], 3);
        let mut ring = RingBuffer::with_capacity(2);
        ring.push(chunk(1, 0, 24_000));
        ring.push(chunk(1, 1, 24_000));

        assert!(
            plan_fill(&s, &ring, (1, 0)).is_empty(),
            "a ring with no room must not be topped up"
        );
    }

    #[test]
    fn an_already_queued_utterance_is_not_planned_twice() {
        let s = stream(&[(1, &page_text(10))], 3);
        let mut ring = RingBuffer::with_capacity(12);
        ring.push(chunk(1, 0, 24_000));

        let plan = plan_fill(&s, &ring, (1, 0));
        assert!(!plan.contains(&(1, 0)), "sentence 0 is already in the ring");
        assert_eq!(plan.first(), Some(&(1, 1)));
    }

    #[test]
    fn a_long_queued_buffer_needs_nothing_new() {
        // Thirty seconds already resident is the target; synthesising past it
        // would be work nobody asked for.
        let s = stream(&[(1, &page_text(40))], 3);
        let mut ring = RingBuffer::with_capacity(40);
        for index in 0..40u32 {
            ring.push(chunk(1, index, 18_000)); // 750 ms each = 30 s
        }
        assert!(plan_fill(&s, &ring, (1, 0)).is_empty());
    }

    #[test]
    fn the_plan_stops_when_the_window_runs_out() {
        let s = stream(&[(1, "One. Two.")], 3);
        let ring = RingBuffer::new();
        assert_eq!(plan_fill(&s, &ring, (1, 0)).len(), 2, "two exist, so two");
    }

    #[test]
    fn the_plan_uses_the_observed_mean_rather_than_a_fixed_guess() {
        // With no chunks resident the nominal 2 s stands in and the plan stops
        // after 12 (the ring's capacity). With 6 s chunks resident it stops
        // after 5, because five chunks already cover the 30-second lookahead.
        let s = stream(&[(1, &page_text(40))], 3);
        let empty = plan_fill(&s, &RingBuffer::new(), (1, 0));
        assert_eq!(empty.len(), RingBuffer::CAPACITY);

        let mut ring = RingBuffer::with_capacity(40);
        for index in 0..5u32 {
            ring.push(chunk(1, index, 144_000)); // 6 s each = 30 s
        }
        assert!(plan_fill(&s, &ring, (1, 0)).is_empty());
    }
}
