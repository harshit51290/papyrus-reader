import { useMemo, useState } from 'react';
import { AlertTriangle, Check, RotateCcw, Save } from 'lucide-react';
import { useAppearance } from '@/store/appearance';
import {
  assertReadable,
  deriveTheme,
  findTheme,
  themeNameConflict,
  themeToDerivation,
  type ThemeDefinition,
  type ThemeDerivation,
  type ThemeTokens,
} from '@/lib/theme';

/**
 * The custom theme builder (features 882, 883).
 *
 * Four knobs, not a colour picker over every token: a base hue, a
 * saturation, an accent hue and light or dark. Everything else is derived,
 * and the derivation is checked for contrast before the theme can be saved.
 * A picker that let the reader choose sixteen colours independently would
 * produce sixteen unreadable themes, and the reader could not tell which
 * part was wrong.
 *
 * The preview is a mock of the reading surface — a page, a heading, body
 * text, a button and a highlighted passage — because the question a reader
 * is asking is not "what colour is this" but "can I read this".
 */
export function ThemeBuilder({
  onSaved,
  onCancel,
}: {
  onSaved?: (name: string) => void;
  onCancel?: () => void;
}) {
  const theme = useAppearance((state) => state.theme);
  const customThemes = useAppearance((state) => state.customThemes);
  const saveCustomTheme = useAppearance((state) => state.saveCustomTheme);
  const setTheme = useAppearance((state) => state.setTheme);

  const current = findTheme(theme, customThemes);

  const [knobs, setKnobs] = useState<ThemeDerivation>(() =>
    current
      ? themeToDerivation(current.tokens)
      : { baseHue: 40, saturation: 30, accentHue: 24, mode: 'light' },
  );
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const tokens = useMemo(() => deriveTheme(knobs), [knobs]);
  const report = useMemo(() => assertReadable(tokens), [tokens]);

  function handleReset() {
    if (!current) return;
    setKnobs(themeToDerivation(current.tokens));
    setMessage(null);
  }

  function handleSave() {
    const conflict = themeNameConflict(name);
    if (conflict) {
      setMessage(conflict);
      return;
    }
    if (!report.ok) {
      setMessage('This theme is not readable yet. Fix the contrast first.');
      return;
    }

    const trimmed = name.trim();
    const replacing = customThemes.some((theme) => theme.name === trimmed);
    const theme: ThemeDefinition = { name: trimmed, label: trimmed, tokens };

    saveCustomTheme(theme);
    setTheme(trimmed);
    setMessage(
      replacing
        ? `Replaced "${trimmed}". There is still only one theme by that name.`
        : `Saved "${trimmed}". It is now the theme on screen.`,
    );
    onSaved?.(trimmed);
  }

  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium">Build a theme</h4>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close theme builder"
              className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Cancel
            </button>
          )}
        </div>

        <Slider
          id="theme-base-hue"
          label="Base hue"
          value={knobs.baseHue}
          min={0}
          max={360}
          step={1}
          suffix="°"
          onChange={(baseHue) => setKnobs((state) => ({ ...state, baseHue }))}
        />

        <Slider
          id="theme-saturation"
          label="Saturation"
          value={knobs.saturation}
          min={0}
          max={100}
          step={1}
          suffix="%"
          onChange={(saturation) => setKnobs((state) => ({ ...state, saturation }))}
        />

        <Slider
          id="theme-accent-hue"
          label="Accent hue"
          value={knobs.accentHue}
          min={0}
          max={360}
          step={1}
          suffix="°"
          onChange={(accentHue) => setKnobs((state) => ({ ...state, accentHue }))}
        />

        <fieldset className="space-y-1">
          <legend className="text-xs font-medium text-muted-foreground">Light or dark</legend>
          <div
            role="radiogroup"
            aria-label="Light or dark"
            className="inline-flex rounded-lg border border-border p-0.5"
          >
            {(['light', 'dark'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={knobs.mode === mode}
                onClick={() => setKnobs((state) => ({ ...state, mode }))}
                className={[
                  'rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors',
                  knobs.mode === mode
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {mode}
              </button>
            ))}
          </div>
        </fieldset>
      </section>

      <section className="space-y-2">
        <h4 className="text-sm font-medium">Preview</h4>
        <ThemePreview tokens={tokens} />
      </section>

      <section className="space-y-2">
        <h4 className="text-sm font-medium">Contrast</h4>
        {report.ok ? (
          <p className="flex items-center gap-2 text-xs text-success">
            <Check className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            Every pair the reader sees clears the WCAG AA bar.
          </p>
        ) : (
          <ul className="space-y-1">
            {report.failures.map((failure) => (
              <li key={failure} className="flex items-start gap-2 text-xs text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden />
                {failure}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">Theme name</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="My reading theme"
            className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground placeholder:text-muted-foreground"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={!report.ok || name.trim().length === 0}
            className="inline-flex items-center gap-2 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-40"
          >
            <Save className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            Save theme
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            Reset to {current ? current.label : 'the current theme'}
          </button>
        </div>

        {message && (
          <p role="status" className="text-xs text-muted-foreground">
            {message}
          </p>
        )}
      </section>
    </div>
  );
}

/**
 * A mock of the reading surface, in the candidate theme.
 *
 * The colours are runtime values, so they are inline styles rather than
 * semantic tokens: a token would show the *current* theme, not the one being
 * built.
 */
function ThemePreview({ tokens }: { tokens: ThemeTokens }) {
  return (
    <div
      className="rounded-lg border border-border-subtle p-3"
      style={{ backgroundColor: `hsl(${tokens.background})` }}
    >
      <div
        className="rounded-md border p-3"
        style={{ backgroundColor: `hsl(${tokens.surface})`, borderColor: `hsl(${tokens.border})` }}
      >
        <p className="text-xs font-medium" style={{ color: `hsl(${tokens.mutedForeground})` }}>
          Chapter one
        </p>
        <p className="mt-1 text-sm font-semibold" style={{ color: `hsl(${tokens.foreground})` }}>
          The heading, in the ink the body text uses
        </p>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: `hsl(${tokens.foreground})` }}>
          Body text is the thing a reader looks at for an hour at a time. It is set here in the
          foreground colour, at the size it will actually be, so a theme that is hard to read looks
          hard to read here rather than in a swatch.
        </p>
        <p className="mt-2 text-xs" style={{ color: `hsl(${tokens.mutedForeground})` }}>
          A quiet caption, in the muted colour.
        </p>
        <p className="mt-2 text-xs" style={{ color: `hsl(${tokens.foreground})` }}>
          A highlighted passage,{' '}
          <mark
            className="rounded-sm px-0.5"
            style={{
              backgroundColor: `hsl(${tokens.warning})`,
              color: `hsl(${tokens.foreground})`,
            }}
          >
            like this one
          </mark>
          , has to stay readable too.
        </p>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className="mt-3 rounded-md px-2.5 py-1 text-xs font-medium"
          style={{
            backgroundColor: `hsl(${tokens.accent})`,
            color: `hsl(${tokens.accentForeground})`,
          }}
        >
          An accent button
        </button>
      </div>
    </div>
  );
}

/** A labelled slider with its value beside the label. */
function Slider({
  id,
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-1">
      <label
        htmlFor={id}
        className="flex items-center justify-between text-xs font-medium text-muted-foreground"
      >
        <span>{label}</span>
        <span className="tabular-nums">
          {value}
          {suffix}
        </span>
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full accent-accent"
      />
    </div>
  );
}
