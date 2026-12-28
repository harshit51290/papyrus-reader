import { useState, type ReactNode } from 'react';
import { Palette, Trash2, Upload } from 'lucide-react';
import { useAppearance, importFontFile, themeList } from '@/store/appearance';
import { usePrefs } from '@/store/prefs';
import { ThemeBuilder } from '@/components/ThemeBuilder';
import { FONT_STACKS, ICONS_THEMES } from '@/lib/appearance';
import type { ThemeTokens } from '@/lib/theme';

/**
 * The appearance panel (features 882–884, 886, 889–900, 911–925, 932–933).
 *
 * Everything the reader can change about how the app looks, in one place:
 * the theme and the theme builder, the fonts, the layout, the motion, the
 * page, the icons and the night-mode schedule.
 *
 * Every control here writes to a store and every control has a visible
 * label, because a settings panel that has to be guessed at is a settings
 * panel nobody uses.
 */
export function AppearancePanel() {
  return (
    <div className="space-y-8">
      <ThemeSection />
      <FontsSection />
      <LayoutSection />
      <MotionSection />
      <PageSection />
      <IconsSection />
      <NightModeSection />
    </div>
  );
}

/* --------------------------------------------------------------------------
 * Theme
 * -------------------------------------------------------------------------- */

function ThemeSection() {
  const theme = useAppearance((state) => state.theme);
  const customThemes = useAppearance((state) => state.customThemes);
  const setTheme = useAppearance((state) => state.setTheme);
  const deleteCustomTheme = useAppearance((state) => state.deleteCustomTheme);
  const [building, setBuilding] = useState(false);

  const themes = themeList();

  return (
    <Section title="Theme">
      <div className="grid grid-cols-2 gap-2">
        {themes.map((candidate) => (
          <button
            key={candidate.name}
            type="button"
            onClick={() => setTheme(candidate.name)}
            aria-pressed={theme === candidate.name}
            className={[
              'group flex flex-col gap-2 rounded-lg border p-2.5 text-left transition-colors',
              theme === candidate.name
                ? 'border-accent ring-1 ring-accent'
                : 'border-border hover:border-muted-foreground/40',
            ].join(' ')}
          >
            <ThemeSwatch tokens={candidate.tokens} />
            <span className="flex items-center justify-between gap-1 text-xs font-medium">
              <span className="truncate">{candidate.label}</span>
              {candidate.name === theme && <span className="shrink-0 text-accent">On</span>}
            </span>
          </button>
        ))}
      </div>

      {customThemes.length > 0 && (
        <ul className="space-y-1">
          {customThemes.map((candidate) => (
            <li key={candidate.name} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">{candidate.label}</span>
              <button
                type="button"
                onClick={() => deleteCustomTheme(candidate.name)}
                aria-label={`Delete the theme ${candidate.label}`}
                title={`Delete ${candidate.label}`}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}

      {building ? (
        <div className="space-y-4 rounded-lg border border-border p-4">
          <ThemeBuilder onSaved={() => setBuilding(false)} onCancel={() => setBuilding(false)} />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setBuilding(true)}
          className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <Palette className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          Build a theme
        </button>
      )}
    </Section>
  );
}

/**
 * Three stacked bars hinting at a theme's background, surface and accent.
 *
 * The colours come from the theme's own tokens rather than from a table
 * beside them: a table is a second copy of the theme, and it is a copy that
 * drifts the first time a theme is retuned.
 */
function ThemeSwatch({ tokens }: { tokens: ThemeTokens }) {
  return (
    <div
      className="h-10 w-full overflow-hidden rounded border border-border-subtle"
      style={{ backgroundColor: `hsl(${tokens.background})` }}
      aria-hidden
    >
      <div className="flex h-full">
        <div className="w-1/3" style={{ backgroundColor: `hsl(${tokens.surface})` }} />
        <div className="w-1/3" style={{ backgroundColor: `hsl(${tokens.elevated})` }} />
        <div className="w-1/3" style={{ backgroundColor: `hsl(${tokens.accent})` }} />
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * Fonts
 * -------------------------------------------------------------------------- */

function FontsSection() {
  const readingFontStack = useAppearance((state) => state.readingFontStack);
  const uiFontStack = useAppearance((state) => state.uiFontStack);
  const importedFonts = useAppearance((state) => state.importedFonts);
  const setReadingFontStack = useAppearance((state) => state.setReadingFontStack);
  const setUiFontStack = useAppearance((state) => state.setUiFontStack);
  const addImportedFont = useAppearance((state) => state.addImportedFont);
  const removeImportedFont = useAppearance((state) => state.removeImportedFont);

  const [message, setMessage] = useState<string | null>(null);

  const choices = [
    { value: '', label: "The theme's own font" },
    ...FONT_STACKS.map((font) => ({ value: font.stack, label: font.label })),
    ...importedFonts.map((font) => ({ value: font.stack, label: `${font.family} (imported)` })),
  ];

  function handleImport(file: File | undefined) {
    if (!file) return;
    if (typeof URL.createObjectURL !== 'function') {
      setMessage('This browser cannot open a local font file.');
      return;
    }
    const font = importFontFile(file.name, URL.createObjectURL(file));
    if (!font) {
      setMessage('That is not a font the app can use. Choose a .ttf or .otf file.');
      return;
    }
    addImportedFont(font);
    setMessage(`Imported ${font.family}.`);
  }

  return (
    <Section title="Fonts">
      <ChoiceSelect
        label="Reading font"
        value={readingFontStack ?? ''}
        choices={choices}
        onChange={(value) => setReadingFontStack(value === '' ? null : value)}
      />

      <ChoiceSelect
        label="Interface font"
        value={uiFontStack ?? ''}
        choices={choices}
        onChange={(value) => setUiFontStack(value === '' ? null : value)}
      />

      <div className="space-y-1">
        <span className="text-xs font-medium text-muted-foreground">Import a font</span>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">
          <Upload className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          Choose a .ttf or .otf file
          <input
            type="file"
            accept=".ttf,.otf"
            className="sr-only"
            onChange={(event) => {
              handleImport(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          An imported font is available on this machine only. It is not copied anywhere, and it is
          gone when the app restarts unless you import it again.
        </p>
      </div>

      {importedFonts.length > 0 && (
        <ul className="space-y-1">
          {importedFonts.map((font) => (
            <li key={font.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">{font.family}</span>
              <button
                type="button"
                onClick={() => removeImportedFont(font.id)}
                aria-label={`Remove the imported font ${font.family}`}
                title={`Remove ${font.family}`}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}

      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * Layout
 * -------------------------------------------------------------------------- */

function LayoutSection() {
  const sidebarPosition = useAppearance((state) => state.sidebarPosition);
  const sidebarAutoCollapse = useAppearance((state) => state.sidebarAutoCollapse);
  const toolbarPosition = useAppearance((state) => state.toolbarPosition);
  const scrollbarStyle = useAppearance((state) => state.scrollbarStyle);
  const cursorStyle = useAppearance((state) => state.cursorStyle);
  const roundedCorners = useAppearance((state) => state.roundedCorners);

  const setSidebarPosition = useAppearance((state) => state.setSidebarPosition);
  const setSidebarAutoCollapse = useAppearance((state) => state.setSidebarAutoCollapse);
  const setToolbarPosition = useAppearance((state) => state.setToolbarPosition);
  const setScrollbarStyle = useAppearance((state) => state.setScrollbarStyle);
  const setCursorStyle = useAppearance((state) => state.setCursorStyle);
  const setRoundedCorners = useAppearance((state) => state.setRoundedCorners);

  // The density was already in the shared preferences store before this
  // slice, so it stays there rather than being copied into a second store
  // that could disagree with it.
  const density = usePrefs((state) => state.density);
  const setDensity = usePrefs((state) => state.setDensity);

  return (
    <Section title="Layout">
      <RadioGroup
        label="Sidebar position"
        value={sidebarPosition}
        onChange={setSidebarPosition}
        choices={[
          { value: 'left', label: 'Left' },
          { value: 'right', label: 'Right' },
        ]}
      />

      <RadioGroup
        label="Sidebar auto-collapse"
        value={sidebarAutoCollapse}
        onChange={setSidebarAutoCollapse}
        choices={[
          { value: 'never', label: 'Never' },
          { value: 'narrow', label: 'When narrow' },
          { value: 'always', label: 'Always' },
        ]}
      />

      <RadioGroup
        label="Toolbar position"
        value={toolbarPosition}
        onChange={setToolbarPosition}
        choices={[
          { value: 'top', label: 'Top' },
          { value: 'bottom', label: 'Bottom' },
        ]}
      />

      <RadioGroup
        label="Interface density"
        value={density}
        onChange={setDensity}
        choices={[
          { value: 'compact', label: 'Compact' },
          { value: 'comfortable', label: 'Comfortable' },
          { value: 'spacious', label: 'Spacious' },
        ]}
      />

      <RadioGroup
        label="Scrollbar"
        value={scrollbarStyle}
        onChange={setScrollbarStyle}
        choices={[
          { value: 'default', label: 'Default' },
          { value: 'thin', label: 'Thin' },
          { value: 'hidden', label: 'Hidden' },
        ]}
      />

      <RadioGroup
        label="Pointer"
        value={cursorStyle}
        onChange={setCursorStyle}
        choices={[
          { value: 'default', label: 'Default' },
          { value: 'pointer', label: 'Pointer' },
          { value: 'crosshair', label: 'Crosshair' },
          { value: 'text', label: 'Text' },
          { value: 'grab', label: 'Grab' },
        ]}
      />

      <Toggle
        label="Rounded corners"
        checked={roundedCorners}
        onChange={setRoundedCorners}
        note="Off makes every panel and button square."
      />
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * Motion
 * -------------------------------------------------------------------------- */

function MotionSection() {
  const animationSpeed = useAppearance((state) => state.animationSpeed);
  const animationEnabled = useAppearance((state) => state.animationEnabled);
  const setAnimationSpeed = useAppearance((state) => state.setAnimationSpeed);
  const setAnimationEnabled = useAppearance((state) => state.setAnimationEnabled);

  return (
    <Section title="Motion">
      <RadioGroup
        label="Animation speed"
        value={animationSpeed}
        onChange={setAnimationSpeed}
        choices={[
          { value: 'fast', label: 'Fast' },
          { value: 'normal', label: 'Normal' },
          { value: 'slow', label: 'Slow' },
        ]}
      />

      <Toggle
        label="Animations"
        checked={animationEnabled}
        onChange={setAnimationEnabled}
        note="Off stops every transition the app declares."
      />

      <p className="text-xs text-muted-foreground">
        If your operating system asks for reduced motion, the app honours that whatever this says.
        Turning animations off here is for readers who want them off on a system that does not ask.
      </p>
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * Page
 * -------------------------------------------------------------------------- */

function PageSection() {
  const pageShadow = useAppearance((state) => state.pageShadow);
  const texture = useAppearance((state) => state.texture);
  const transparency = useAppearance((state) => state.transparency);
  const progressBarStyle = useAppearance((state) => state.progressBarStyle);
  const alwaysShowPageNumbers = useAppearance((state) => state.alwaysShowPageNumbers);
  const coverKind = useAppearance((state) => state.coverKind);
  const coverQuality = useAppearance((state) => state.coverQuality);

  const setPageShadow = useAppearance((state) => state.setPageShadow);
  const setTexture = useAppearance((state) => state.setTexture);
  const setTransparency = useAppearance((state) => state.setTransparency);
  const setProgressBarStyle = useAppearance((state) => state.setProgressBarStyle);
  const setAlwaysShowPageNumbers = useAppearance((state) => state.setAlwaysShowPageNumbers);
  const setCoverKind = useAppearance((state) => state.setCoverKind);
  const setCoverQuality = useAppearance((state) => state.setCoverQuality);

  return (
    <Section title="Page">
      <RadioGroup
        label="Page shadow"
        value={pageShadow}
        onChange={setPageShadow}
        choices={[
          { value: 'none', label: 'None' },
          { value: 'soft', label: 'Soft' },
          { value: 'medium', label: 'Medium' },
          { value: 'strong', label: 'Strong' },
        ]}
      />

      <RadioGroup
        label="Background texture"
        value={texture}
        onChange={setTexture}
        choices={[
          { value: 'none', label: 'None' },
          { value: 'paper', label: 'Paper grain' },
          { value: 'linen', label: 'Linen' },
        ]}
      />

      <Toggle
        label="Translucent surfaces"
        checked={transparency}
        onChange={setTransparency}
        note="Blurs what is behind the panels. Off by default: a blurred backdrop over text costs
        readability."
      />

      <RadioGroup
        label="Reading progress"
        value={progressBarStyle}
        onChange={setProgressBarStyle}
        choices={[
          { value: 'none', label: 'None' },
          { value: 'bar', label: 'Bar' },
          { value: 'label', label: 'Bar and label' },
          { value: 'percentage', label: 'Percentage' },
        ]}
      />

      <Toggle
        label="Always show page numbers"
        checked={alwaysShowPageNumbers}
        onChange={setAlwaysShowPageNumbers}
      />

      <RadioGroup
        label="Cover shape"
        value={coverKind}
        onChange={setCoverKind}
        choices={[
          { value: 'book', label: 'Book' },
          { value: 'a4', label: 'A4' },
          { value: 'square', label: 'Square' },
        ]}
      />

      <RadioGroup
        label="Cover quality"
        value={coverQuality}
        onChange={setCoverQuality}
        choices={[
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
        ]}
      />
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * Icons
 * -------------------------------------------------------------------------- */

function IconsSection() {
  const iconTheme = useAppearance((state) => state.iconTheme);
  const setIconTheme = useAppearance((state) => state.setIconTheme);

  return (
    <Section title="Icons">
      <RadioGroup
        label="Icon theme"
        value={iconTheme}
        onChange={setIconTheme}
        choices={ICONS_THEMES.map((definition) => ({
          value: definition.id,
          label: definition.label,
        }))}
      />
      <p className="text-xs text-muted-foreground">
        {ICONS_THEMES.find((definition) => definition.id === iconTheme)?.note}
      </p>
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * Night mode
 * -------------------------------------------------------------------------- */

function NightModeSection() {
  const nightModeEnabled = useAppearance((state) => state.nightModeEnabled);
  const nightModeStart = useAppearance((state) => state.nightModeStart);
  const nightModeEnd = useAppearance((state) => state.nightModeEnd);
  const setNightModeEnabled = useAppearance((state) => state.setNightModeEnabled);
  const setNightModeWindow = useAppearance((state) => state.setNightModeWindow);

  return (
    <Section title="Night mode">
      <Toggle
        label="Switch to a dark theme at night"
        checked={nightModeEnabled}
        onChange={setNightModeEnabled}
      />

      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-xs font-medium text-muted-foreground">From</span>
          <input
            type="number"
            min={0}
            max={23}
            value={nightModeStart}
            onChange={(event) =>
              setNightModeWindow({ start: Number(event.target.value), end: nightModeEnd })
            }
            className="w-16 rounded-md border border-border bg-surface px-2 py-1 text-sm tabular-nums text-foreground"
          />
        </label>

        <label className="flex items-center gap-2 text-sm">
          <span className="text-xs font-medium text-muted-foreground">Until</span>
          <input
            type="number"
            min={0}
            max={23}
            value={nightModeEnd}
            onChange={(event) =>
              setNightModeWindow({ start: nightModeStart, end: Number(event.target.value) })
            }
            className="w-16 rounded-md border border-border bg-surface px-2 py-1 text-sm tabular-nums text-foreground"
          />
        </label>
      </div>

      <p className="text-xs text-muted-foreground">
        Hours of the day, on the clock. A theme you built is never overwritten by the schedule.
      </p>
    </Section>
  );
}

/* --------------------------------------------------------------------------
 * The small pieces every section is built from
 * -------------------------------------------------------------------------- */

/** A titled block of settings. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** One choice in a group. */
interface Choice<T extends string> {
  value: T;
  label: string;
}

/** A row of mutually exclusive buttons. */
function RadioGroup<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: readonly Choice<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        className="inline-flex flex-wrap rounded-lg border border-border p-0.5"
      >
        {choices.map((choice) => (
          <button
            key={choice.value}
            type="button"
            role="radio"
            aria-checked={value === choice.value}
            onClick={() => onChange(choice.value)}
            className={[
              'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              value === choice.value
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground',
            ].join(' ')}
          >
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A dropdown of choices. */
function ChoiceSelect({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: string;
  choices: readonly Choice<string>[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <select
        value={value}
        onChange={(event) => {
          const match = choices.find((choice) => choice.value === event.target.value);
          if (match) onChange(match.value);
        }}
        className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-foreground"
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A switch, with an optional note under it. */
function Toggle({
  label,
  checked,
  onChange,
  note,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  note?: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 accent-accent"
      />
      <span>
        {label}
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
    </label>
  );
}
