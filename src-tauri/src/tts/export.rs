//! Writing the narration out as a file (features 321–331).
//!
//! # An export is a plan, not a file
//!
//! The reader chooses a format, a quality, whether to keep the chapter
//! markers, and where the file goes. That choice is a [`ExportPlan`], and it
//! is complete before a single sample is synthesised — so the panel can show
//! the reader exactly what is going to happen, and a plan that cannot be
//! honoured is refused before the work starts rather than after an hour of
//! synthesis.
//!
//! # The WAV is written here; MP3 and M4B need an encoder
//!
//! A WAV is a header and the samples, and this crate can write one without a
//! dependency. An MP3 and an M4B are compressed, and compressing them is a
//! codec rather than a container format. `ffmpeg` is the tool that is already
//! on the machines this app runs on, and it is invoked as a subprocess with
//! the output path in the **argument list** — never in a shell string, because
//! the output path is the reader's own text and a path can contain anything.
//!
//! When `ffmpeg` is not installed, that is an *outcome*, not an error:
//! [`ExportResult::Unavailable`] names what is missing, and the reader is told
//! that a WAV is still available. The WAV never needs an encoder, so read-aloud
//! is never blocked by a missing tool.
//!
//! # The chapter markers come from the document's own outline
//!
//! A chapter is a range of pages, not a time. The times only exist once the
//! audio has been made, so the outline decides *which* chapters there are and
//! the synthesised audio decides *when* they start.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::tts::engine::AudioBuffer;

// ── The plan ────────────────────────────────────────────────────────────

/// The file format the reader asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    /// Uncompressed PCM in a RIFF container. Always available.
    Wav,
    /// MPEG-1 audio layer III. Needs an encoder.
    Mp3,
    /// An MPEG-4 audio book. Needs an encoder.
    M4b,
}

impl ExportFormat {
    /// The file extension, without the dot.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
            Self::M4b => "m4b",
        }
    }

    /// The wire form, for messages that need the string outside Rust.
    pub fn as_str(self) -> &'static str {
        self.extension()
    }

    /// Reads a format from the wire, refusing anything outside the closed set.
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "wav" => Some(Self::Wav),
            "mp3" => Some(Self::Mp3),
            "m4b" => Some(Self::M4b),
            _ => None,
        }
    }

    /// Whether this format needs an external encoder.
    pub fn needs_encoder(self) -> bool {
        !matches!(self, Self::Wav)
    }
}

/// How good the compressed file should be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportQuality {
    /// Small and rough: a book to read on a phone with no signal.
    Low,
    /// The default: good enough for a car journey.
    Standard,
    /// Large and clean: an audiobook to keep.
    High,
}

impl ExportQuality {
    /// The MP3 bitrate.
    pub fn mp3_bitrate(self) -> &'static str {
        match self {
            Self::Low => "96k",
            Self::Standard => "192k",
            Self::High => "320k",
        }
    }

    /// The AAC bitrate, which is what an M4B carries.
    pub fn aac_bitrate(self) -> &'static str {
        match self {
            Self::Low => "64k",
            Self::Standard => "128k",
            Self::High => "192k",
        }
    }

    /// The wire form, for messages that need the string outside Rust.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Standard => "standard",
            Self::High => "high",
        }
    }

    /// Reads a quality from the wire, refusing anything outside the closed set.
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "low" => Some(Self::Low),
            "standard" => Some(Self::Standard),
            "high" => Some(Self::High),
            _ => None,
        }
    }
}

/// A chapter: a range of the document, not a time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterRange {
    /// The chapter's name, from the document's own outline.
    pub title: String,
    /// First page of the chapter, 1-based.
    pub start_page: i64,
    /// Last page of the chapter, inclusive.
    pub end_page: i64,
}

impl ChapterRange {
    /// A chapter covering a range of pages.
    pub fn new(title: impl Into<String>, start_page: i64, end_page: i64) -> Self {
        Self {
            title: title.into(),
            start_page,
            end_page,
        }
    }

    /// Whether a page falls inside this chapter.
    pub fn contains(&self, page: i64) -> bool {
        (self.start_page..=self.end_page).contains(&page)
    }
}

/// What the reader asked for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportPlan {
    /// The file format.
    pub format: ExportFormat,
    /// The chapters to mark. Empty means "the whole document".
    pub chapters: Vec<ChapterRange>,
    /// A cover image to embed, if the reader chose one.
    pub cover_path: Option<String>,
    /// The quality of the compressed file.
    pub quality: ExportQuality,
}

impl ExportPlan {
    /// A plan for one format, with everything else at its default.
    pub fn new(format: ExportFormat) -> Self {
        Self {
            format,
            chapters: Vec::new(),
            cover_path: None,
            quality: ExportQuality::Standard,
        }
    }
}

/// How an export ended.
///
/// A union rather than a nullable result: "the file is not there and here is
/// why" is a different thing from "the file is there", and a nullable
/// `Option<ExportResult>` would let the caller treat a missing encoder as a
/// missing file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExportResult {
    /// The file was written.
    Written {
        /// Where it is.
        path: String,
        /// How big it is, in bytes.
        bytes: u64,
        /// How many chapter markers it carries.
        chapters: usize,
    },
    /// The export could not be done on this machine.
    Unavailable {
        /// What is missing, in words the reader can act on.
        reason: String,
    },
}

impl ExportResult {
    /// The result of an export that could not be done.
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self::Unavailable {
            reason: reason.into(),
        }
    }

    /// Whether the file was written.
    pub fn is_written(&self) -> bool {
        matches!(self, Self::Written { .. })
    }
}

/// A chapter's place in the audio.
///
/// The identity of a chapter is its page range; a marker is its place in the
/// finished audio, which only exists once the audio does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChapterMarker {
    /// The chapter's name.
    pub title: String,
    /// Where the chapter starts, in milliseconds from the beginning.
    pub start_ms: u64,
    /// Where it ends.
    pub end_ms: u64,
    /// First page of the chapter.
    pub start_page: i64,
    /// Last page of the chapter.
    pub end_page: i64,
}

/// How far an export has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportState {
    /// Waiting to be run.
    Queued,
    /// Being written now.
    Running,
    /// Finished.
    Done,
    /// Stopped by a failure.
    Failed,
}

/// One entry in the export queue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportJob {
    /// Stable identifier.
    pub id: String,
    /// The document being exported.
    pub document_id: String,
    /// Its title, so the queue can be read without a lookup.
    pub document_title: String,
    /// The format asked for.
    pub format: ExportFormat,
    /// Where the file goes.
    pub output_path: String,
    /// How far it has got.
    pub state: ExportState,
    /// Why it failed, when it did.
    pub error: Option<String>,
    /// When it was queued.
    pub created_at: String,
}

// ── The WAV ─────────────────────────────────────────────────────────────

/// The bytes of a WAV file holding `audio`.
///
/// The four-chunk RIFF layout: `RIFF`, `WAVE`, `fmt ` and `data`. The same
/// shape `examples/kokoro_speak.rs` writes, because that file is the proof
/// that the audio this app makes is playable — and a second, subtly different
/// header format would mean the proof no longer covered the product.
pub fn wav_bytes(audio: &AudioBuffer) -> Vec<u8> {
    let samples = &audio.samples;
    let channels = audio.channels;
    let rate = audio.sample_rate;
    let bytes = u32::try_from(samples.len() * 2).unwrap_or(u32::MAX);
    let header = 44u32;

    let mut out = Vec::with_capacity((header as usize) + (bytes as usize));
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36u32.saturating_add(bytes)).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * u32::from(channels) * 2).to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&bytes.to_le_bytes());
    for sample in samples {
        out.extend_from_slice(&sample.to_le_bytes());
    }
    out
}

/// Writes `audio` to `path` as a WAV, returning how many bytes were written.
pub fn write_wav(path: &Path, audio: &AudioBuffer) -> AppResult<u64> {
    let bytes = wav_bytes(audio);
    std::fs::write(path, &bytes)?;
    Ok(bytes.len() as u64)
}

// ── Finding the encoder ─────────────────────────────────────────────────

/// The name of the encoder this module looks for.
pub const FFMPEG_EXECUTABLE: &str = "ffmpeg";

/// The reason a reader is given when the encoder is missing.
pub fn missing_ffmpeg_reason() -> String {
    format!(
        "{FFMPEG_EXECUTABLE} was not found on this machine, so the compressed formats are not \
         available. A WAV export works without it."
    )
}

/// Looks for `ffmpeg` in the directories named by `path_var`.
///
/// Takes the search path as an argument rather than reading the environment, so
/// the "it is not installed" branch can be exercised without a machine that
/// genuinely has no `ffmpeg` on it. That branch is a first-class outcome and
/// it has its own test.
pub fn find_ffmpeg_in(path_var: Option<&OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    let raw = path_var.to_str()?;
    for directory in raw.split(if cfg!(windows) { ';' } else { ':' }) {
        if directory.is_empty() {
            continue;
        }
        let base = Path::new(directory);
        for name in ffmpeg_candidates() {
            let candidate = base.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// The file names `ffmpeg` may have on this platform.
///
/// On Windows only a real executable can be run without a shell, so a `.cmd`
/// shim is not accepted: running it would need `cmd /c`, which is exactly the
/// shell this module refuses to use.
fn ffmpeg_candidates() -> Vec<&'static str> {
    if cfg!(windows) {
        vec!["ffmpeg.exe", "ffmpeg"]
    } else {
        vec!["ffmpeg"]
    }
}

/// Looks for `ffmpeg` on the machine's `PATH`.
pub fn find_ffmpeg() -> Option<PathBuf> {
    find_ffmpeg_in(std::env::var_os("PATH").as_deref())
}

// ── The encoder's arguments ─────────────────────────────────────────────

/// The arguments for the encoder, in order.
///
/// Built as a list and never as a string, because the output path is the
/// reader's own text: a path with a space, a quote or an ampersand in it must
/// arrive at the encoder as one argument, and a shell would reinterpret it.
pub fn ffmpeg_arguments(
    format: ExportFormat,
    quality: ExportQuality,
    wav: &Path,
    output: &Path,
    cover: Option<&Path>,
    metadata: Option<&Path>,
) -> Vec<std::ffi::OsString> {
    let mut args: Vec<OsString> = Vec::new();

    // Overwrite without asking: the reader chose this path, and a prompt in a
    // subprocess nobody is watching is a hang.
    args.push(OsString::from("-y"));
    args.push(OsString::from("-i"));
    args.push(wav.as_os_str().to_os_string());

    // The chapter table is input 1 when there is one, and the cover is after
    // it, so the indices below are stable.
    let metadata_index = if metadata.is_some() { 1 } else { 0 };
    if let Some(path) = metadata {
        args.push(OsString::from("-i"));
        args.push(path.as_os_str().to_os_string());
    }
    let cover_index = metadata_index + if cover.is_some() { 1 } else { 0 };
    if let Some(path) = cover {
        args.push(OsString::from("-i"));
        args.push(path.as_os_str().to_os_string());
    }

    match format {
        ExportFormat::Wav => {
            // ffmpeg can write a WAV, but this crate can too, and the crate's
            // own writer is the one the verification record covers.
            args.push(OsString::from("-c:a"));
            args.push(OsString::from("pcm_s16le"));
        }
        ExportFormat::Mp3 => {
            args.push(OsString::from("-c:a"));
            args.push(OsString::from("libmp3lame"));
            args.push(OsString::from("-b:a"));
            args.push(OsString::from(quality.mp3_bitrate()));
        }
        ExportFormat::M4b => {
            args.push(OsString::from("-c:a"));
            args.push(OsString::from("aac"));
            args.push(OsString::from("-b:a"));
            args.push(OsString::from(quality.aac_bitrate()));
            args.push(OsString::from("-movflags"));
            args.push(OsString::from("+faststart"));
        }
    }

    if format == ExportFormat::M4b {
        if metadata.is_some() {
            args.push(OsString::from("-map_metadata"));
            args.push(OsString::from(metadata_index.to_string()));
            args.push(OsString::from("-map_chapters"));
            args.push(OsString::from(metadata_index.to_string()));
        }
        if cover.is_some() {
            args.push(OsString::from("-map"));
            args.push(OsString::from("0:a"));
            args.push(OsString::from("-map"));
            args.push(OsString::from(format!("{cover_index}:v")));
            args.push(OsString::from("-c:v"));
            args.push(OsString::from("copy"));
            args.push(OsString::from("-disposition:v:0"));
            args.push(OsString::from("attached_pic"));
        }
    }

    args.push(output.as_os_str().to_os_string());
    args
}

/// Runs the encoder with `args`.
///
/// The executable and its arguments are passed separately, so nothing in them
/// is ever interpreted by a shell.
pub fn run_ffmpeg(ffmpeg: &Path, args: &[std::ffi::OsString]) -> AppResult<()> {
    let output = std::process::Command::new(ffmpeg)
        .args(args)
        .output()
        .map_err(|e| {
            AppError::Export(format!(
                "{} could not be run: {e}. The compressed formats need FFmpeg installed.",
                ffmpeg.display()
            ))
        })?;

    if output.status.success() {
        return Ok(());
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail = stderr.lines().last().unwrap_or("no further detail").trim();
    Err(AppError::Export(format!(
        "{} failed: {detail}",
        ffmpeg.display()
    )))
}

// ── The chapter table ───────────────────────────────────────────────────

/// The chapter table in the format FFmpeg's metadata input reads.
///
/// The file is `;FFMETADATA1` followed by one `[CHAPTER]` block per chapter,
/// each with a time base of a millisecond and the chapter's start, its end and
/// its title. The times are milliseconds because that is the finest unit the
/// container keeps, and a chapter boundary the reader cannot hear is not a
/// chapter boundary.
pub fn export_chapter_markers(plan: &ExportPlan, chapters: &[ChapterMarker]) -> AppResult<String> {
    if plan.format != ExportFormat::M4b {
        return Err(AppError::InvalidArgument(format!(
            "only an M4B carries a chapter table; a {} does not",
            plan.format.as_str()
        )));
    }

    let mut out = String::from(";FFMETADATA1\n");
    for chapter in chapters {
        if chapter.end_ms < chapter.start_ms {
            return Err(AppError::InvalidArgument(format!(
                "the chapter {:?} ends before it starts",
                chapter.title
            )));
        }
        out.push_str("[CHAPTER]\n");
        out.push_str("TIMEBASE=1/1000\n");
        out.push_str(&format!("START={}\n", chapter.start_ms));
        out.push_str(&format!("END={}\n", chapter.end_ms));
        out.push_str(&format!("title={}\n", escape_metadata(&chapter.title)));
    }
    Ok(out)
}

/// Escapes the characters FFmpeg's metadata format treats specially.
fn escape_metadata(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '=' | ';' | '#' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            '\n' | '\r' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

/// Turns the document's outline into chapter ranges.
///
/// The *shallowest* entries in the outline are the chapters: a book's outline
/// is usually "Part One", "Chapter 1", "Section 1.1", and only the first of
/// those is a chapter a reader would put a bookmark on. A document whose
/// outline has only one level still gets chapters, because the shallowest
/// level it has is the chapter level.
///
/// A document with no outline at all gets one range covering the whole
/// document, so an M4B always has at least one chapter rather than an empty
/// table that some players show as a broken file.
pub fn chapter_ranges_from_outline(
    entries: &[crate::services::pdf::OutlineEntry],
    page_count: u32,
    fallback_title: &str,
) -> Vec<ChapterRange> {
    if entries.is_empty() {
        let last = i64::from(page_count.max(1));
        return vec![ChapterRange::new(fallback_title, 1, last)];
    }

    let shallowest = entries.iter().map(|e| e.level).min().unwrap_or(0);
    let mut starts: Vec<(String, i64)> = entries
        .iter()
        .filter(|e| e.level == shallowest)
        .map(|e| (e.title.clone(), i64::from(e.page_number.max(1))))
        .collect();
    starts.sort_by_key(|(_, page)| *page);
    starts.dedup_by_key(|(_, page)| *page);

    let last_page = i64::from(page_count.max(1));
    let mut ranges: Vec<ChapterRange> = Vec::with_capacity(starts.len() + 1);

    // The pages before the first chapter are the front matter, and they are
    // part of the book. A chapter list that starts at page 9 and ends at page
    // 40 would silently drop the first eight pages of the narration.
    if let Some((_, first_start)) = starts.first() {
        if *first_start > 1 {
            ranges.push(ChapterRange::new("Front matter", 1, first_start - 1));
        }
    }

    for (index, (title, start)) in starts.iter().enumerate() {
        let end = match starts.get(index + 1) {
            Some((_, next_start)) => (*next_start - 1).max(*start),
            None => last_page.max(*start),
        };
        ranges.push(ChapterRange::new(title.clone(), *start, end));
    }
    ranges
}

/// The page text of every page, in order.
///
/// One page failing does not fail the export: a page with an embedded font
/// this build cannot decode contributes nothing, and the rest of the book is
/// still worth hearing.
pub fn page_texts(source: &Path) -> AppResult<Vec<String>> {
    let document = lopdf::Document::load(source)
        .map_err(|e| AppError::Pdf(format!("could not read {}: {e}", source.display())))?;
    let mut pages: Vec<u32> = document.get_pages().keys().copied().collect();
    pages.sort_unstable();

    let mut out = Vec::with_capacity(pages.len());
    for page in pages {
        let text = document
            .extract_text(std::slice::from_ref(&page))
            .unwrap_or_default();
        out.push(text);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::pdf::OutlineEntry;

    fn entry(title: &str, page: u32, level: u32) -> OutlineEntry {
        OutlineEntry {
            title: title.into(),
            page_number: page,
            level,
        }
    }

    // ── The WAV ─────────────────────────────────────────────────────────

    #[test]
    fn a_wav_carries_the_four_riff_chunks() {
        let audio = AudioBuffer::mono(24_000, vec![0, 1, -1, 2]).unwrap();
        let bytes = wav_bytes(&audio);

        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(&bytes[12..16], b"fmt ");
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(
            bytes.len(),
            44 + 8,
            "a header and four samples of two bytes each"
        );
    }

    #[test]
    fn a_wav_states_its_own_shape() {
        let audio = AudioBuffer::mono(24_000, vec![0; 24_000]).unwrap();
        let bytes = wav_bytes(&audio);

        let sample_rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
        let bits = u16::from_le_bytes([bytes[34], bytes[35]]);

        assert_eq!(sample_rate, 24_000);
        assert_eq!(channels, 1);
        assert_eq!(bits, 16);
    }

    #[test]
    fn a_wav_is_written_to_disk_with_its_length() {
        let dir = std::env::temp_dir().join("papyrus-export-wav");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.wav");

        let audio = AudioBuffer::mono(24_000, vec![0; 1_000]).unwrap();
        let written = write_wav(&path, &audio).unwrap();

        assert_eq!(written, (44 + 2_000) as u64);
        assert_eq!(std::fs::metadata(&path).unwrap().len(), written);

        let _ = std::fs::remove_dir_all(&dir);
    }

    // ── The encoder ─────────────────────────────────────────────────────

    #[test]
    fn an_empty_path_finds_no_encoder() {
        assert!(find_ffmpeg_in(Some(OsStr::new(""))).is_none());
        assert!(find_ffmpeg_in(None).is_none());
    }

    #[test]
    fn a_directory_with_no_encoder_finds_nothing() {
        let dir = std::env::temp_dir().join("papyrus-export-nothing");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(find_ffmpeg_in(Some(dir.as_os_str())).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_arguments_carry_the_output_path_as_one_argument() {
        let args = ffmpeg_arguments(
            ExportFormat::Mp3,
            ExportQuality::Standard,
            Path::new("/tmp/in.wav"),
            Path::new("/tmp/a book & more.mp3"),
            None,
            None,
        );
        let last = args.last().expect("an output argument");
        assert_eq!(last, std::ffi::OsStr::new("/tmp/a book & more.mp3"));
    }

    #[test]
    fn the_arguments_never_contain_a_shell_metacharacter_outside_the_paths() {
        let args = ffmpeg_arguments(
            ExportFormat::Mp3,
            ExportQuality::High,
            Path::new("/tmp/in.wav"),
            Path::new("/tmp/out.mp3"),
            None,
            None,
        );
        let text: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(text.contains(&"libmp3lame".to_string()));
        assert!(text.contains(&"320k".to_string()));
        for argument in &text {
            assert!(
                !argument.contains(';') && !argument.contains('|') && !argument.contains('&'),
                "the argument {argument:?} would be read by a shell"
            );
        }
    }

    #[test]
    fn an_m4b_takes_the_chapter_table_and_the_cover() {
        let args = ffmpeg_arguments(
            ExportFormat::M4b,
            ExportQuality::Low,
            Path::new("/tmp/in.wav"),
            Path::new("/tmp/out.m4b"),
            Some(Path::new("/tmp/cover.jpg")),
            Some(Path::new("/tmp/chapters.txt")),
        );
        let text: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();

        assert!(text.contains(&"aac".to_string()));
        assert!(text.contains(&"64k".to_string()));
        assert!(
            text.iter()
                .any(|argument| argument.ends_with("chapters.txt")),
            "the chapter table must be an input, got {text:?}"
        );
        assert!(
            text.iter().any(|argument| argument.ends_with("cover.jpg")),
            "the cover must be an input, got {text:?}"
        );
        assert!(text.contains(&"attached_pic".to_string()));
    }

    // ── The chapter table ───────────────────────────────────────────────

    #[test]
    fn the_chapter_table_is_in_the_metadata_format() {
        let plan = ExportPlan::new(ExportFormat::M4b);
        let chapters = vec![
            ChapterMarker {
                title: "Opening".into(),
                start_ms: 0,
                end_ms: 4_200,
                start_page: 1,
                end_page: 10,
            },
            ChapterMarker {
                title: "Closing".into(),
                start_ms: 4_200,
                end_ms: 9_000,
                start_page: 11,
                end_page: 20,
            },
        ];

        let table = export_chapter_markers(&plan, &chapters).unwrap();
        assert!(table.starts_with(";FFMETADATA1\n"));
        assert_eq!(table.matches("[CHAPTER]").count(), 2);
        assert!(table.contains("TIMEBASE=1/1000"));
        assert!(table.contains("START=0"));
        assert!(table.contains("END=4200"));
        assert!(table.contains("title=Opening"));
        assert!(table.contains("title=Closing"));
    }

    #[test]
    fn a_chapter_table_is_refused_for_a_format_that_cannot_carry_one() {
        let plan = ExportPlan::new(ExportFormat::Mp3);
        let err = export_chapter_markers(&plan, &[]).unwrap_err();
        assert!(matches!(err, AppError::InvalidArgument(_)));
    }

    #[test]
    fn a_chapter_that_ends_before_it_starts_is_refused() {
        let plan = ExportPlan::new(ExportFormat::M4b);
        let chapters = vec![ChapterMarker {
            title: "Backwards".into(),
            start_ms: 5_000,
            end_ms: 1_000,
            start_page: 1,
            end_page: 2,
        }];
        assert!(export_chapter_markers(&plan, &chapters).is_err());
    }

    #[test]
    fn a_title_with_a_special_character_is_escaped() {
        let plan = ExportPlan::new(ExportFormat::M4b);
        let chapters = vec![ChapterMarker {
            title: "A=B; C".into(),
            start_ms: 0,
            end_ms: 1_000,
            start_page: 1,
            end_page: 1,
        }];
        let table = export_chapter_markers(&plan, &chapters).unwrap();
        assert!(table.contains(r"title=A\=B\; C"));
    }

    // ── Chapters from the outline ───────────────────────────────────────

    #[test]
    fn a_document_with_no_outline_gets_one_chapter_over_the_whole_document() {
        let ranges = chapter_ranges_from_outline(&[], 120, "The Book");
        assert_eq!(ranges.len(), 1);
        assert_eq!(ranges[0].start_page, 1);
        assert_eq!(ranges[0].end_page, 120);
        assert_eq!(ranges[0].title, "The Book");
    }

    #[test]
    fn the_shallowest_outline_entries_are_the_chapters() {
        let entries = vec![
            entry("Part One", 1, 0),
            entry("Section 1.1", 1, 1),
            entry("Section 1.2", 5, 1),
            entry("Part Two", 9, 0),
        ];
        let ranges = chapter_ranges_from_outline(&entries, 20, "The Book");

        assert_eq!(ranges.len(), 2);
        assert_eq!(ranges[0].title, "Part One");
        assert_eq!(ranges[0].start_page, 1);
        assert_eq!(
            ranges[0].end_page, 8,
            "it ends before the next chapter starts"
        );
        assert_eq!(ranges[1].title, "Part Two");
        assert_eq!(ranges[1].start_page, 9);
        assert_eq!(ranges[1].end_page, 20);
    }

    #[test]
    fn a_document_whose_outline_has_only_subsections_still_gets_chapters() {
        let entries = vec![entry("One", 1, 1), entry("Two", 4, 1)];
        let ranges = chapter_ranges_from_outline(&entries, 8, "The Book");
        assert_eq!(ranges.len(), 2);
        assert_eq!(ranges[0].title, "One");
        assert_eq!(ranges[1].start_page, 4);
    }

    #[test]
    fn the_last_chapter_runs_to_the_end_of_the_document() {
        let entries = vec![entry("One", 1, 0), entry("Two", 5, 0)];
        let ranges = chapter_ranges_from_outline(&entries, 9, "The Book");
        assert_eq!(ranges[1].end_page, 9);
    }
}
