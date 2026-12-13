import { usePrefs } from '@/store/prefs';
import { useAppearance } from '@/store/appearance';
import { PAGE_TINT_LABELS, PAGE_TINTS, resolveTint, type PageTint } from '@/lib/pageTint';

/**
 * How pages are recoloured to match the theme (features 885, 160).
 *
 * Shows what the reader is actually getting: `auto` displays the tint it
 * resolves to for the current theme, because "Auto" on its own is a promise with
 * no visible content, and the whole question here is what the page will look
 * like.
 */
export function PageTintPicker() {
  const { pageTint, setPageTint } = usePrefs();
  // The theme is owned by the appearance store, and the reader's own themes
  // are in there too — a theme they built can be dark, and a white page
  // glaring in a dark room is the problem this picker exists to prevent.
  const theme = useAppearance((state) => state.theme);
  const customThemes = useAppearance((state) => state.customThemes);
  const resolved = resolveTint(theme, pageTint, customThemes);
  const inverted = resolved === 'invert';

  return (
    // `role="group"` so the radiogroup inside is programmatically tied to a
    // label. A `<section>` with only `aria-labelledby` is a landmark, and its
    // name does not become the accessible name of the radiogroup — so a screen
    // reader would announce four bare radios with no question attached.
    <section role="group" aria-labelledby="page-tint-heading" className="mt-5">
      <h3 id="page-tint-heading" className="mb-2 text-xs font-medium">
        Page appearance
      </h3>

      <div role="radiogroup" aria-labelledby="page-tint-heading" className="flex gap-1.5">
        <TintOption
          active={pageTint === 'auto'}
          label="Auto"
          // Naming the resolved value is the point: this is the only place the
          // reader can see what a dark theme is about to do to their pages.
          detail={PAGE_TINT_LABELS[resolved]}
          onClick={() => setPageTint('auto')}
        />
        {PAGE_TINTS.map((tint: PageTint) => (
          <TintOption
            key={tint}
            active={pageTint === tint}
            label={PAGE_TINT_LABELS[tint]}
            onClick={() => setPageTint(tint)}
          />
        ))}
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        {inverted
          ? 'Text pages are recoloured so white paper does not glare against a dark theme. Any page containing an image or diagram is left exactly as the author drew it, so artwork keeps its colours.'
          : resolved === 'sepia'
            ? 'A warm wash over each page without images. Softer than the original, but no longer a faithful reproduction.'
            : 'Pages are shown exactly as the document defines them.'}
      </p>
    </section>
  );
}

function TintOption({
  active,
  label,
  detail,
  onClick,
}: {
  active: boolean;
  label: string;
  /** Extra line for the Auto option: the tint it currently resolves to. */
  detail?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={[
        'flex-1 rounded-md border px-2 py-1.5 text-left transition-colors',
        active
          ? 'border-accent bg-accent/10 text-accent'
          : 'border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground',
      ].join(' ')}
    >
      <span className="block text-xs font-medium">{label}</span>
      {detail && <span className="block text-[10px] opacity-75">{detail}</span>}
    </button>
  );
}
