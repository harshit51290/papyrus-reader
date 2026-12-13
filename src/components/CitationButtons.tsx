import { useState } from 'react';
import toast from 'react-hot-toast';
import { CITATION_STYLES, formatCitation, type CitationStyle } from '@/lib/highlightExport';

/**
 * Feature 507: citation auto-copy, one button per style.
 *
 * Each button copies the in-text citation for the highlight on one page:
 * surname, year, page, in the shape of the style. The author comes from the
 * document's own properties and the year from nowhere — PDF metadata carries
 * no publication year, so the citation says `n.d.` rather than inventing
 * one. That is the honest output, not a bug.
 *
 * The clipboard can refuse (insecure origin, denied permission), so the
 * failure lands as a toast that names it, never as a silent button.
 */
export interface CitationButtonsProps {
  /** The document's author, from its own metadata. Empty when unknown. */
  author: string;
  /** The publication year, or null when the work does not carry one. */
  year: number | string | null;
  /** The page the highlight is on. */
  page: number;
}

async function copyCitation(text: string, styleLabel: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${styleLabel} citation copied`);
  } catch {
    toast.error('Could not reach the clipboard');
  }
}

export function CitationButtons({ author, year, page }: CitationButtonsProps) {
  const [busy, setBusy] = useState<CitationStyle | null>(null);

  return (
    <span className="flex items-center gap-0.5" aria-label="Citation styles">
      {CITATION_STYLES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          disabled={busy !== null}
          onClick={() => {
            setBusy(id);
            void copyCitation(formatCitation({ author, year, page }, id), label).finally(() =>
              setBusy(null),
            );
          }}
          aria-label={`Copy ${label} citation, page ${page}`}
          title={`Copy ${label} citation`}
          className="rounded border border-border px-1 py-0.5 text-[9px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {label}
        </button>
      ))}
    </span>
  );
}
