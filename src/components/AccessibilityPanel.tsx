import { useId, useMemo, useState } from 'react';
import { Keyboard } from 'lucide-react';
import {
  REMINDER_HINTS,
  REMINDER_KINDS,
  REMINDER_LABELS,
  SHORTCUT_PROFILE_IDS,
  SHORTCUT_PROFILE_LABELS,
  blueLightShift,
  darkRoomWarning,
  themeContrast,
  usageRows,
  type DailyUsage,
  type ReminderKind,
  type ShortcutProfileId,
} from '@/lib/accessibility';
import { isDarkTheme } from '@/lib/theme';
import { useAppearance } from '@/store/appearance';
import { useAccessibility } from '@/store/accessibility';
import { ShortcutEditor } from '@/components/ShortcutEditor';

/**
 * The accessibility and health panel (features 831-846, 857-864, 868-873).
 *
 * ## Why this is a panel and not a settings dialog
 *
 * Every control here changes something the reader can see in the document
 * they are reading, so the settings live next to the document rather than
 * behind a menu. A reader who turns on the focus ruler wants to see the
 * ruler, not to be told the ruler is now on.
 *
 * ## Why the contrast check is here
 *
 * The app has a "High Contrast" theme, and until now nothing proved it was
 * readable - it was asserted. The check below computes the WCAG ratio for
 * the theme the reader is actually using and says whether it clears AA, so
 * "this theme is readable" is a measurement rather than a claim.
 */

/** A switch with a visible label and an optional explanation. */
function Switch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const labelId = useId();
  const descriptionId = useId();

  return (
    <div className="flex items-start gap-2.5 py-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        onClick={() => onChange(!checked)}
        className={[
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors',
          checked ? 'border-accent bg-accent' : 'border-border bg-muted',
        ].join(' ')}
      >
        <span
          className={[
            'absolute top-0.5 h-3.5 w-3.5 rounded-full bg-elevated transition-all',
            checked ? 'left-[18px]' : 'left-0.5',
          ].join(' ')}
        />
      </button>
      <span className="min-w-0">
        <span id={labelId} className="block text-xs font-medium text-foreground">
          {label}
        </span>
        {description && (
          <span id={descriptionId} className="block text-xs text-muted-foreground">
            {description}
          </span>
        )}
      </span>
    </div>
  );
}

/** A labelled slider with its value beside it. */
function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  const id = useId();
  return (
    <div className="py-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-xs font-medium text-foreground">
          {label}
        </label>
        <span className="text-xs tabular-nums text-muted-foreground">{format(value)}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1 w-full accent-accent"
      />
    </div>
  );
}

/** The heading every group in the panel carries. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-border pt-3 first:border-t-0 first:pt-0">
      <h3 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/**
 * The reading chart.
 *
 * A bar per day, scaled to the busiest day in the window, so a week of
 * reading looks like a week rather than like a flat line. The numbers are
 * in the table underneath, because a chart the reader cannot read the
 * values off is decoration.
 */
function UsageChart({ rows }: { rows: readonly DailyUsage[] }) {
  const peak = Math.max(1, ...rows.map((row) => row.minutesRead));
  const totalMinutes = rows.reduce((sum, row) => sum + row.minutesRead, 0);
  const totalPages = rows.reduce((sum, row) => sum + row.pagesRead, 0);

  if (rows.length === 0) {
    return (
      <p className="py-2 text-xs text-muted-foreground">
        No reading recorded yet. Open a document and the days you read will appear here.
      </p>
    );
  }

  return (
    <div className="py-2">
      <div
        role="img"
        aria-label={`Reading time for the last ${rows.length} days. ${totalMinutes} minutes and ${totalPages} pages in total.`}
        className="flex h-16 items-end gap-px"
      >
        {rows.map((row) => (
          <div
            key={row.date}
            title={`${row.date}: ${row.minutesRead} minutes, ${row.pagesRead} pages`}
            className="min-w-[2px] flex-1 rounded-t bg-accent/50"
            style={{ height: `${Math.max(2, (row.minutesRead / peak) * 100)}%` }}
          />
        ))}
      </div>

      <table className="mt-2 w-full text-left text-xs">
        <caption className="sr-only">Reading per day, most recent last</caption>
        <thead>
          <tr className="text-muted-foreground">
            <th scope="col" className="font-normal">
              Day
            </th>
            <th scope="col" className="font-normal">
              Minutes
            </th>
            <th scope="col" className="font-normal">
              Pages
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(-7).map((row) => (
            <tr key={row.date} className="text-foreground">
              <td className="py-0.5">{row.date}</td>
              <td className="py-0.5 tabular-nums">{row.minutesRead}</td>
              <td className="py-0.5 tabular-nums">{row.pagesRead}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AccessibilityPanel() {
  // The theme is owned by the appearance store, so the reader's own theme is
  // what the contrast report measures.
  const theme = useAppearance((state) => state.theme);
  const state = useAccessibility();
  const [showEditor, setShowEditor] = useState(false);

  const now = useMemo(() => new Date(), []);
  const rows = useMemo(() => usageRows(state.dailyUsage), [state.dailyUsage]);
  const contrast = useMemo(() => themeContrast(theme), [theme]);
  const dark = isDarkTheme(theme);
  const ambientAvailable = state.ambientIlluminance !== null;
  const warning = darkRoomWarning(dark, now.getHours(), ambientAvailable);
  const warmth = blueLightShift(now.getHours(), state.reminders.blueLight.enabled);

  return (
    <div className="space-y-4" aria-label="Accessibility and health">
      {/* ── Vision ───────────────────────────────────────────────────── */}
      <Section title="Vision">
        <Switch
          label="Line focus ruler"
          description="A coloured band that follows the line being read, so the eye has a fixed place to land."
          checked={state.focusRulerEnabled}
          onChange={state.setFocusRulerEnabled}
        />
        {state.focusRulerEnabled && (
          <Slider
            label="Focus ruler height"
            value={state.focusRulerHeight}
            min={12}
            max={96}
            step={4}
            format={(value) => `${value}px`}
            onChange={state.setFocusRulerHeight}
          />
        )}

        <Switch
          label="Dyslexia spacing"
          description="Wider letter and word spacing, applied to the text itself."
          checked={state.dyslexiaSpacing}
          onChange={state.setDyslexiaSpacing}
        />

        <div className="py-1.5">
          <span className="block text-xs font-medium text-foreground">Reading font</span>
          <div role="radiogroup" aria-label="Reading font" className="mt-1 flex gap-1.5">
            {(['default', 'dyslexic'] as const).map((font) => (
              <button
                key={font}
                type="button"
                role="radio"
                aria-checked={state.readingFont === font}
                onClick={() => state.setReadingFont(font)}
                className={[
                  'flex-1 rounded-md border px-2 py-1 text-xs transition-colors',
                  state.readingFont === font
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {font === 'default' ? 'As the document' : 'Dyslexia-friendly'}
              </button>
            ))}
          </div>
        </div>

        <Slider
          label="Text size"
          value={state.fontScale}
          min={0.8}
          max={2.5}
          step={0.1}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={state.setFontScale}
        />

        <div className="py-1.5">
          <span className="block text-xs font-medium text-foreground">Pointer size</span>
          <div role="radiogroup" aria-label="Pointer size" className="mt-1 flex gap-1.5">
            {(['default', 'large', 'xlarge'] as const).map((scale) => (
              <button
                key={scale}
                type="button"
                role="radio"
                aria-checked={state.cursorScale === scale}
                onClick={() => state.setCursorScale(scale)}
                className={[
                  'flex-1 rounded-md border px-2 py-1 text-xs capitalize transition-colors',
                  state.cursorScale === scale
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {scale}
              </button>
            ))}
          </div>
        </div>

        <Switch
          label="Colourblind-safe highlight palette"
          description="Eight highlight colours that stay distinguishable with deuteranopia, protanopia and tritanopia."
          checked={state.colorblindSafePalette}
          onChange={state.setColorblindSafePalette}
        />

        {contrast && (
          <div className="mt-2 rounded-md border border-border px-2 py-1.5">
            <p className="text-xs font-medium text-foreground">
              Contrast of the {contrast.theme} theme
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Body text {contrast.bodyRatio.toFixed(1)}:1, muted text{' '}
              {contrast.mutedRatio.toFixed(1)}:1.
            </p>
            <p
              className={[
                'mt-0.5 text-xs',
                contrast.passes ? 'text-foreground' : 'text-destructive',
              ].join(' ')}
            >
              {contrast.passes
                ? 'Every pair of colours clears WCAG AA.'
                : contrast.failures.join('. ')}
            </p>
          </div>
        )}
      </Section>

      {/* ── Motion ───────────────────────────────────────────────────── */}
      <Section title="Motion">
        <Switch
          label="Reduced motion"
          description="Turns off every transition and animation in the app."
          checked={state.reducedMotion}
          onChange={state.setReducedMotion}
        />
        <Slider
          label="Animation speed"
          value={state.animationSpeed}
          min={0}
          max={3}
          step={0.25}
          format={(value) => (value === 0 ? 'Off' : `${value}x`)}
          onChange={state.setAnimationSpeed}
        />
      </Section>

      {/* ── Navigation ───────────────────────────────────────────────── */}
      <Section title="Navigation">
        <Switch
          label="Keyboard-only mode"
          description="Shows where the keyboard focus is, so the app can be driven without a mouse."
          checked={state.focusVisible}
          onChange={state.setFocusVisible}
        />

        <div className="py-1.5">
          <span className="block text-xs font-medium text-foreground">Shortcut profile</span>
          <div
            role="radiogroup"
            aria-label="Shortcut profile"
            className="mt-1 grid grid-cols-2 gap-1.5"
          >
            {SHORTCUT_PROFILE_IDS.map((profile: ShortcutProfileId) => (
              <button
                key={profile}
                type="button"
                role="radio"
                aria-checked={state.activeProfile === profile}
                onClick={() => state.applyShortcutProfile(profile)}
                className={[
                  'rounded-md border px-2 py-1 text-xs transition-colors',
                  state.activeProfile === profile
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {SHORTCUT_PROFILE_LABELS[profile]}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            A profile rebinds the keys you already know from somewhere else. You can change any of
            them afterwards.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowEditor(!showEditor)}
          aria-expanded={showEditor}
          className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Keyboard className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
          {showEditor ? 'Hide the shortcut editor' : 'Edit the shortcuts'}
        </button>

        {showEditor && <ShortcutEditor />}
      </Section>

      {/* ── Health ───────────────────────────────────────────────────── */}
      <Section title="Health">
        {REMINDER_KINDS.map((kind: ReminderKind) => {
          const reminder = state.reminders[kind];
          return (
            <div key={kind} className="border-b border-border/60 py-1.5 last:border-b-0">
              <Switch
                label={REMINDER_LABELS[kind]}
                description={REMINDER_HINTS[kind]}
                checked={reminder.enabled}
                onChange={(value) => state.setReminderEnabled(kind, value)}
              />
              {reminder.enabled && kind !== 'blueLight' && (
                <Slider
                  label="Every"
                  value={reminder.intervalMinutes}
                  min={5}
                  max={120}
                  step={5}
                  format={(value) => `${value} min`}
                  onChange={(value) => state.setReminderInterval(kind, value)}
                />
              )}
              {reminder.enabled && kind === 'blueLight' && (
                <p className="pl-0.5 text-xs text-muted-foreground">
                  Warmth right now: {Math.round(warmth * 100)}%. Full overnight, half through the
                  evening.
                </p>
              )}
            </div>
          );
        })}

        <Slider
          label="Session limit"
          value={state.sessionLimitMinutes}
          min={0}
          max={240}
          step={15}
          format={(value) => (value === 0 ? 'No limit' : `${value} min`)}
          onChange={state.setSessionLimitMinutes}
        />

        {warning && (
          <p
            role="status"
            className="rounded-md border border-border px-2 py-1.5 text-xs text-foreground"
          >
            {warning}
          </p>
        )}
      </Section>

      {/* ── Usage ────────────────────────────────────────────────────── */}
      <Section title="Usage">
        <UsageChart rows={rows} />
        <p className="text-xs text-muted-foreground">
          The last {rows.length} days of reading, kept for 90 days and no longer.
        </p>
      </Section>

      {/* ── Privacy and safety ───────────────────────────────────────── */}
      <Section title="Privacy & safety">
        <Switch
          label="Simplified interface"
          description="Larger text and fewer controls, for readers who want less on screen."
          checked={state.simplifiedUi}
          onChange={state.setSimplifiedUi}
        />
        <Switch
          label="Big touch targets"
          description="Bigger buttons and links, for readers on a touchscreen."
          checked={state.bigTouch}
          onChange={state.setBigTouch}
        />
        <Switch
          label="Safe mode"
          description="Disables themes and anything else that is not essential."
          checked={state.safeMode}
          onChange={state.setSafeMode}
        />
      </Section>
    </div>
  );
}
