//! Sentence segmentation and the document↔utterance mapping.
//!
//! This module is the whole reason read-aloud lands on the right words, so it is
//! worth stating the rules it obeys before the code.
//!
//! # The offset unit is UTF-16 code units, and it is not negotiable
//!
//! A span says *which characters of the page* an utterance covers. The consumer
//! of that number is the browser's text layer — `Range.setStart(node, offset)`
//! and `String.prototype.slice` — both of which index **UTF-16 code units**.
//! Storing UTF-8 byte offsets would mean a per-document conversion table, would
//! silently disagree with the DOM by one per non-ASCII character, and would put
//! the highlight one glyph off for exactly the documents a reader most wants
//! read aloud. Everything here is therefore measured in UTF-16 code units, with
//! a [`Utf16Table`] translating to byte offsets at the last possible moment so
//! Rust can still slice safely.
//!
//! # A span is a range of characters, never a position on screen
//!
//! The annotation layer learned this the hard way: a mark is a fraction of the
//! page, never a pixel count, because zoom and window size are both
//! multiplications of the same fraction. Text offsets obey the same law by
//! construction — there is no pixel anywhere in this module, so there is nothing
//! a zoom can invalidate.
//!
//! # The mapping is total and invertible
//!
//! [`segment`] partitions a page's text: every non-whitespace character belongs
//! to exactly one segment, segments are non-empty, and they are ordered and
//! non-overlapping. [`Utf16Table::slice`] inverts a span back to its text. The
//! pair is what lets "which word is being spoken right now" be answered from the
//! playhead plus the mapping, instead of re-derived from the page.
//!
//! # Word-level timing is an estimate, and is labelled as one
//!
//! Kokoro 82M emits a waveform, not an alignment. Sentence boundaries are exact;
//! where a word falls *inside* a sentence is not measured, only apportioned by
//! length ([`proportional_word_timings`]). The type that crosses the IPC boundary
//! carries that distinction so no caller can mistake one for the other, and
//! sentence-level spans stay exact either way.

use crate::database::models::{CharSpan, Utterance, WordTiming};
use crate::errors::{AppError, AppResult};

// ── Utf16Table ─────────────────────────────────────────────────────────

/// Byte offset of every UTF-16 code-unit boundary in a string.
///
/// Built once per page rather than per lookup: segmentation touches every
/// character, and a linear rescan per boundary would be quadratic on a
/// full-width page of CJK.
#[derive(Debug, Clone)]
pub struct Utf16Table {
    /// `byte_at[i]` is the byte offset of UTF-16 unit `i`. The final entry is
    /// the string's length, so the table is always one longer than the unit count
    /// and [`Utf16Table::len`] is `byte_at.len() - 1`.
    byte_at: Vec<usize>,
}

impl Utf16Table {
    /// Indexes `text`.
    ///
    /// A character outside the Basic Multilingual Plane occupies two UTF-16
    /// units. Both map to the character's byte offset, because no legal span ever
    /// starts or ends between them — and [`Utf16Table::slice`] refuses a
    /// non-empty span that covers no bytes rather than relying on that.
    pub fn new(text: &str) -> Self {
        let mut byte_at = Vec::with_capacity(text.len() + 1);
        for (byte, ch) in text.char_indices() {
            byte_at.push(byte);
            for _ in 1..ch.len_utf16() {
                byte_at.push(byte);
            }
        }
        byte_at.push(text.len());
        Self { byte_at }
    }

    /// Total UTF-16 code units in the indexed string.
    pub fn len(&self) -> usize {
        self.byte_at.len() - 1
    }

    /// Whether the indexed string is empty.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The UTF-16 offset of a byte offset.
    ///
    /// A byte offset inside a character clamps down to that character's start,
    /// which is the only defensible answer: there is no UTF-16 offset for half a
    /// character.
    pub fn u16_at(&self, byte: usize) -> usize {
        match self.byte_at.binary_search(&byte) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        }
    }

    /// The text a span covers, or `None` if the span falls outside the string or
    /// lands mid-character.
    ///
    /// Returns `None` rather than panicking: spans arrive over IPC, and the
    /// caller's string may be a different revision of the page than the one the
    /// span was measured against.
    pub fn slice<'a>(&self, text: &'a str, span: CharSpan) -> Option<&'a str> {
        let start = *self.byte_at.get(span.start as usize)?;
        let end = *self.byte_at.get(span.end as usize)?;
        // A non-empty span covering no bytes fell inside one character — the two
        // units of an astral symbol, say. Slicing would hand back an empty
        // string and look like a highlight on nothing.
        if end == start && !span.is_empty() {
            return None;
        }
        text.get(start..end)
    }
}

// ── Utterances ─────────────────────────────────────────────────────────

/// One segment of page text, before it is attached to a document and page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Segment {
    pub span: CharSpan,
    pub text: String,
}

/// Segments a page and attributes each segment to a document and page.
///
/// Indexing happens here so a caller cannot attach two utterances the same
/// ordinal, which is what makes the document→utterance mapping a bijection.
pub fn utterances_for_page(document_id: &str, page: i64, text: &str) -> Vec<Utterance> {
    segment(text)
        .into_iter()
        .enumerate()
        .map(|(index, seg)| Utterance {
            document_id: document_id.to_string(),
            page,
            index: index as u32,
            span: seg.span,
            text: seg.text,
        })
        .collect()
}

/// The utterance covering `offset`, if any.
///
/// Binary search over the page's utterances, which [`segment`] guarantees are
/// ordered and non-overlapping. This is the "which sentence is at this point"
/// half of the mapping; the playhead half is an offset derived from elapsed
/// audio time.
pub fn utterance_at_offset(utterances: &[Utterance], offset: u32) -> Option<&Utterance> {
    if utterances.is_empty() {
        return None;
    }
    utterances.iter().find(|u| u.span.contains(offset))
}

// ── Sentence boundaries ────────────────────────────────────────────────

/// Marks that end a sentence in Latin script.
const LATIN_TERMINATORS: &[char] = &['.', '!', '?', '\u{2026}'];

/// Marks that end a sentence in scripts that do not put a space after them.
///
/// Japanese, Chinese and Korean set the mark flush and continue immediately.
/// Treating the ideographic full stop as if it were `.` would demand a following
/// space that never arrives, and every CJK page would come back as one
/// 4,000-character sentence. Tibetan and Devanagari marks behave the same way.
///
/// Written as escapes rather than literals: the file stays pure ASCII at the
/// byte level, which removes a whole class of "works on my machine, not in CI"
/// from a module whose entire subject is multi-byte text.
const TIGHT_TERMINATORS: &[char] = &[
    '\u{3002}', // ideographic full stop
    '\u{ff61}', // halfwidth ideographic full stop
    '\u{ff01}', // fullwidth exclamation mark
    '\u{ff1f}', // fullwidth question mark
    '\u{203c}', // double exclamation mark
    '\u{2047}', // double question mark
    '\u{2048}', // double exclamation mark (alternate)
    '\u{2049}', // exclamation question mark
    '\u{0964}', // devanagari danda
    '\u{0965}', // devanagari double danda
];

/// Closing marks that belong to the sentence they trail.
const CLOSERS: &[char] = &[
    '"', '\'', ')', ']', '}', '\u{bb}', '\u{201d}', '\u{2019}', '\u{203a}', '\u{300d}', '\u{300f}',
    '\u{ff09}', '\u{ff3d}',
];

/// Abbreviations after which a full stop does not end a sentence.
///
/// Compared case-insensitively with internal dots kept and the trailing one
/// stripped, so `U.S.A.` matches `u.s.a` and `E.g.` matches `e.g`.
///
/// This list is a real cost, not a free win: `etc.` and `U.S.A.` at the *end* of
/// a real sentence will not break, and the following sentence is absorbed. The
/// opposite error — a missing entry — splits `Dr. Smith` into "Dr." and "Smith",
/// which is far more audible. Absorbing one extra sentence is the cheaper
/// mistake.
const ABBREVIATIONS: &[&str] = &[
    "mr", "mrs", "ms", "mx", "dr", "prof", "sr", "jr", "st", "rev", "hon", "gen", "col", "capt",
    "lt", "sgt", "maj", "adm", "gov", "sen", "rep", "supt", "insp", "messrs", "bros", "vs", "etc",
    "e.g", "i.e", "cf", "al", "viz", "approx", "est", "ca", "ibid", "op", "cit", "fig", "figs",
    "eq", "eqs", "no", "nos", "vol", "vols", "pp", "p", "ed", "eds", "trans", "ch", "chap", "sec",
    "ref", "refs", "ex", "incl", "resp", "min", "max", "avg", "std", "dept", "univ", "inst",
    "assn", "inc", "ltd", "co", "corp", "mt", "ft", "rd", "jan", "feb", "mar", "apr", "jun", "jul",
    "aug", "sep", "sept", "oct", "nov", "dec", "u.s", "u.k", "u.n", "e.u", "u.s.a", "uk", "us",
    "eu", "phd", "md", "ba", "bsc", "msc", "ma", "dds", "a.m", "p.m", "b.c", "a.d", "d.c",
];

/// Characters treated as a CJK ideograph or kana for word timing.
///
/// Word boundaries in these scripts are not spaces, and a run of kanji is one
/// long "word" as far as whitespace tokenisation is concerned — which would hand
/// the reader a single highlight the width of a paragraph. Treating each
/// ideograph as its own unit is the finest granularity that is still defensible
/// offline; a real morphological segmenter is a later concern.
fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3040..=0x30FF   // hiragana + katakana
        | 0x3400..=0x4DBF // CJK extension A
        | 0x4E00..=0x9FFF // CJK unified ideographs
        | 0xF900..=0xFAFF // compatibility ideographs
        | 0xFF66..=0xFF9F // halfwidth katakana
        | 0xAC00..=0xD7AF // hangul syllables
        | 0x20000..=0x2FA1F // supplementary ideographic planes
    )
}

/// One character of the page, with both of the offsets a caller might hold.
#[derive(Debug, Clone, Copy)]
struct Unit {
    byte: usize,
    ch: char,
    u16: usize,
}

/// A page of text, indexed once.
struct Page {
    units: Vec<Unit>,
    text: String,
}

impl Page {
    fn new(text: &str) -> Self {
        let mut units = Vec::with_capacity(text.len());
        let mut u16_pos = 0usize;
        for (byte, ch) in text.char_indices() {
            units.push(Unit {
                byte,
                ch,
                u16: u16_pos,
            });
            u16_pos += ch.len_utf16();
        }
        Self {
            units,
            text: text.to_string(),
        }
    }

    fn len(&self) -> usize {
        self.units.len()
    }

    fn get(&self, i: usize) -> Unit {
        self.units[i]
    }

    /// The token immediately before `i`, for the abbreviation test.
    ///
    /// Walks back over alphanumerics and internal dots, so `U.S.` yields `U.S`
    /// and `Fig.` yields `Fig`. Empty when the preceding character is anything
    /// else, which is the ordinary case for a full stop after a closing quote.
    fn word_before(&self, i: usize) -> String {
        let mut start = i;
        while start > 0 {
            let ch = self.get(start - 1).ch;
            if ch.is_ascii_alphanumeric() || ch == '.' {
                start -= 1;
            } else {
                break;
            }
        }
        let slice = &self.text[self.get(start).byte..self.get(i).byte];
        let core = slice.trim_end_matches('.');
        if core.is_empty() {
            return String::new();
        }
        core.to_ascii_lowercase()
    }
}

fn is_latin_terminator(ch: char) -> bool {
    LATIN_TERMINATORS.contains(&ch)
}

fn is_tight_terminator(ch: char) -> bool {
    TIGHT_TERMINATORS.contains(&ch)
}

fn is_closer(ch: char) -> bool {
    CLOSERS.contains(&ch)
}

/// Whether the unit at `unit` ends a sentence, and the index of its last
/// character.
///
/// `None` means "this mark is not the end". The returned index is *not*
/// necessarily `unit`'s own index: trailing closing marks and runs of `?!` are
/// absorbed into the sentence they belong to, so `"Stop."` ends after the quote
/// rather than before it.
fn sentence_end_after(page: &Page, unit: usize) -> Option<usize> {
    let ch = page.get(unit).ch;

    if !is_latin_terminator(ch) && !is_tight_terminator(ch) {
        return None;
    }

    // A run of marks resolves at its last one: `Really?!` is one break, and
    // `wait...` must not yield a segment that starts with `..`.
    if let Some(next) = page.units.get(unit + 1) {
        let same_run = is_latin_terminator(next.ch)
            || is_tight_terminator(next.ch)
            || (ch == '.' && next.ch == '.');
        if same_run {
            return None;
        }
    }

    if ch == '.' {
        // A decimal point: `3.14`, `0.5`. Both neighbours are digits, so it is
        // arithmetically impossible for this to be a real sentence end.
        let prev_digit = unit
            .checked_sub(1)
            .and_then(|i| page.units.get(i))
            .is_some_and(|u| u.ch.is_ascii_digit());
        let next_digit = page
            .units
            .get(unit + 1)
            .is_some_and(|u| u.ch.is_ascii_digit());
        if prev_digit && next_digit {
            return None;
        }

        let word = page.word_before(unit);
        if !word.is_empty() && ABBREVIATIONS.contains(&word.as_str()) {
            return None;
        }
        // An initial: `J. R. R. Tolkien` is one name, not three sentences. The
        // ambiguity with a sentence that happens to end in a single capitalised
        // letter is accepted; both readings are rare and this one is the visible
        // one.
        if word.chars().count() == 1 && word.chars().next().is_some_and(char::is_alphabetic) {
            return None;
        }
    }

    // Absorb trailing closing marks: the sentence runs to `End.`, not to `End`.
    let mut end = unit;
    while let Some(next) = page.units.get(end + 1) {
        if is_closer(next.ch) {
            end += 1;
        } else {
            break;
        }
    }

    // Latin marks need whitespace (or the end of the text) after them. Tight
    // marks must not: the next character follows immediately. Demanding a space
    // there is exactly what makes naive segmenters return a whole CJK page as
    // one sentence.
    if !is_tight_terminator(ch) {
        match page.units.get(end + 1) {
            None => {}
            Some(next) if next.ch.is_whitespace() => {}
            Some(_) => return None,
        }
    }

    Some(end)
}

/// Collapses whitespace runs, which is what makes a wrapped line read as one
/// sentence rather than as a pause.
fn collapse_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            pending_space = !out.is_empty();
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.push(ch);
        }
    }
    out
}

/// Splits a page's text into speakable sentences.
///
/// Guarantees, all of them load-bearing for the mapping:
///
/// - every segment is non-empty and carries at least one non-whitespace
///   character;
/// - segments are ordered by `span.start` and never overlap;
/// - together with the whitespace between them, they cover every non-whitespace
///   character of the input;
/// - [`Utf16Table::slice`] on a segment's span yields the characters the segment
///   was built from.
///
/// A **line break is not a boundary.** PDF extraction wraps lines mid-sentence
/// constantly, so treating a newline as punctuation would shred every paragraph
/// into fragments. Newlines are whitespace; only terminal marks end a sentence.
pub fn segment(text: &str) -> Vec<Segment> {
    let page = Page::new(text);
    let mut segments = Vec::new();
    let mut start = 0usize;

    let mut i = 0usize;
    while i < page.len() {
        let Some(end) = sentence_end_after(&page, i) else {
            i += 1;
            continue;
        };
        push_segment(&page, start, end + 1, &mut segments);
        // Skip the whitespace that separated this sentence from the next, so a
        // span starts on the first spoken character rather than on the gap.
        start = end + 1;
        while let Some(next) = page.units.get(start) {
            if next.ch.is_whitespace() {
                start += 1;
            } else {
                break;
            }
        }
        i = start;
    }

    if start < page.len() {
        push_segment(&page, start, page.len(), &mut segments);
    }

    segments
}

fn push_segment(page: &Page, start: usize, end: usize, out: &mut Vec<Segment>) {
    if start >= end || start >= page.len() {
        return;
    }
    let first = page.get(start);
    let last = page.get(end - 1);
    let span = CharSpan::new(first.u16 as u32, (last.u16 + last.ch.len_utf16()) as u32);
    if span.is_empty() {
        return;
    }
    let raw = &page.text[first.byte..(last.byte + last.ch.len_utf8())];
    let spoken = collapse_whitespace(raw);
    if spoken.is_empty() {
        return;
    }
    out.push(Segment { span, text: spoken });
}

// ── Word timing ────────────────────────────────────────────────────────

/// Splits an utterance's text into words, with UTF-16 spans.
///
/// Latin runs are whitespace-delimited; each CJK ideograph or kana is its own
/// word, because those scripts do not separate words with spaces and treating a
/// whole clause as one word would hand the reader a paragraph-wide highlight.
pub fn word_spans(text: &str) -> Vec<CharSpan> {
    let table = Utf16Table::new(text);
    let mut spans: Vec<CharSpan> = Vec::new();

    for (offset, ch) in text.char_indices() {
        if ch.is_whitespace() {
            continue;
        }
        let start = table.u16_at(offset) as u32;
        let end = start + ch.len_utf16() as u32;

        if is_cjk(ch) {
            spans.push(CharSpan::new(start, end));
            continue;
        }
        if let Some(last) = spans.last_mut() {
            // Extend the run we are already inside. Punctuation is kept, so the
            // span still maps exactly onto the text for highlighting.
            if last.end == start {
                last.end = end;
                continue;
            }
        }
        spans.push(CharSpan::new(start, end));
    }

    spans
}

/// How much speaking time each word is assumed to take, in arbitrary units.
///
/// Alphabetic characters count; punctuation does not, because `"` and `,` take
/// no longer to say than each other. Ideographs count one each, which is close
/// to one syllable each and the best available without a lexicon.
///
/// One pass over the text, matching each character to the span that contains it.
/// Recomputing each word's weight by rescanning would be quadratic, and a single
/// pathological 4,000-character "sentence" — a table of figures, say — would
/// then cost sixteen million comparisons for one chunk.
fn speech_weights(text: &str, spans: &[CharSpan]) -> Vec<u64> {
    let mut weights = vec![0u64; spans.len()];
    let mut word = 0usize;
    let mut u16_pos = 0u32;

    for ch in text.chars() {
        let start = u16_pos;
        let end = start + ch.len_utf16() as u32;
        while word < spans.len() && spans[word].end <= start {
            word += 1;
        }
        if word < spans.len()
            && start >= spans[word].start
            && end <= spans[word].end
            && (ch.is_alphabetic() || is_cjk(ch))
        {
            weights[word] += 1;
        }
        u16_pos = end;
    }

    // A word made entirely of punctuation still has to take some time, or every
    // such word would be allotted zero milliseconds and never highlight.
    weights.iter_mut().for_each(|w| *w = (*w).max(1));
    weights
}

/// Apportions a chunk's duration across its words.
///
/// **This is an estimate, and the caller labels it as one.** Kokoro 82M returns
/// audio, not alignments; nothing offline measures where inside a sentence a word
/// falls. So the chunk's duration is divided in proportion to each word's length.
///
/// Properties the arithmetic guarantees, and which the tests pin:
///
/// - the first word starts at 0 and the last ends exactly at `duration_ms`;
/// - the words tile the duration with no gap and no overlap;
/// - every whole millisecond is accounted for, because the arithmetic is integer
///   and cumulative rather than floating-point per word.
pub fn proportional_word_timings(text: &str, duration_ms: u64) -> Vec<WordTiming> {
    let spans = word_spans(text);
    if spans.is_empty() || duration_ms == 0 {
        return Vec::new();
    }

    let weights = speech_weights(text, &spans);
    let total: u64 = weights.iter().sum();
    debug_assert!(total > 0, "every word weighs at least one unit");

    let mut timings = Vec::with_capacity(spans.len());
    let mut cumulative = 0u64;
    for (span, weight) in spans.iter().zip(weights.iter()) {
        let start = (duration_ms * cumulative / total) as u32;
        cumulative += weight;
        let end = (duration_ms * cumulative / total) as u32;
        timings.push(WordTiming {
            span: *span,
            start_ms: start,
            end_ms: end,
        });
    }
    timings
}

/// The word being spoken at `elapsed_ms`, or `None` past the end of the chunk.
///
/// This is the leaf of the whole mapping: playhead → chunk → utterance → word →
/// page offset. Each hop is a lookup, not a re-derivation.
pub fn word_at(timings: &[WordTiming], elapsed_ms: u32) -> Option<usize> {
    timings
        .iter()
        .position(|t| elapsed_ms >= t.start_ms && elapsed_ms < t.end_ms)
}

/// Re-anchors a word's span from the utterance onto the page.
pub fn page_span_of_word(utterance_span: CharSpan, word_span: CharSpan) -> CharSpan {
    CharSpan::new(
        utterance_span.start.saturating_add(word_span.start),
        utterance_span.start.saturating_add(word_span.end),
    )
}

/// Reads the text a span covers, failing loudly when the span does not fit.
///
/// Used by the IPC layer to re-derive an utterance's own text from the page it
/// claims to come from. A span that does not fit means the caller's page text and
/// the stored mapping have diverged, and silently returning the wrong words is
/// worse than refusing.
pub fn locate(text: &str, span: CharSpan) -> AppResult<String> {
    let table = Utf16Table::new(text);
    table.slice(text, span).map(str::to_string).ok_or_else(|| {
        AppError::InvalidArgument(format!(
            "span {}..{} does not fit a page of {} UTF-16 units",
            span.start,
            span.end,
            table.len()
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(text: &str) -> Vec<(u32, u32)> {
        segment(text)
            .into_iter()
            .map(|s| (s.span.start, s.span.end))
            .collect()
    }

    fn texts(text: &str) -> Vec<String> {
        segment(text).into_iter().map(|s| s.text).collect()
    }

    // ── The basic contract ───────────────────────────────────────────────

    #[test]
    fn a_sentence_ends_at_the_full_stop() {
        assert_eq!(
            texts("The cat sat. The dog ran."),
            vec!["The cat sat.", "The dog ran."]
        );
    }

    #[test]
    fn every_segment_covers_exactly_the_characters_it_was_built_from() {
        // The invertibility half of the contract. If this fails, the highlight
        // lands on different words than the voice reads — which looks exactly
        // like a correct highlight.
        let text = "Dr. Smith paid $3.50 for it. Then he left!";
        let table = Utf16Table::new(text);
        for seg in segment(text) {
            let raw = table.slice(text, seg.span).unwrap();
            assert_eq!(collapse_whitespace(raw), seg.text, "round trip failed");
        }
    }

    #[test]
    fn segments_are_ordered_and_never_overlap() {
        let found = spans("One. Two. Three. Four. Five.");
        for pair in found.windows(2) {
            assert!(
                pair[0].1 <= pair[1].0,
                "segments {pair:?} overlap or are out of order"
            );
        }
    }

    #[test]
    fn segments_are_non_empty_and_cover_every_word() {
        let text = "Alpha beta gamma. Delta epsilon.";
        let table = Utf16Table::new(text);
        let covered: usize = segment(text)
            .iter()
            .map(|s| {
                table
                    .slice(text, s.span)
                    .unwrap()
                    .split_whitespace()
                    .count()
            })
            .sum();
        assert_eq!(covered, 5, "no word may fall between two segments");
    }

    #[test]
    fn empty_and_whitespace_input_produce_nothing() {
        assert!(segment("").is_empty());
        assert!(segment("   \n\t  ").is_empty());
    }

    // ── Abbreviations, decimals, initials ────────────────────────────────

    #[test]
    fn an_abbreviation_does_not_end_a_sentence() {
        assert_eq!(texts("Dr. Smith arrived."), vec!["Dr. Smith arrived."]);
        assert_eq!(
            texts("See Fig. 3 for the proof."),
            vec!["See Fig. 3 for the proof."]
        );
        assert_eq!(texts("et al. disagree."), vec!["et al. disagree."]);
    }

    #[test]
    fn an_abbreviation_is_matched_case_insensitively() {
        assert_eq!(texts("DR. Who left?"), vec!["DR. Who left?"]);
    }

    #[test]
    fn a_decimal_point_is_not_a_sentence_end() {
        assert_eq!(
            texts("It cost 3.14 dollars. He paid."),
            vec!["It cost 3.14 dollars.", "He paid."]
        );
        // A number that ends a sentence still breaks: the decimal test needs a
        // digit on *both* sides of the point.
        assert_eq!(
            texts("He scored 9. Then he left."),
            vec!["He scored 9.", "Then he left."]
        );
    }

    #[test]
    fn initials_are_one_name() {
        assert_eq!(
            texts("J. R. R. Tolkien wrote it."),
            vec!["J. R. R. Tolkien wrote it."]
        );
    }

    #[test]
    fn a_dotted_acronym_is_not_three_sentences() {
        assert_eq!(
            texts("The U.S. economy grew."),
            vec!["The U.S. economy grew."]
        );
        assert_eq!(
            texts("It happened in the U.S.A."),
            vec!["It happened in the U.S.A."]
        );
    }

    #[test]
    fn an_ellipsis_breaks_once_not_three_times() {
        assert_eq!(
            texts("Wait... what happened?"),
            vec!["Wait...", "what happened?"]
        );
    }

    #[test]
    fn a_run_of_marks_breaks_once() {
        assert_eq!(texts("Really?! Yes."), vec!["Really?!", "Yes."]);
    }

    // ── Line breaks ──────────────────────────────────────────────────────

    #[test]
    fn a_wrapped_line_is_one_sentence() {
        // The single most common failure for a naive splitter: PDF extraction
        // wraps at the column edge, mid-sentence, on every paragraph.
        let text = "The results of the experiment\nwere surprising.\nWe repeated it.";
        assert_eq!(
            texts(text),
            vec![
                "The results of the experiment were surprising.",
                "We repeated it."
            ]
        );
    }

    // ── Closing marks and CJK ────────────────────────────────────────────

    #[test]
    fn a_closing_quote_stays_with_its_sentence() {
        assert_eq!(
            texts("He said \"Stop.\" Then he left."),
            vec!["He said \"Stop.\"", "Then he left."]
        );
    }

    #[test]
    fn latin_text_still_needs_a_space_after_its_full_stop() {
        // `Wait.Stop.` has no space, so the full stop is mid-word glue rather
        // than a sentence end. Requiring the whitespace is what keeps a version
        // number or an initialism from splitting the line.
        assert_eq!(texts("Wait.Stop."), vec!["Wait.Stop."]);
    }

    #[test]
    fn cjk_punctuation_ends_a_sentence_without_a_following_space() {
        // Japanese: "This is a book. This is the next sentence."
        let text = "\u{3053}\u{308c}\u{306f}\u{672c}\u{3067}\u{3059}\u{3002}\u{6b21}\u{306e}\u{6587}\u{3067}\u{3059}\u{3002}";
        assert_eq!(texts(text).len(), 2);
        assert!(texts(text)[0].ends_with('\u{3002}'));
        assert!(texts(text)[1].ends_with('\u{3002}'));
    }

    #[test]
    fn a_fullwidth_question_mark_ends_a_sentence() {
        let text = "\u{672c}\u{5f53}\u{3067}\u{3059}\u{304b}\u{ff1f}\u{305d}\u{3046}\u{3067}\u{3059}\u{3002}";
        assert_eq!(texts(text).len(), 2);
    }

    #[test]
    fn an_ideographic_comma_is_not_a_sentence_end() {
        // Tokyo, Osaka, Nagoya: the comma is a comma, not a full stop.
        let text = "\u{6771}\u{4eac}\u{3001}\u{5927}\u{962a}\u{3001}\u{540d}\u{53e4}\u{5c4b}\u{306b}\u{884c}\u{304d}\u{307e}\u{3057}\u{305f}\u{3002}";
        assert_eq!(texts(text).len(), 1);
    }

    // ── The UTF-16 decision ──────────────────────────────────────────────

    #[test]
    fn spans_are_utf16_units_not_bytes() {
        // "e-acute" is 2 bytes and 1 UTF-16 unit; the emoji is 4 bytes and 2
        // units. If the offset unit were bytes, the second segment would start
        // at 6 rather than 3 and the highlight would land two characters late.
        let text = "\u{e9}. \u{1f600}!";
        assert_eq!(spans(text), vec![(0, 2), (3, 6)]);

        let table = Utf16Table::new(text);
        assert_eq!(table.len(), 6);
        assert_eq!(table.slice(text, CharSpan::new(0, 2)), Some("\u{e9}."));
        assert_eq!(table.slice(text, CharSpan::new(3, 6)), Some("\u{1f600}!"));
    }

    #[test]
    fn a_span_that_does_not_fit_the_page_is_refused_rather_than_panicking() {
        let text = "short";
        assert_eq!(
            Utf16Table::new(text).slice(text, CharSpan::new(0, 99)),
            None
        );
        // Inside the two units of one astral character: a non-empty span that
        // covers no bytes is a highlight on nothing.
        assert_eq!(
            Utf16Table::new("\u{1f600}x").slice("\u{1f600}x", CharSpan::new(0, 1)),
            None
        );
        assert!(locate(text, CharSpan::new(0, 99)).is_err());
    }

    #[test]
    fn locate_returns_exactly_the_segment_text() {
        let text = "One. Two. Three.";
        for seg in segment(text) {
            assert_eq!(&locate(text, seg.span).unwrap(), &seg.text);
        }
    }

    // ── Utterance indexing ───────────────────────────────────────────────

    #[test]
    fn utterances_are_indexed_in_reading_order_from_zero() {
        let found = utterances_for_page("doc-1", 12, "Alpha. Beta. Gamma.");
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].index, 0);
        assert_eq!(found[0].page, 12);
        assert_eq!(found[0].document_id, "doc-1");
        assert_eq!(found[2].text, "Gamma.");
    }

    #[test]
    fn an_offset_resolves_to_the_utterance_covering_it() {
        let text = "Alpha. Beta. Gamma.";
        let found = utterances_for_page("d", 1, text);
        let beta = found[1].span.start;

        assert_eq!(utterance_at_offset(&found, beta).unwrap().text, "Beta.");
        assert_eq!(
            utterance_at_offset(&found, beta + 2).unwrap().text,
            "Beta.",
            "an offset inside the word still resolves to its sentence"
        );
        assert!(utterance_at_offset(&found, text.len() as u32 + 50).is_none());
        assert!(utterance_at_offset(&[], 0).is_none());
    }

    // ── Word timing ──────────────────────────────────────────────────────

    #[test]
    fn words_tile_the_chunk_duration_with_no_gap() {
        let text = "The quick brown fox jumps over the lazy dog.";
        let timings = proportional_word_timings(text, 10_000);

        assert_eq!(timings.len(), 9);
        assert_eq!(timings[0].start_ms, 0);
        assert_eq!(
            timings.last().unwrap().end_ms,
            10_000,
            "the last word must finish exactly at the end of the chunk"
        );
        for pair in timings.windows(2) {
            assert_eq!(
                pair[0].end_ms, pair[1].start_ms,
                "words must be contiguous, not gapped"
            );
        }
        let total: u32 = timings.iter().map(|t| t.duration_ms()).sum();
        assert_eq!(total, 10_000, "every millisecond is accounted for");
    }

    #[test]
    fn a_longer_word_is_given_more_time() {
        let timings = proportional_word_timings("a extraordinarily", 10_000);
        assert!(
            timings[1].duration_ms() > timings[0].duration_ms(),
            "length-proportional allocation is the whole claim"
        );
    }

    #[test]
    fn punctuation_does_not_earn_speaking_time() {
        let with = proportional_word_timings("hello,", 10_000);
        let without = proportional_word_timings("hello", 10_000);
        assert_eq!(
            with[0].duration_ms(),
            without[0].duration_ms(),
            "a comma takes no longer to say than a letter"
        );
    }

    #[test]
    fn word_spans_point_at_the_real_characters() {
        let text = "Read aloud, please.";
        let spans = word_spans(text);
        assert_eq!(spans.len(), 3);
        let table = Utf16Table::new(text);
        assert_eq!(table.slice(text, spans[0]), Some("Read"));
        assert_eq!(table.slice(text, spans[1]), Some("aloud,"));
        assert_eq!(table.slice(text, spans[2]), Some("please."));
    }

    #[test]
    fn cjk_characters_are_one_word_each() {
        // Chinese does not separate words with spaces. Whitespace tokenisation
        // would return the whole clause as a single word and highlight a
        // paragraph.
        let text = "\u{672c}\u{3092}\u{8aad}\u{3080}";
        let spans = word_spans(text);
        assert_eq!(spans.len(), 4);
        let table = Utf16Table::new(text);
        assert_eq!(table.slice(text, spans[0]), Some("\u{672c}"));
        assert_eq!(table.slice(text, spans[3]), Some("\u{3080}"));
    }

    #[test]
    fn empty_text_yields_no_word_timings() {
        assert!(proportional_word_timings("", 1_000).is_empty());
        assert!(proportional_word_timings("   ", 1_000).is_empty());
        assert!(proportional_word_timings("hello", 0).is_empty());
    }

    #[test]
    fn the_playhead_resolves_to_the_word_being_spoken() {
        // Weights are letter counts: one(3) two(3) three(5) four(4) = 15 of
        // 4,000 ms, so "one" holds 0 to 800 and "two" 800 to 1600.
        let timings = proportional_word_timings("one two three four", 4_000);
        assert_eq!(word_at(&timings, 0), Some(0));
        assert_eq!(word_at(&timings, 1_500), Some(1));
        assert_eq!(word_at(&timings, 2_500), Some(2));
        assert_eq!(word_at(&timings, 4_000), None, "past the end is not a word");
        assert_eq!(word_at(&[], 0), None);
    }

    #[test]
    fn a_word_span_re_anchors_from_the_utterance_onto_the_page() {
        // "Beta." sits at page offsets 7..12 in "Alpha. Beta." — offset 6 is the
        // space the segmenter skips.
        let utterance = CharSpan::new(7, 12);
        let words = word_spans("Beta.");
        assert_eq!(words.len(), 1);

        let on_page = page_span_of_word(utterance, words[0]);
        assert_eq!((on_page.start, on_page.end), (7, 12));
        assert_eq!(
            Utf16Table::new("Alpha. Beta.").slice("Alpha. Beta.", on_page),
            Some("Beta.")
        );
    }

    #[test]
    fn a_re_anchored_span_cannot_underflow_the_page() {
        // A malformed utterance span of 0..0 must not produce a negative offset
        // that wraps to a four-billion-character highlight.
        let on_page = page_span_of_word(CharSpan::new(0, 0), CharSpan::new(3, 8));
        assert_eq!((on_page.start, on_page.end), (3, 8));
    }
}
