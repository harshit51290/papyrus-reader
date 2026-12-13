/**
 * Pronunciation playback copy and gating (features 385, 387).
 *
 * ## What exists and what does not
 *
 * A dictionary entry may carry an `audio_key` (pack audio, if the installed
 * pack ships it) and the Rust core has the Kokoro engine behind narration.
 * But no command plays one word through either path today: there is no
 * `speak_word` yet, and no asset URL for pack audio that the webview can
 * reach. So the honest behaviour is a button that tells the truth, not a
 * button that pretends:
 *
 * - pack ships audio → the button is enabled and says what it will do; a
 *   click lands on the honest note, because nothing can actually play it
 *   yet (feature 385).
 * - pack ships none → the button is disabled and says so.
 *
 * The Kokoro fallback (feature 387) is blocked on a `speak_word(word)`
 * command that does not exist; see the module list for what is missing.
 *
 * Pure module: no React, no Tauri.
 */

export const VOICE_PACK_NOTE = 'Pronunciation needs the voice pack.';

export const PACK_AUDIO_UNAVAILABLE_NOTE =
  'This pack ships audio for this entry, but this build cannot play pack audio yet — pronunciation needs the voice pack.';

/** The aria-label / title for the play button, per the entry's audio state. */
export function pronunciationButtonLabel(audioKey: string): string {
  if (audioKey !== '') return 'Play pronunciation (pack audio)';
  return `${VOICE_PACK_NOTE} This pack ships no audio.`;
}

/** What a click on the enabled button is allowed to say happened. */
export function packAudioClickNote(audioKey: string): string {
  return audioKey !== '' ? PACK_AUDIO_UNAVAILABLE_NOTE : VOICE_PACK_NOTE;
}
