import { describe, expect, it } from 'vitest';
import {
  PACK_AUDIO_UNAVAILABLE_NOTE,
  VOICE_PACK_NOTE,
  packAudioClickNote,
  pronunciationButtonLabel,
} from '@/lib/pronunciationPlayback';

describe('pronunciation copy (features 385, 387)', () => {
  it('labels the button per the pack audio state', () => {
    expect(pronunciationButtonLabel('')).toContain('voice pack');
    expect(pronunciationButtonLabel('audio-1')).toContain('pack audio');
  });

  it('never claims audio played when there is no playback path', () => {
    expect(packAudioClickNote('audio-1')).toBe(PACK_AUDIO_UNAVAILABLE_NOTE);
    expect(packAudioClickNote('')).toBe(VOICE_PACK_NOTE);
    expect(PACK_AUDIO_UNAVAILABLE_NOTE).toMatch(/voice pack/);
  });
});
