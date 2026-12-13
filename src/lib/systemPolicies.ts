/**
 * System and power-user policies that are decisions rather than OS APIs:
 * model-size advice from machine specs, checksum verification, CPU-only mode,
 * a local benchmark runner, user profiles, PIN and password strength, idle
 * auto-lock, developer mode, CSS sanitizing and a settings JSON parser
 * (features 664, 666, 734, 758, 979, 980, 981, 985, 987, 989 and 990).
 *
 * Auto-start, tray controls, enterprise GPO, biometric lock, sqlcipher and
 * keychain storage need an OS API or an account and stay blocked in
 * `OPEN-DECISIONS.md`. The PIN helpers here deliberately produce a *fingerprint*,
 * not a credential store: a real lock must use the OS keychain, and pretending
 * otherwise would be a security bug disguised as a feature.
 */

// ---- 664. AI hardware check ------------------------------------------------

/** What the app knows about the machine before it downloads a model. */
export interface MachineSpecs {
  readonly ramGb: number;
  readonly gpuVramGb: number;
  readonly hasGpu: boolean;
}

/** Rough parameter counts in millions, used only to label the tiers. */
export type ModelTier = 'tiny' | 'small' | 'medium' | 'large';

export const MODEL_TIER_PARAMS: Readonly<Record<ModelTier, number>> = {
  tiny: 8,
  small: 82,
  medium: 400,
  large: 7000,
};

/** Suggest a tier that fits; never suggests more than the machine can hold. */
export function recommendModelTier(specs: MachineSpecs): ModelTier {
  if (!Number.isFinite(specs.ramGb) || specs.ramGb <= 0) return 'tiny';
  if (!specs.hasGpu || !Number.isFinite(specs.gpuVramGb)) {
    return specs.ramGb >= 8 ? 'small' : 'tiny';
  }
  if (specs.gpuVramGb >= 8 && specs.ramGb >= 16) return 'large';
  if (specs.gpuVramGb >= 4 && specs.ramGb >= 8) return 'medium';
  return specs.ramGb >= 8 ? 'small' : 'tiny';
}

export function hardwareCheckLabel(specs: MachineSpecs): string {
  const tier = recommendModelTier(specs);
  return `${tier} models (~${MODEL_TIER_PARAMS[tier]}M parameters)`;
}

// ---- 666. Model verification ----------------------------------------------

/** Accept sha256 (64) or sha1 (40) hex, case insensitive. */
export function normaliseChecksum(value: string): string | null {
  const trimmed = value.trim().toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{40}$/.test(trimmed) || /^[0-9a-f]{64}$/.test(trimmed) ? trimmed : null;
}

/** Compare a downloaded file's checksum with the published one. */
export function verifyChecksum(actual: string, expected: string): { ok: boolean; reason?: string } {
  const got = normaliseChecksum(actual);
  const want = normaliseChecksum(expected);
  if (want === null)
    return { ok: false, reason: 'the published checksum is not a sha1 or sha256 hex string' };
  if (got === null)
    return { ok: false, reason: 'the downloaded checksum is not a sha1 or sha256 hex string' };
  if (got.length !== want.length) return { ok: false, reason: 'checksum algorithms differ' };
  return got === want ? { ok: true } : { ok: false, reason: 'checksum mismatch' };
}

// ---- 734. CPU-only AI mode -------------------------------------------------

/** Whether the reader wants the GPU at all. */
export type DevicePreference = 'auto' | 'cpu';

/** A machine with no GPU cannot use one even in auto mode. */
export function effectiveDevice(preference: DevicePreference, specs: MachineSpecs): 'cpu' | 'gpu' {
  return preference === 'cpu' || !specs.hasGpu ? 'cpu' : 'gpu';
}

export function deviceModeLabel(device: 'cpu' | 'gpu'): string {
  return device === 'cpu' ? 'CPU only' : 'GPU when available';
}

// ---- 758. Local benchmark runner ------------------------------------------

/** One measured run, enough for the panel to compare two local models. */
export interface BenchmarkResult {
  readonly modelId: string;
  readonly elapsedMs: number;
  readonly tokens: number;
  readonly tokensPerSecond: number;
}

/**
 * Actually run a unit of local work and time it with an injected clock.
 *
 * The clock is a parameter so the arithmetic can be tested deterministically;
 * in the app it is `performance.now` and `work` is a real generation call.
 */
export function runBenchmark(
  modelId: string,
  work: () => number,
  now: () => number,
): BenchmarkResult {
  const started = now();
  const tokens = Math.max(0, work());
  const elapsedMs = Math.max(0, now() - started);
  return {
    modelId,
    elapsedMs,
    tokens,
    tokensPerSecond: elapsedMs === 0 ? 0 : (tokens / elapsedMs) * 1000,
  };
}

/** The faster of two runs; a tie keeps the first. */
export function fasterBenchmark(a: BenchmarkResult, b: BenchmarkResult): BenchmarkResult {
  return b.tokensPerSecond > a.tokensPerSecond ? b : a;
}

// ---- 979. Multi-user profiles ---------------------------------------------

/** A local profile on a shared family machine. */
export interface UserProfile {
  readonly id: string;
  readonly name: string;
  readonly avatarColor: string;
}

export function parseProfile(value: unknown): UserProfile | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || record.id.trim() === '') return null;
  if (typeof record.name !== 'string' || record.name.trim() === '') return null;
  if (typeof record.avatarColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(record.avatarColor))
    return null;
  return { id: record.id, name: record.name, avatarColor: record.avatarColor };
}

export function upsertProfile(list: readonly UserProfile[], profile: UserProfile): UserProfile[] {
  return [...list.filter((entry) => entry.id !== profile.id), profile];
}

/** A remembered id is only valid if the profile still exists. */
export function activeProfileId(list: readonly UserProfile[], remembered: string): string | null {
  return list.some((profile) => profile.id === remembered) ? remembered : null;
}

// ---- 980/981. PIN and app password locks ----------------------------------

/** A profile PIN is 4-12 digits. Longer is not automatically stronger here. */
export function validPin(pin: string): boolean {
  return /^\d{4,12}$/.test(pin);
}

export function pinStrength(pin: string): 'weak' | 'fair' | 'strong' {
  if (!validPin(pin)) return 'weak';
  if (/^(\d)\1+$/.test(pin) || /^012345|123456/.test(pin)) return 'weak';
  return pin.length >= 8 ? 'strong' : 'fair';
}

/**
 * A non-cryptographic fingerprint for display/dedupe only.
 *
 * Do not use this to store a credential: a real lock belongs in the OS
 * keychain. The fingerprint exists so two profiles can be compared without
 * keeping the typed PIN in application state.
 */
export function pinFingerprint(pin: string): string {
  let hash = 2166136261;
  for (const character of pin) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** An app password needs length and two character classes. */
export function validAppPassword(password: string): boolean {
  if (password.length < 8) return false;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasDigit = /\d/.test(password);
  return hasLetter && hasDigit;
}

export function passwordStrength(password: string): 'weak' | 'fair' | 'strong' {
  if (!validAppPassword(password)) return 'weak';
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
  return password.length >= 12 && classes >= 3 ? 'strong' : 'fair';
}

// ---- 985. Auto-lock after idle --------------------------------------------

/** The minutes offered in settings; zero means never. */
export const IDLE_MINUTES: readonly number[] = [0, 1, 5, 15, 30, 60];

export function normaliseIdleMinutes(value: number): number {
  return IDLE_MINUTES.includes(value) ? value : 0;
}

export function shouldAutoLock(lastInputAtMs: number, nowMs: number, idleMinutes: number): boolean {
  if (normaliseIdleMinutes(idleMinutes) === 0) return false;
  if (!Number.isFinite(lastInputAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastInputAtMs >= idleMinutes * 60_000;
}

// ---- 987. Plugin developer mode -------------------------------------------

/** The two switches a plugin author needs; both off for readers. */
export interface DevModeSettings {
  readonly enabled: boolean;
  readonly hotReload: boolean;
}

export const DEFAULT_DEV_MODE: DevModeSettings = { enabled: false, hotReload: false };

export function normalizeDevMode(value: unknown): DevModeSettings {
  if (typeof value !== 'object' || value === null) return DEFAULT_DEV_MODE;
  const record = value as Record<string, unknown>;
  const enabled = record.enabled === true;
  // Hot reload without developer mode is meaningless, and would leave a
  // watcher running for nobody.
  return { enabled, hotReload: enabled && record.hotReload === true };
}

// ---- 989. Custom CSS injection --------------------------------------------

/**
 * Remove the constructs that can execute script or fetch remote code.
 *
 * This is a *filter*, not a sandbox: CSS can still be used to cover the UI or
 * leak layout through selectors. It is enough for a reader styling their own
 * copy of the app, not for CSS supplied by an untrusted plugin.
 */
export function sanitizeCustomCss(css: string): { css: string; removed: number } {
  let result = css;
  let removed = 0;
  const drop = (pattern: RegExp) => {
    result = result.replace(pattern, () => {
      removed += 1;
      return '';
    });
  };
  drop(/<\s*\/?\s*style[^>]*>/gi);
  drop(/<\s*\/?\s*script[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi);
  drop(/@import[^;]*;/gi);
  drop(/expression\s*\([^)]*\)/gi);
  // A javascript URL often contains a call, e.g. `alert(1)`, so consume both
  // closing parentheses rather than leaving a stray `)` in the stylesheet.
  drop(/url\s*\(\s*["']?\s*javascript:[^)]*\){1,2}/gi);
  return { css: result.trim(), removed };
}

// ---- 990. Advanced settings JSON editor -----------------------------------

/** A parsed settings object, or the reason it was refused. */
export type SettingsParse =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/** Parse a settings object without allowing arrays, roots or deep nesting. */
export function parseSettingsJson(text: string, maxDepth = 8): SettingsParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: 'settings must be a JSON object' };
  }
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number): string | null => {
    if (depth > maxDepth) return 'settings are nested too deeply';
    if (typeof node !== 'object' || node === null) return null;
    if (Array.isArray(node)) {
      return node.every((item) => typeof item !== 'object' || item === null)
        ? null
        : 'arrays of objects are not supported';
    }
    for (const [key, child] of Object.entries(node)) {
      seen.add(key);
      const error = walk(child, depth + 1);
      if (error !== null) return error;
    }
    return null;
  };
  const error = walk(value, 1);
  if (error !== null) return { ok: false, error };
  if (seen.size === 0) return { ok: false, error: 'settings object is empty' };
  return { ok: true, value: value as Record<string, unknown> };
}
