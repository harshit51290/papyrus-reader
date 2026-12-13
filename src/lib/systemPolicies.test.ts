/**
 * Tests for system and power-user policies (features 664, 666, 734, 758,
 * 979, 980, 981, 985, 987, 989 and 990).
 *
 * The security-adjacent tests check what the helpers *refuse* as much as what
 * they accept: a weak PIN, a CSS `@import`, or a settings document with a
 * primitive root must not be treated as valid.
 */

import { describe, expect, it } from 'vitest';
import {
  activeProfileId,
  DEFAULT_DEV_MODE,
  deviceModeLabel,
  effectiveDevice,
  fasterBenchmark,
  hardwareCheckLabel,
  IDLE_MINUTES,
  MODEL_TIER_PARAMS,
  normalizeDevMode,
  normaliseChecksum,
  normaliseIdleMinutes,
  parseProfile,
  parseSettingsJson,
  passwordStrength,
  pinFingerprint,
  pinStrength,
  recommendModelTier,
  runBenchmark,
  sanitizeCustomCss,
  shouldAutoLock,
  upsertProfile,
  validAppPassword,
  validPin,
  verifyChecksum,
  type MachineSpecs,
  type UserProfile,
} from '@/lib/systemPolicies';

const specs = (ramGb: number, gpuVramGb: number, hasGpu = true): MachineSpecs => ({
  ramGb,
  gpuVramGb,
  hasGpu,
});

describe('AI hardware check (feature 664)', () => {
  it('never suggests a model the machine cannot hold', () => {
    expect(recommendModelTier(specs(2, 0, false))).toBe('tiny');
    expect(recommendModelTier(specs(8, 0, false))).toBe('small');
    expect(recommendModelTier(specs(8, 4))).toBe('medium');
    expect(recommendModelTier(specs(16, 8))).toBe('large');
  });

  it('treats a missing GPU as a CPU machine', () => {
    expect(recommendModelTier(specs(32, 0, false))).toBe('small');
    expect(recommendModelTier(specs(Number.NaN, 8))).toBe('tiny');
  });

  it('labels the tier with its rough parameter count', () => {
    expect(hardwareCheckLabel(specs(2, 0, false))).toContain(String(MODEL_TIER_PARAMS.tiny));
  });
});

describe('model checksum verification (feature 666)', () => {
  const sha = 'a'.repeat(64);

  it('accepts hex in either case and with a 0x prefix', () => {
    expect(normaliseChecksum(sha.toUpperCase())).toBe(sha);
    expect(normaliseChecksum(`0x${sha}`)).toBe(sha);
    expect(normaliseChecksum('x'.repeat(64))).toBeNull();
  });

  it('passes only an exact match of the same algorithm', () => {
    expect(verifyChecksum(sha.toUpperCase(), sha)).toEqual({ ok: true });
    expect(verifyChecksum('b'.repeat(64), sha).ok).toBe(false);
    expect(verifyChecksum('a'.repeat(40), sha).reason).toContain('differ');
  });

  it('refuses malformed checksums instead of comparing them', () => {
    expect(verifyChecksum('nope', sha).reason).toContain('downloaded');
    expect(verifyChecksum(sha, 'nope').reason).toContain('published');
  });
});

describe('CPU-only AI mode (feature 734)', () => {
  it('honours the preference and the hardware', () => {
    expect(effectiveDevice('cpu', specs(32, 16))).toBe('cpu');
    expect(effectiveDevice('auto', specs(32, 16))).toBe('gpu');
    expect(effectiveDevice('auto', specs(32, 0, false))).toBe('cpu');
    expect(deviceModeLabel('cpu')).toContain('CPU');
  });
});

describe('local benchmark runner (feature 758)', () => {
  it('actually runs the work and times it with the injected clock', () => {
    let now = 0;
    let calls = 0;
    const result = runBenchmark(
      'paradee',
      () => {
        calls += 1;
        now += 500;
        return 20;
      },
      () => now,
    );
    expect(calls).toBe(1);
    expect(result).toEqual({ modelId: 'paradee', elapsedMs: 500, tokens: 20, tokensPerSecond: 40 });
  });

  it('compares runs and keeps the first on a tie', () => {
    const slow = { modelId: 'a', elapsedMs: 1000, tokens: 10, tokensPerSecond: 10 };
    const fast = { ...slow, modelId: 'b', tokensPerSecond: 20 };
    expect(fasterBenchmark(slow, fast).modelId).toBe('b');
    expect(fasterBenchmark(slow, { ...slow, modelId: 'c' }).modelId).toBe('a');
  });

  it('does not divide by zero', () => {
    expect(
      runBenchmark(
        'x',
        () => 0,
        () => 5,
      ).tokensPerSecond,
    ).toBe(0);
  });
});

describe('multi-user profiles (feature 979)', () => {
  const ada: UserProfile = { id: 'ada', name: 'Ada', avatarColor: '#aabbcc' };

  it('validates a profile with a hex avatar colour', () => {
    expect(parseProfile(ada)).toEqual(ada);
    expect(parseProfile({ ...ada, avatarColor: 'red' })).toBeNull();
    expect(parseProfile({ id: '', name: 'Ada', avatarColor: '#aabbcc' })).toBeNull();
  });

  it('replaces a profile with the same id', () => {
    expect(upsertProfile([ada], { ...ada, name: 'A. Lovelace' })).toHaveLength(1);
    expect(upsertProfile([ada], { id: 'bo', name: 'Bo', avatarColor: '#112233' })).toHaveLength(2);
  });

  it('rejects a remembered profile that no longer exists', () => {
    expect(activeProfileId([ada], 'ada')).toBe('ada');
    expect(activeProfileId([ada], 'bo')).toBeNull();
  });
});

describe('profile PIN lock (feature 980)', () => {
  it('accepts only 4-12 digits', () => {
    expect(validPin('1234')).toBe(true);
    expect(validPin('12')).toBe(false);
    expect(validPin('12ab')).toBe(false);
    expect(validPin('1'.repeat(13))).toBe(false);
  });

  it('rates obvious PINs as weak', () => {
    expect(pinStrength('1111')).toBe('weak');
    expect(pinStrength('123456')).toBe('weak');
    expect(pinStrength('1234')).toBe('fair');
    expect(pinStrength('98765432')).toBe('strong');
    expect(pinStrength('abc')).toBe('weak');
  });

  it('fingerprints deterministically without keeping the PIN', () => {
    expect(pinFingerprint('1234')).toBe(pinFingerprint('1234'));
    expect(pinFingerprint('1234')).not.toBe(pinFingerprint('1235'));
    expect(pinFingerprint('1234')).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('app password lock (feature 981)', () => {
  it('needs eight characters with a letter and a digit', () => {
    expect(validAppPassword('abcdefgh')).toBe(false);
    expect(validAppPassword('12345678')).toBe(false);
    expect(validAppPassword('abc12345')).toBe(true);
  });

  it('rates length and character variety', () => {
    expect(passwordStrength('short1')).toBe('weak');
    expect(passwordStrength('abc12345')).toBe('fair');
    expect(passwordStrength('Abc12345!xyz')).toBe('strong');
  });
});

describe('auto-lock after idle (feature 985)', () => {
  it('offers the standard minutes with zero meaning never', () => {
    expect(IDLE_MINUTES).toEqual([0, 1, 5, 15, 30, 60]);
    expect(normaliseIdleMinutes(9)).toBe(0);
    expect(normaliseIdleMinutes(15)).toBe(15);
  });

  it('locks at the threshold and not before', () => {
    expect(shouldAutoLock(0, 5 * 60_000, 5)).toBe(true);
    expect(shouldAutoLock(0, 5 * 60_000 - 1, 5)).toBe(false);
    expect(shouldAutoLock(0, 60 * 60_000, 0)).toBe(false);
    expect(shouldAutoLock(Number.NaN, 100, 5)).toBe(false);
  });
});

describe('plugin developer mode (feature 987)', () => {
  it('defaults to off for readers', () => {
    expect(normalizeDevMode(null)).toEqual(DEFAULT_DEV_MODE);
    expect(normalizeDevMode({ enabled: false, hotReload: true })).toEqual(DEFAULT_DEV_MODE);
  });

  it('does not run a watcher when developer mode is off', () => {
    expect(normalizeDevMode({ enabled: true, hotReload: true })).toEqual({
      enabled: true,
      hotReload: true,
    });
    expect(normalizeDevMode({ enabled: true })).toEqual({ enabled: true, hotReload: false });
  });
});

describe('custom CSS injection (feature 989)', () => {
  it('removes script, import and javascript URL constructs', () => {
    const result = sanitizeCustomCss(
      '.dark { color: white; } @import url("evil.css"); body { background: url(javascript:alert(1)); }',
    );
    expect(result.css).toBe('.dark { color: white; }  body { background: ; }');
    expect(result.removed).toBe(2);
  });

  it('keeps ordinary styling untouched', () => {
    const css = '.page { border-radius: 6px; opacity: 0.9; }';
    expect(sanitizeCustomCss(css)).toEqual({ css, removed: 0 });
  });
});

function parseError(text: string): string {
  const result = parseSettingsJson(text);
  return result.ok ? '' : result.error;
}

describe('advanced settings JSON editor (feature 990)', () => {
  it('accepts a nested settings object', () => {
    const value = { theme: 'paper', reader: { zoom: 1.2 } };
    expect(parseSettingsJson(JSON.stringify(value))).toEqual({ ok: true, value });
  });

  it('refuses syntax errors and non-object roots', () => {
    expect(parseError('{')).toContain('valid JSON');
    expect(parseError('[]')).toContain('JSON object');
    expect(parseError('42')).toContain('JSON object');
    expect(parseError('null')).toContain('JSON object');
  });

  it('refuses empty, deeply nested and object-array settings', () => {
    expect(parseError('{}')).toContain('empty');
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let index = 0; index < 9; index += 1) deep = { child: deep };
    expect(parseError(JSON.stringify(deep))).toContain('deeply');
    expect(parseError(JSON.stringify({ items: [{ id: 1 }] }))).toContain(
      'arrays of objects',
    );
  });
});
