# Papyrus Reader

Cross-platform, offline-first PDF reader with audiobook narration, a built-in

**Website:** https://harshit51290.github.io/papyrus-reader-releases/ · **Repository:** https://github.com/harshit51290/papyrus-reader

**Reporting an issue:** open Settings → System → Log → _Build issue report_, then _Copy report_. The report is generated locally, redacts emails, home directories and tokens, and is never uploaded. Paste it into a GitHub issue together with what you expected and what happened. A local install id at the bottom lets us match repeat reports without identifying you.

| Rust core (Tauri 2 shell, DB, services, commands) | 1,123 tests, clippy clean, fmt clean |
| Frontend (shell, stores, viewer, panels) | 2,889 tests across 151 files |
| Browser suite (Playwright, real Chromium) | 131 tests |
| Blueprint coverage | 780 of 1,005 features carry an honest claim |
| Design system ("Calm Paper", 10 themes) | Tokens, a theme builder, a picker |
| PDF import (dialog, metadata, dedupe, hash) | Working |
| PDF rendering (PDF.js, HiDPI canvas) | Single + continuous + spread, virtualised |
| Layout modes as a discriminated union | Working |
| Overview grid (84) | Working |
| Scroll minimap (147-149) | Working |
| Selectable text layer (51-53) | Working, aligned to glyphs |
| Highlights / annotations (451-502) | Working, E2E-verified geometry |
| Ink, shapes, stamps, signatures (461-474) | Working |
| Bookmarks + reading position (508-517) | Working |
| Full-text search, single document | Working, FTS5 + porter stemming |
| Library-wide search, metadata search (546-548) | Working |
| Saved searches + search history (555, 556) | Working, persisted |
| Boolean, phrase and proximity search (557-559) | Working |
| Field search `author:smith` (561) | Working |
| Full-text search panel (541-598) | Working: options, snippets, saved searches, index |
| Navigation: zoom field, scrubber, history (12-88)| Working |
| Status bar, compact and zen modes (150-159) | Working |
| Page transitions, typography, pointer tools (30-68)| Working |
| Recently opened documents (2, 3) | Working |
| Printing: the document, a page, a range (101-108)| Working |
| Document properties and permissions (109-114) | Working |
| Document analysis without a model (702-719) | Working, local and deterministic |
| Study tools: exercises, focus, assessments (765-830)| Working, deterministic, no model |
| Export formats: Obsidian, ENEX, BibTeX (952-968) | Working |
| Command palette (577-581) | Working, E2E-verified |
| **Read-aloud narration (251-305)** | **Working end to end. Real weights, real audio.** |
| Pronunciation dictionary, narration export (308-331)| Working |
| Dictionary (361-399) | Working |
| Saved words, decks, SM-2 review (401-432) | Working |
| Notes app (518-532) | Working, Markdown + wiki links + backlinks |
| Library: collections, tags, trash, streaks (161-241)| Working |
| Study dashboard (762-815) | Working, streaks, heatmap, mastery estimate |
| Reading modes (132-146) | Working, RSVP speed reader, bionic, focus |
| Accessibility and health (831-873) | Working, focus ruler, chords, reminders |
| Appearance and themes (881-940) | Working, 10 themes + a theme builder |

### Is the blueprint done?

No. `npm run plan:coverage` is the honest answer, and it is a command rather
than a promise:

```
780 of 1005 blueprint features carry a source claim (77.6%)
```

A claim is a feature number written into a source comment, in the house style
(`feature 451`, `features 508–517`). It says a developer said this file
implements that feature. It does **not** say the implementation works — the
test suites answer that, and the ledger is a separate question on purpose.

**The ledger was over-claiming and has been corrected.** It used to read 366,
because a `361–444` range in the dictionary's wire types counted 84 features it
did not implement, and a `761–810` range in the flashcards service counted 50
more. Those markers now name only what is actually built. The comparable
starting figure was 190.

`docs/PLAN-COVERAGE.md` is the generated report: every feature, whether it is
claimed, and where the claim is. `node scripts/plan-coverage.mjs --write`
regenerates it, and the number in it is never typed by hand.

**The features that are _not_ claimed are also accounted for.**
`docs/OPEN-DECISIONS.md` lists them and says why each one is waiting: an OCR
engine this machine does not have, a language model that would have to be
downloaded, a platform integration, or an account that is not this
repository's to make. A feature that cannot be built is **reported, not
stubbed** — a button that renders and does nothing costs the reader a click
and teaches them that the app lies.

## What the reader gets today

### Reading

- **Import** a PDF through the native dialog. The content is hashed (SHA-256)
  so re-importing the same file refreshes rather than duplicates, and different
  bytes at a known path are rejected instead of silently overwriting.
- **Three layout strategies, one of them a union.** Single page, continuous
  vertical scroll and the overview grid are members of `LayoutMode`, a
  discriminated union, rather than three booleans that must agree with each
  other. Two-page spread and right-to-left are modifiers on the page strategy,
  not strategies of their own, so "continuous scroll with a spread" cannot be
  written. See [Layout mode](#layout-mode).
- Continuous mode is **virtualised**: page heights are measured up front so the
  scrollbar is truthful, and only pages near the viewport render. A 583-page
  book opens without rendering 583 canvases.
- **The text is real text.** A transparent, selectable layer sits over the
  painted canvas on every page. Selecting raises a toolbar: copy the passage,
  copy it as a quote attributed to the document and page, send the word to the
  dictionary, or read it aloud.
- **Two-page book spread** (9–11). Page 1 opens alone as the cover, pages then
  pair (2, 3), (4, 5), …, and right-to-left books mirror the placement without
  renumbering.
- **Rotation** (20–22) via the toolbar or `[` and `]`, with landscape pages
  optionally stood upright. The angle comes from the page's published total
  rotation, so a turned page keeps its text layer aligned with its glyphs.
- **Reading modes** (132–146). A speed reader that shows one to three words at
  a time with the optimal recognition point marked; bionic reading, with the
  intensity adjustable; focus mode, which dims everything but the paragraph
  being read; and a reading-time estimate computed against the reader's own
  measured speed.
- **The sentence being read is lit on the page** (296). The mapping from the
  page's plain text to the runs the reader sees is built in the same pass that
  builds the text, so the voice and the highlight cannot disagree by a word.

### The library

- Collections, nested, with colour and icon. Tags, multi-tag, coloured and
  filterable. Ratings, read status, favourites, pinning.
- Filters and sorts that combine: status, collection, tag, author, date added,
  date read, size, page count, progress, rating.
- Grid, list and table views, with a virtualised list that handles a hundred
  thousand documents.
- A trash, so a deleted document can be restored, and a permanent delete that
  asks first.
- Duplicate detection by content hash, with a merge that moves the loser's
  annotations and bookmarks to the keeper **in one transaction**.

### Notes

A notes app (518–532): capture a thought about the page, write it in Markdown
with a live preview, link notes to each other with `[[Wiki Links]]`, and see
which notes link _back_ at the one being read. Templates (meeting, study,
summary, daily), a daily note that is the same note every day, pinning, todos
parsed out of the body, a word count, a Zettelkasten id, a graph view, and
export to one Markdown file.

### Study

A study dashboard (762–815): cards due today, a streak, a daily goal ring, a
twelve-week review heatmap, the cards the reader keeps forgetting, an estimate
of how long a deck still needs before every card in it is mature, and a timed
session whose counters become tomorrow's streak. The SM-2 engine decides when a
card comes back; the dashboard reads it.

### Read-aloud

**This works, and it is verified against the real weights.** The whole chain
runs: eSpeak NG turns text into phonemes, the phonemes become token ids, the
Kokoro 82M graph turns them into audio, and the audio plays.

It did not work until it was checked. The synthesis code had never been run
against the real weights, and it was wrong in the one place only the real
weights could expose: the voice pack is a 510 × 256 matrix, the graph wants one
256-sample row of it, and the code was handing over all 130,560 samples. The
graph said so — `Got: 130560  Expected: 256` — and every unit test had passed
because every unit test used a fake backend that never looks at a tensor.

`docs/TTS-VERIFICATION.md` has the full account: the bug, the fix, the four
regression tests, and the commands that prove it.

### Accessibility

A focus ruler that follows the line being read. Dyslexia spacing and a
dyslexia-friendly font, applied to the text layer rather than to a wrapper. Font
scaling from 80% to 250% and a pointer scale. A **colourblind-safe highlight
palette** — eight colours chosen by search so every pair stays more than 21 ΔE
apart after being simulated for deuteranopia, protanopia and tritanopia, with
the palette changed rather than the threshold. A shortcut editor that records
the keys, with Vim, Sublime and Acrobat profiles. Four health reminders, a
session limit, a reading-in-the-dark warning, and a per-day usage record.

### Appearance

Ten curated themes and a **theme builder**: a base hue, a saturation, an accent
hue and light or dark. Everything else is derived, and every derived palette is
contrast-checked against WCAG AA before it is offered — the threshold is never
lowered to make a theme pass. The reader can save a theme under their own name
and import their own fonts.

### Document intelligence

Local, deterministic, no model and no download (667–750 subset): an extractive
summary that keeps the document's own words and puts them back in document
order, TF-IDF key terms across the document's pages, detected chapters, a
Flesch–Kincaid reading level with the counts it came from, an auto-glossary, a
quiz built from the key terms, duplicate-paragraph detection, and a
terminology-drift report.

## Architecture

```
src/                     React + TypeScript + Vite
├── components/          Shell: Sidebar, ReaderSurface, ContextPanel, panels
├── store/               Zustand stores (reader, prefs, library, notes, study, …)
├── lib/                 Pure domain logic. No React, no Tauri imports.
├── styles/              Stylesheets a slice owns outright
└── index.css            Design tokens + PDF.js critical rules

src-tauri/src/           Rust core — platform-agnostic
├── lib.rs               Tauri builder, AppState, command registration
├── errors.rs            AppError: every subsystem converts into this
├── commands/            Thin IPC surface: validate → delegate → map error
├── services/            Use cases; owns transactions and business rules
├── database/            SQLite + FTS5, migrations, models
├── dictionary/          Lookup, lemmatisation, fuzzy matching, packs
└── tts/                 Narration: segmentation, engine, cache, queue, playback

e2e/                     Playwright + a real-browser viewer harness
scripts/                 The tools this repo is measured with
docs/                    The coverage ledger and the verification record
```

The layering rule is that commands stay boring: they validate, delegate, and
map the error. Anything with real logic goes in `services/`, which is testable
without a Tauri runtime.

## Layout mode

```ts
export type LayoutMode =
  { kind: 'page'; spread: boolean; rtl: boolean } | { kind: 'continuous' } | { kind: 'overview' };
```

This used to be `viewMode` plus a `spread` boolean plus an `rtl` boolean. The
consequences were visible in the code: the spread toggle carried
`disabled={viewMode === 'continuous'}`, the key handler was an if/else chain
crossing both fields, and `PdfViewer` computed `paired = spread &&
viewMode === 'single'`. Every new strategy would have added another branch to
each.

Two consequences worth knowing:

- **`pagePrefs` holds the reader's chosen modifiers separately.** Continuous
  scroll genuinely drops the spread, because a scroll has no row to spread. But
  losing it on the way back out would make two-page view feel like a setting
  that resets itself, so the preference is remembered and restored.
- **Negative comparisons are invisible to `never`.** `layout.kind !==
'overview'` compiles, behaves correctly today, and would silently give a
  fourth strategy the answer by default. `hasSideRails` is a switch with an
  exhaustiveness arm instead. This was found by adding a fake fourth variant
  and watching five of six call sites fail to compile while the sixth stayed
  quiet.

## Known environment quirks

Several issues are already handled in-repo. None is obvious from the code, and
most produce a feature that looks correct and behaves wrongly.

- **Vite watches `src-tauri/target/` and dies with `EBUSY`.** Cargo holds
  build-script `.exe` files open, so `server.watch.ignored` excludes the target
  directory. Removing it breaks `tauri dev`.
- **PDF.js detaches the buffer you hand it.** `getDocument` transfers the
  ArrayBuffer to its worker, so `openDocument` always copies first. Passing the
  store's own bytes works exactly once — React StrictMode re-runs the open
  effect in development and the second pass fails with a detached-buffer error.
- **Tailwind purges CSS it cannot find in the source.** The `.textLayer`,
  `.ann-*` and `.pdf-page-*` rules sit _outside_ `@layer components` on purpose:
  PDF.js writes those class names into the DOM itself, so a content scan never
  sees them and a production build drops the rules that make text selection
  line up with the glyphs. `src/styles.test.ts` fails if any move back into a
  layer, and it checks **every** stylesheet in `src/styles/`, not only
  `index.css`.
- **Page tinting is a CSS filter on the page box, never the canvas.** The text
  layer is a transparent overlay on the same box, so filtering the box filters
  both and the runs stay where the glyphs are. Filtering the canvas separately
  would leave a faint unfiltered ghost of every word that selection reads from.
- **PDF.js does not rotate its own text layer.** `setLayerDimensions` sizes the
  layer from the _unrotated_ MediaBox and only stamps `data-main-rotation`. The
  transform is the host's job. Without those rules a turned page paints
  correct glyphs under a text layer reading upright coordinates.
- **`data-main-rotation` is the page's total rotation, not its own `/Rotate`.**
  The reader's rotation is already composed in. Adding it again stores 180° for
  a page held at 90°, and every highlight lands a quarter turn out — still
  looking exactly like a highlight, on the wrong words. Read the angle from
  `data-page-rotation` on the page box.
- **A mark is a fraction of the page, never a pixel count.** Zoom, window size
  and display scale are all multiplications of the same fraction, so a mark
  stored in pixels is correct for exactly one moment of one zoom level.
- **ONNX Runtime allows one environment per process.** A second `ort::init()`
  fails with `only one environment is allowed per process`, so the environment
  is a process-wide singleton. A reader who pressed play before installing the
  voice pack and then pressed play again would have hit this.
- **The `fake*` modules are not dead code.** `api.ts` routes to them as the
  browser-preview fallback when there is no Tauri bridge, which is the path
  `npm run dev` uses, and they are also load-bearing for several component test
  suites and the E2E harness.
- **The E2E suite is load-sensitive.** Under a saturated CPU the text layer can
  take longer than the default five-second wait to appear, and the failure
  looks like a regression rather than a slow machine. The wait is set once in
  `playwright.config.ts`.

## Testing

```bash
npm test              # Vitest — 2,889 tests across 151 files
npm run test:rust     # cargo test — 825 tests
npm run test:e2e      # Playwright — 128 tests in real Chromium
npm run verify        # all of the above, plus types, lint, build, clippy, fmt
```

`npm run verify` is the whole ladder in one command, failing fast: types, then
lint, then the unit tests, then the production build, then the Rust tests, clippy
and rustfmt, then the browser suite, then the coverage ledger.

The E2E suite includes a viewer harness at `e2e/fixtures/viewer.html` that
renders real pages from a real PDF. It exists because jsdom has no layout and
no font metrics: _"does the transparent text sit exactly on the painted glyphs"_
cannot be asserted there at all. The harness measures canvas and text-layer
boxes in a real browser at several zoom levels, drives a real `Selection`
through the real toolbar, and exercises the thumbnail rail, minimap, overview
grid, spread, rotation and the fit modes.

Two fixtures are generated from scripts rather than committed:
`papyrus-demo.pdf` (ordinary) and `papyrus-substitution.pdf`, which declares a
font that cannot be loaded anywhere, so PDF.js must substitute one and apply its
`scaleX` correction. Without it, the alignment tests only ever exercise
metric-compatible fonts, where the correction is a no-op and a broken layer
still passes.

Both suites are hermetic. The Rust tests run against in-memory SQLite; the
frontend tests mock the IPC layer and run the rest; the narration tests use a
deterministic fake speech backend, because a test that needs a model download is
not a test.

### Proving read-aloud actually speaks

The unit tests use a fake backend, so they cannot prove a human would hear
words. The end-to-end proof needs the real weights:

```bash
npm run kokoro:install        # 92 MB, every byte digest-verified
cd src-tauri && cargo run --example kokoro_speak -- "The quick brown fox jumps over the lazy dog."
```

and then, to check that the audio is **speech** rather than merely non-silent:

```bash
npm run speech:analyse -- "$TEMP/papyrus-kokoro-proof/kokoro-proof.wav"
```

which measures the formant-band energy, the fundamental frequency and the
syllable rate. On this machine the output is 2.63 s of audio, 77% of the energy
in the 300–3400 Hz formant band, a 205 Hz pitch at 0.97 confidence, and 3.57
syllables a second — which is what a female American English voice reading that
sentence produces.

## Prerequisites

- Node 20+
- Rust (stable)
- **Windows only:** the Windows SDK, for `RC.EXE` — `tauri-winres` needs it to
  embed the app icon. `npm run tauri:build` locates it automatically; a bare
  `cargo build` in a normal shell will fail.
- **For read-aloud:** eSpeak NG 1.50 or newer. It is a desktop dependency; on
  Android and iOS the phonemizer reports that by name rather than failing with
  "file not found" on a path that could never exist.

## Commands

```bash
npm install

npm run dev              # Vite only — renders in a browser, no Rust core
npm run tauri:dev        # Full desktop app

npm test                 # Vitest (frontend)
npm run test:rust        # cargo test (Rust core)
npm run test:e2e         # Playwright (shell, in a browser)
npm run lint             # ESLint
npm run build            # Typecheck + Vite production build
npm run verify           # The whole ladder
npm run tauri:build      # Release app bundle (Windows: finds RC.EXE)

npm run plan:coverage    # Which blueprint features are claimed, and where
npm run kokoro:install   # Fetch and verify the Kokoro voice pack
npm run speech:analyse  # Measure a WAV: is it speech, or just loud?

npm run icons            # Regenerate src-tauri/icons from the vector mark
npm run demo-pdf         # Write a 6-page test PDF to the temp dir
```

## Design conventions

- **Semantic tokens only.** Never a raw hex value in a component. A raw hex
  breaks all eight themes at once and no test catches it. Themes are selected
  by `data-theme` on `<html>`.
- **One writer per document attribute.** The theme is written by the
  appearance store and nothing else; the density by the preferences store; the
  accessibility settings by the accessibility store. Two writers of one
  attribute is how a theme ends up stuck on the last one picked.
- **Reduced motion is respected globally** in `index.css`. Opt back in
  per-component with `motion-safe:` only when the motion carries meaning.
- **No `as` casts.** Every `as` is a runtime crash waiting. External data is
  `unknown` until parsed at the boundary.
- **Exhaustiveness.** `const _exhaustive: never = x;` in default arms, so the
  compiler errors when a variant is added.
- **Whitelist anything interpolated into SQL.** `services::library` validates
  sort fields and escapes `LIKE` wildcards; there is a test for both.
- **Never interpolate a caller string into a Tauri command.** The IPC boundary
  is memory-unsafe, not merely wrong.
- **A closed set is a closed set.** Wire enums are exact lower-case tokens —
  `csv`, `json`, `xfdf` — and anything else is `InvalidArgument` at the
  boundary. A runtime lookup table can only produce a default, and the default
  is the bug.
- **Encoding a lesson beats writing it down.** The Tailwind-purge trap is a
  test in `src/styles.test.ts`, the detached-buffer trap is a test in
  `src/lib/pdf.test.ts`, the over-claiming feature markers are a test in
  `scripts/plan-coverage.mjs`, and SQL injection is a whitelist with tests
  beside it.

## Known gaps

- **OCR is not started** (601–660). Tesseract is not a dependency and no
  engine is installed, so the feature would be a stub that claims to read a
  scan and does not. What exists instead is honest: the document intelligence
  panel reports when a document has no text layer.
- **The AI features that need a model are not started** (674–760, and the
  cloud-AI half of 661). Everything in module H that can be computed
  deterministically and locally _is_ built. The rest needs a GGUF model the
  app does not yet download, and the model manager is a separate piece of work.
- **No mobile shells and no web build.** The Rust core is platform-agnostic
  and the Tauri shell is configured for desktop; the Android and iOS targets
  and the WebAssembly build are not set up. The eSpeak phonemizer is a desktop
  dependency, so mobile would need a different one.
- **The reading font does not restyle the PDF's own glyphs.** PDF.js positions
  every run from the document's own font metrics, so changing the text layer's
  family moves the selection boxes and not the painted words. A permanent home
  needs the render path to substitute the font, which is a renderer change.
- **Undo is partial** (871). The command ids, the default chords and the
  rebindability are done; the undo _stack_ is not, because an undo that covers
  "everywhere" has to sit in every mutating store.
- **`examples/upgrade_check.rs`** audits a reader's real database against the
  current schema. It reports what it finds and exits non-zero when it finds
  problems, and it no longer asserts that the version equals
  `CURRENT_VERSION` — that assertion is what made it a liability rather than a
  tool.

## License

MIT
