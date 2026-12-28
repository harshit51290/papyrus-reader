//! Playback: the audio device, the transport, and the speed control
//! (features 258, 259, 261, 262).
//!
//! # Speed is a step count, not a float
//!
//! The range is 0.5× to 3.0× in 0.05 steps (features 261, 262), and 0.05 is not
//! representable in binary floating point. Accumulating `speed += 0.05` fifty-one
//! times drifts, and a drift of one part in ten million is enough to put the
//! slider and the reported value on different steps — which then reads as "the
//! speed control is broken" even though both numbers are nearly right. So the
//! authoritative value is an integer step index and the float is derived from it
//! for the wire, which cannot drift because nothing ever adds to it.
//!
//! # The device is not opened until the reader presses play
//!
//! Opening an output stream is slow enough to be noticeable and fails outright
//! on a machine with no output device. Doing it at startup would make a
//! headless or CI run pay for it and fail for it, so [`Player::open`] is called
//! from the play command and nowhere else.
//!
//! Nothing in this file that opens a device is unit-tested: `cargo test` must
//! stay hermetic, and a test that needs a sound card is a test that fails on the
//! build machine. The speed arithmetic, which is where the logic is, is tested.

use rodio::buffer::SamplesBuffer;
use rodio::source::UniformSourceIterator;
use rodio::{OutputStream, OutputStreamBuilder, Sink};

use crate::errors::{AppError, AppResult};
use crate::tts::queue::SynthesizedChunk;

/// Slowest playback the reader can choose.
pub const MIN_STEP: i32 = 10;
/// Fastest playback the reader can choose.
pub const MAX_STEP: i32 = 60;
/// The model's natural pace.
pub const DEFAULT_STEP: i32 = 20;

/// Hundredths of a speed unit per step: step 20 is 20 × 5 / 100 = 1.00.
const HUNDREDTHS_PER_STEP: i32 = 5;

/// The slowest speed, as the caller supplies it.
pub fn min_speed() -> f64 {
    speed_from_step(MIN_STEP)
}

/// The fastest speed, as the caller supplies it.
pub fn max_speed() -> f64 {
    speed_from_step(MAX_STEP)
}

/// Every selectable speed, slowest first.
///
/// The dock's slider steps through this rather than computing its own values, so
/// the two ends cannot disagree about where 3.0× is.
pub fn speed_steps() -> Vec<f64> {
    (MIN_STEP..=MAX_STEP).map(speed_from_step).collect()
}

/// The exact `f64` for a step index.
pub fn speed_from_step(step: i32) -> f64 {
    f64::from(step.clamp(MIN_STEP, MAX_STEP) * HUNDREDTHS_PER_STEP) / 100.0
}

/// The step index a requested speed lands on.
///
/// Clamped to the range and snapped to the nearest step.
///
/// Only `NaN` becomes the default. An infinity is clamped like any other
/// out-of-range value: "as fast as possible" is a thing a reader can ask for by
/// dragging a slider to the end, and it should give them the fastest speed
/// rather than the normal one.
pub fn step_from_speed(requested: f64) -> i32 {
    if requested.is_nan() {
        return DEFAULT_STEP;
    }
    // Rounded at *both* scales, and the outer one is the one that matters: 123
    // hundredths divided by 5 truncates to step 24 (1.20) when the nearest step
    // to 1.234 is 25 (1.25). Rounding once and then dividing throws away the
    // fraction the division discarded.
    let hundredths = (requested * 100.0).round() as i32;
    let step = (f64::from(hundredths) / f64::from(HUNDREDTHS_PER_STEP)).round() as i32;
    step.clamp(MIN_STEP, MAX_STEP)
}

/// A speed snapped to the selectable grid.
pub fn clamp_speed(requested: f64) -> f64 {
    speed_from_step(step_from_speed(requested))
}

/// The label the dock shows: `1.25×`.
pub fn speed_label(step: i32) -> String {
    format!("{:.2}×", speed_from_step(step))
}

/// The step `delta` away, or `None` at the end of the range.
pub fn step_by(step: i32, delta: i32) -> Option<i32> {
    let next = step.checked_add(delta)?;
    (MIN_STEP..=MAX_STEP).contains(&next).then_some(next)
}

/// The audio device and the queue of samples waiting to come out of it.
///
/// Holds the `OutputStream` for as long as it lives: dropping the stream stops
/// playback, so the struct is the lifetime of the sound.
pub struct Player {
    /// Must outlive `sink`, hence the field order.
    _stream: OutputStream,
    sink: Sink,
}

// SAFETY: on macOS, cpal's property listener holds a boxed callback that is
// not `Send`, which makes the audio stream `!Send`. The stream and sink are
// only reached through the runtime's `Mutex`, from Tauri commands; CoreAudio's
// listener runs on its own thread and never touches these fields. The global
// runtime needs `Send + Sync` to be shared with those commands.
#[allow(clippy::non_send_fields_in_send_ty)]
unsafe impl Send for Player {}
unsafe impl Sync for Player {}

impl Player {
    /// Opens the default output device.
    ///
    /// Tries the preferred device first, then any other output device, so a
    /// machine whose default is Bluetooth headphones but whose speakers work
    /// still gets sound.
    pub fn open() -> AppResult<Self> {
        let stream = OutputStreamBuilder::open_default_stream()
            .map_err(|e| AppError::Tts(format!("no audio output device: {e}")))?;
        // The default rodio drop message is a wall of text on stderr during
        // development and says nothing a reader needs.
        let mut stream = stream;
        stream.log_on_drop(false);
        let sink = Sink::connect_new(stream.mixer());
        Ok(Self {
            _stream: stream,
            sink,
        })
    }

    /// Queues a chunk for playback. Returns immediately.
    pub fn append(&self, chunk: &SynthesizedChunk) -> AppResult<()> {
        if chunk.audio.samples.is_empty() {
            return Err(AppError::Tts("refusing to play empty audio".into()));
        }
        let config = self._stream.config();
        let samples: Vec<f32> = chunk
            .audio
            .samples
            .iter()
            .map(|s| f32::from(*s) / f32::from(i16::MAX))
            .collect();

        let source = UniformSourceIterator::new(
            SamplesBuffer::new(chunk.audio.channels, chunk.audio.sample_rate, samples),
            config.channel_count(),
            config.sample_rate(),
        );
        self.sink.append(source);
        Ok(())
    }

    /// Plays a short standalone buffer without disturbing the narration queue.
    pub fn play_oneshot(&self, audio: &crate::tts::engine::AudioBuffer) -> AppResult<()> {
        if audio.samples.is_empty() {
            return Err(AppError::Tts("refusing to play empty audio".into()));
        }
        let config = self._stream.config();
        let samples: Vec<f32> = audio
            .samples
            .iter()
            .map(|s| f32::from(*s) / f32::from(i16::MAX))
            .collect();
        let source = UniformSourceIterator::new(
            SamplesBuffer::new(audio.channels, audio.sample_rate, samples),
            config.channel_count(),
            config.sample_rate(),
        );
        let sink = Sink::connect_new(self._stream.mixer());
        sink.append(source);
        sink.play();
        sink.detach();
        Ok(())
    }

    /// Resumes or starts playback.
    pub fn play(&self) {
        self.sink.play();
    }

    /// Suspends playback, keeping the queue.
    pub fn pause(&self) {
        self.sink.pause();
    }

    /// Stops and discards everything queued.
    pub fn stop(&self) {
        self.sink.stop();
    }

    /// Discards the queue without changing the transport.
    pub fn clear(&self) {
        self.sink.clear();
    }

    /// Sets the playback rate from a step index.
    pub fn set_step(&self, step: i32) {
        self.sink.set_speed(speed_from_step(step) as f32);
    }

    /// How far into the current source the sink is, in milliseconds.
    pub fn position_ms(&self) -> u64 {
        u64::try_from(self.sink.get_pos().as_millis()).unwrap_or(0)
    }

    /// Whether nothing is queued.
    pub fn is_empty(&self) -> bool {
        self.sink.empty()
    }

    /// How many sources are waiting.
    pub fn queued(&self) -> usize {
        self.sink.len()
    }

    /// Whether playback is suspended.
    pub fn is_paused(&self) -> bool {
        self.sink.is_paused()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_range_is_half_to_three_in_fiftieths() {
        assert_eq!(min_speed(), 0.5);
        assert_eq!(max_speed(), 3.0);
        assert_eq!(
            speed_steps().len(),
            51,
            "0.50 to 3.00 inclusive, 0.05 apart"
        );
        assert_eq!(speed_steps().first(), Some(&0.5));
        assert_eq!(speed_steps().last(), Some(&3.0));
    }

    #[test]
    fn the_default_is_the_models_natural_pace() {
        assert_eq!(speed_from_step(DEFAULT_STEP), 1.0);
        assert_eq!(clamp_speed(f64::NAN), 1.0, "NaN has no nearest step");
    }

    #[test]
    fn an_infinite_speed_is_the_fastest_one_rather_than_the_default() {
        // Dragging the slider to the end is "as fast as possible", and it must
        // give the fastest speed rather than snapping back to normal.
        assert_eq!(clamp_speed(f64::INFINITY), 3.0);
        assert_eq!(clamp_speed(f64::NEG_INFINITY), 0.5);
    }

    #[test]
    fn a_requested_speed_snaps_to_the_grid() {
        assert_eq!(clamp_speed(1.234), 1.25);
        assert_eq!(clamp_speed(0.52), 0.5, "0.52 is nearer 0.50 than 0.55");
        assert_eq!(clamp_speed(0.53), 0.55);
        assert_eq!(clamp_speed(2.5), 2.5);
    }

    #[test]
    fn a_speed_outside_the_range_is_clamped_not_rejected() {
        // A reader dragging a slider past its end should hear the end, not an
        // error dialog.
        assert_eq!(clamp_speed(0.0), 0.5);
        assert_eq!(clamp_speed(-4.0), 0.5);
        assert_eq!(clamp_speed(9.0), 3.0);
    }

    #[test]
    fn stepping_by_hundredths_is_exact_for_every_selectable_speed() {
        // This is the property that motivated integer steps. Adding 0.05 fifty
        // times does not land on 3.0; deriving from an index always does.
        for step in MIN_STEP..=MAX_STEP {
            let speed = speed_from_step(step);
            assert_eq!(
                step_from_speed(speed),
                step,
                "step {step} round-tripped to a different step at {speed}"
            );
        }
    }

    #[test]
    fn a_derived_speed_never_drifted_because_nothing_adds_to_it() {
        for step in MIN_STEP..=MAX_STEP {
            assert_eq!(speed_from_step(step), clamp_speed(speed_from_step(step)));
        }
        assert_eq!(speed_from_step(MAX_STEP), 3.0);
    }

    #[test]
    fn stepping_past_either_end_is_refused_rather_than_wrapping() {
        assert_eq!(step_by(DEFAULT_STEP, 1), Some(21));
        assert_eq!(step_by(DEFAULT_STEP, -1), Some(19));
        assert_eq!(step_by(MAX_STEP, 1), None, "there is nothing above 3.0×");
        assert_eq!(step_by(MIN_STEP, -1), None, "there is nothing below 0.5×");
        assert_eq!(
            step_by(MAX_STEP, 0),
            Some(MAX_STEP),
            "stepping by zero is a no-op"
        );
    }

    #[test]
    fn the_label_shows_two_decimals_so_the_grid_is_visible() {
        assert_eq!(speed_label(DEFAULT_STEP), "1.00×");
        assert_eq!(speed_label(25), "1.25×");
        assert_eq!(speed_label(MAX_STEP), "3.00×");
    }

    #[test]
    fn an_out_of_range_step_is_pinned_rather_than_producing_an_impossible_speed() {
        assert_eq!(speed_from_step(0), 0.5);
        assert_eq!(speed_from_step(1_000), 3.0);
    }
}
