import { useEffect } from 'react';
import { Download, HardDrive, Mic, WifiOff } from 'lucide-react';
import logoUrl from '../assets/logo.png';

/**
 * The first-run welcome (features 1015, 1019).
 *
 * ## What this screen is for
 *
 * A reader who opens a PDF reader for the first time has three questions
 * and no way to answer them: does it work without an internet connection,
 * what is the voice pack, and will this machine be fast enough. All three
 * are answered here, in the order they are usually asked.
 *
 * ## The hardware table is a table, not a measurement
 *
 * The requirements below are what the app *needs*. They are not a reading
 * of the machine the reader is on: Papyrus does not inspect the hardware, so
 * it could not tell them whether this computer qualifies even if it wanted
 * to. Saying so is the honest thing, and it is said in the screen itself
 * rather than only in a comment.
 */

/** One row of the hardware table. */
interface Requirement {
  /** What the reader wants to do. */
  want: string;
  /** What that needs. */
  needs: string;
}

/**
 * What each capability needs.
 *
 * Static on purpose. A row that claimed to be a measurement would be a
 * number nobody could check.
 */
const HARDWARE_REQUIREMENTS: readonly Requirement[] = [
  {
    want: 'Read, search and annotate',
    needs: 'Any computer from the last ten years works.',
  },
  {
    want: 'Hear the document read aloud',
    needs:
      'A fairly new computer with about 4 GB of memory. The voice itself is a small, one-time download.',
  },
  {
    want: 'Hear it even more smoothly',
    needs:
      'A stronger computer with a gaming graphics card, on Windows or macOS. Most people never need this.',
  },
];

export function WelcomeScreen({ onFinish }: { onFinish?: () => void }) {
  useEffect(() => {
    if (!onFinish) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onFinish();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onFinish]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Papyrus Reader"
      className="flex h-full flex-col overflow-y-auto bg-surface px-6 py-8 text-foreground"
    >
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <header className="space-y-2">
          {/*
            An `h2`, not an `h1`.

            The welcome is a dialog laid over the shell, and the shell already
            has the page's one `h1` — the document's title. Two `h1`s on one
            screen is two top-level headings, which is what the heading
            outline is for and what a screen reader walks through first. The
            welcome names itself with the dialog's accessible label instead.
          */}
          <h2 className="flex items-center gap-2 text-xl font-medium">
            <img src={logoUrl} alt="" aria-hidden className="h-6 w-6 rounded-md" />
            Papyrus Reader
          </h2>
          <p className="text-sm text-muted-foreground">
            A PDF reader that keeps your documents on your own machine.
          </p>
        </header>

        {/* ── What it does ─────────────────────────────────────────────── */}
        <section className="space-y-2">
          <h2 className="text-sm font-medium">What it does</h2>
          <ul className="space-y-1.5 text-sm text-muted-foreground">
            <li>
              Opens PDFs with selectable, searchable text — the text is really there, not a picture
              of text.
            </li>
            <li>
              Searches every document in your library at once, including inside the pages you have
              imported.
            </li>
            <li>
              Keeps your highlights, bookmarks and notes beside the page they belong to, and finds
              them again by the words you highlighted.
            </li>
            <li>Reads a document aloud, and moves the highlight along with the voice.</li>
          </ul>
        </section>

        {/* ── Offline ──────────────────────────────────────────────────── */}
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <WifiOff className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            It works without an internet connection
          </h2>
          <p className="text-sm text-muted-foreground">
            Your documents, your notes and your reading history never leave this machine. Nothing is
            uploaded, and there is no account to create. The only thing that ever needs the internet
            is downloading the voice pack, and only if you ask for it.
          </p>
        </section>

        {/* ── The voice pack ───────────────────────────────────────────── */}
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <Mic className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            What the voice pack is
          </h2>
          <p className="text-sm text-muted-foreground">
            Think of the voice pack as the voice itself — a small program that turns the words on
            the page into sound. The main voice is only about 8.5 MB, and it downloads once, the
            first time you ask to hear something read aloud. Until then Papyrus is a perfectly good
            silent reader, and nothing downloads unless you choose it.
          </p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
            It comes from the internet, and the app checks it carefully before putting it on your
            computer.
          </p>
        </section>

        {/* ── The hardware ─────────────────────────────────────────────── */}
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <HardDrive className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            What your computer needs
          </h2>
          <table className="w-full text-left text-sm">
            <caption className="sr-only">What each capability needs</caption>
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="font-normal">
                  If you want to
                </th>
                <th scope="col" className="font-normal">
                  You need
                </th>
              </tr>
            </thead>
            <tbody>
              {HARDWARE_REQUIREMENTS.map((row) => (
                <tr key={row.want} className="align-top">
                  <th scope="row" className="py-1.5 pr-3 font-normal text-foreground">
                    {row.want}
                  </th>
                  <td className="py-1.5 text-muted-foreground">{row.needs}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-muted-foreground">
            This is only a rough guide — the app never checks your computer. If listening sounds
            rough, adding the voice pack is the first thing to try.
          </p>
        </section>

        <div className="pt-2">
          <button
            type="button"
            onClick={() => onFinish?.()}
            className="rounded-md border border-border bg-elevated px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-muted"
          >
            Start reading
          </button>
        </div>
      </div>
    </div>
  );
}
