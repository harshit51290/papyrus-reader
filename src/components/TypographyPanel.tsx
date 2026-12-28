import { useId } from 'react';
import { Hand, MousePointer2, ScanSearch } from 'lucide-react';
import {
  DIM_BACKGROUND_MAX,
  DIM_BACKGROUND_MIN,
  LETTER_SPACING_MAX,
  LETTER_SPACING_MIN,
  LINE_HEIGHT_MAX,
  LINE_HEIGHT_MIN,
  PARAGRAPH_SPACING_MAX,
  PARAGRAPH_SPACING_MIN,
  POINTER_TOOLS,
  READING_FONTS,
  WORD_SPACING_MAX,
  WORD_SPACING_MIN,
  pointerToolHint,
  pointerToolLabel,
  readingFontLabel,
  type PointerTool,
  type ReadingFont,
  type Typography,
} from '@/lib/readerWindow';

/**
 * The reading typography and the pointer tools (features 41–46, 66–68).
 *
 * ## What the typography actually changes
 *
 * The reading font, the line height and the spacing apply to the **text
 * layer** — the transparent, selectable text laid over the painted page — and
 * not to the painted page itself. PDF.js positions every run from the
 * document's own font metrics, so the words on the page stay exactly as the
 * author drew them; what moves is the selection box and the reading aids
 * built on it.
 *
 * That is worth saying out loud, because a reader who picks a different face
 * and sees the page unchanged has otherwise been told a lie by omission.
 *
 * ## Why paragraph spacing says so
 *
 * A PDF's lines are placed by the document, not by the reader, so extra space
 * between paragraphs cannot be inserted without re-flowing the text — which
 * is the reflowable reader, a different feature. The control is here because
 * the setting is real and is carried with the rest of the typography; the
 * note under it says what it does today.
 *
 * ## It holds no state
 *
 * The panel takes the typography and reports every change upward, so the
 * persisted state stays owned by the store. That is the same contract the
 * reading-modes strip keeps.
 */
export interface TypographyPanelProps {
  /** The typography in force. */
  readonly typography: Typography;
  /** Called with the whole record whenever one part of it changes. */
  readonly onTypographyChange: (typography: Typography) => void;
  /** The pointer tool in force. */
  readonly pointerTool: PointerTool;
  /** Called when the reader picks another tool. */
  readonly onPointerToolChange: (tool: PointerTool) => void;
  /** Called when the reader closes the panel. */
  readonly onClose?: () => void;
}

export function TypographyPanel({
  typography,
  onTypographyChange,
  pointerTool,
  onPointerToolChange,
  onClose,
}: TypographyPanelProps) {
  const fontGroupId = useId();
  const toolGroupId = useId();

  return (
    <div className="space-y-4" role="region" aria-label="Reading typography">
      <section>
        <div className="mb-1 flex items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Typography</h3>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close typography panel"
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              ×
            </button>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          These change the text layer — the selectable text over the page — not the painted page.
          PDF.js sets every line from the document’s own font metrics, so the words stay as the
          author drew them; what moves is the selection.
        </p>

        <Slider
          label="Line height"
          value={typography.lineHeight}
          min={LINE_HEIGHT_MIN}
          max={LINE_HEIGHT_MAX}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(lineHeight) => onTypographyChange({ ...typography, lineHeight })}
        />

        <div className="py-1.5">
          <span id={fontGroupId} className="block text-xs font-medium text-foreground">
            Reading font
          </span>
          <div
            role="radiogroup"
            aria-labelledby={fontGroupId}
            className="mt-1 flex flex-wrap gap-1.5"
          >
            {READING_FONTS.map((font: ReadingFont) => (
              <button
                key={font}
                type="button"
                role="radio"
                aria-checked={typography.fontFamily === font}
                onClick={() => onTypographyChange({ ...typography, fontFamily: font })}
                className={[
                  'rounded-md border px-2 py-1 text-xs transition-colors',
                  typography.fontFamily === font
                    ? 'border-accent bg-accent/10 text-accent'
                    : 'border-border text-muted-foreground hover:text-foreground',
                ].join(' ')}
              >
                {readingFontLabel(font)}
              </button>
            ))}
          </div>
        </div>

        <Slider
          label="Letter spacing"
          value={typography.letterSpacing}
          min={LETTER_SPACING_MIN}
          max={LETTER_SPACING_MAX}
          step={0.01}
          format={(value) => `${value.toFixed(2)} em`}
          onChange={(letterSpacing) => onTypographyChange({ ...typography, letterSpacing })}
        />

        <Slider
          label="Word spacing"
          value={typography.wordSpacing}
          min={WORD_SPACING_MIN}
          max={WORD_SPACING_MAX}
          step={0.01}
          format={(value) => `${value.toFixed(2)} em`}
          onChange={(wordSpacing) => onTypographyChange({ ...typography, wordSpacing })}
        />

        <div className="opacity-60">
          <Slider
            label="Paragraph spacing (reflow mode only)"
            value={typography.paragraphSpacing}
            min={PARAGRAPH_SPACING_MIN}
            max={PARAGRAPH_SPACING_MAX}
            step={0.05}
            format={(value) => `${value.toFixed(2)} em`}
            onChange={(paragraphSpacing) => onTypographyChange({ ...typography, paragraphSpacing })}
          />
          <p className="pb-1 text-xs text-muted-foreground">
            Paragraph spacing needs a reader that re-flows the text; fixed-layout PDF lines cannot
            move.
          </p>
        </div>

        <Slider
          label="Dim the area around the page"
          value={typography.dimBackground}
          min={DIM_BACKGROUND_MIN}
          max={DIM_BACKGROUND_MAX}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(dimBackground) => onTypographyChange({ ...typography, dimBackground })}
        />
      </section>

      <section className="border-t border-border pt-3">
        <h3 id={toolGroupId} className="mb-1 text-xs font-medium text-muted-foreground">
          Pointer
        </h3>

        <div role="radiogroup" aria-labelledby={toolGroupId} className="flex flex-wrap gap-1.5">
          {POINTER_TOOLS.map((tool) => (
            <button
              key={tool}
              type="button"
              role="radio"
              aria-checked={pointerTool === tool}
              onClick={() => onPointerToolChange(tool)}
              className={[
                'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                pointerTool === tool
                  ? 'border-accent bg-accent/10 text-accent'
                  : 'border-border text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <PointerIcon tool={tool} />
              {pointerToolLabel(tool)}
            </button>
          ))}
        </div>

        <p className="pt-1.5 text-xs text-muted-foreground">{pointerToolHint(pointerTool)}</p>
      </section>
    </div>
  );
}

/** The icon for a pointer tool. */
function PointerIcon({ tool }: { tool: PointerTool }) {
  const className = 'h-3.5 w-3.5';

  switch (tool) {
    case 'select':
      return <MousePointer2 className={className} strokeWidth={1.5} aria-hidden />;
    case 'pan':
      return <Hand className={className} strokeWidth={1.5} aria-hidden />;
    case 'marquee':
      return <ScanSearch className={className} strokeWidth={1.5} aria-hidden />;
    default: {
      const _exhaustive: never = tool;
      return _exhaustive;
    }
  }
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
  /** Writes the value with its unit, because a bare number says nothing. */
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
