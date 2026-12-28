# Open decisions

The features of `Plan.md` this repository has **not** claimed, and why.

This file exists so that "the plan is done" is a question with an answer. The
coverage report (`docs/PLAN-COVERAGE.md`) says how many features carry a
source claim; this file says what the unclaimed ones are waiting for, and
which of them are waiting for nothing at all.

A feature lands in one of three buckets:

| Bucket      | What it means                                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Built**   | The code exists, the tests pass, and the marker in the source is true.                                                                                           |
| **Blocked** | The feature needs an engine, a model, a platform or an account that this machine does not have. It is _not_ stubbed — there is no fake button that does nothing. |
| **Open**    | The feature needs nothing but time, and it is on the queue.                                                                                                      |

---

## Built: model-free feature logic (updated 13 December)

Thirteen new pure-logic modules carry the domain model for 83 more blueprint
features. Following the repository's existing `narrationTools`/`insight`
convention, a `Feature NNN` marker in a lib module claims the _logic_ of a
feature; the panel widgets that call it are separate work and are not claimed
here unless a component exists. Every module has a vitest file that drives the
logic directly, and all of them pass with `npx vitest run <file>`.

| Module                              | Features                                              | What is actually implemented                                                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/narrationCustomization.ts` | 257, 260, 353, 354                                    | Custom skip-jump arithmetic with clamping; chapter-boundary selection; the four-voice Paradee section map with `en-gb`/`en-us` accent pairing; annotation-to-utterance conversion behind a toggle.                                                  |
| `src/lib/aiInfrastructure.ts`       | 730, 731, 732, 733, 735, 736, 738, 760                | Saved-prompt model; `{{variable}}` templates with missing-variable reporting; system-prompt validation; usage totals; a bounded AI job queue with cancellation; the offline badge; an all-or-nothing privacy lock.                                  |
| `src/lib/aiSafetyRetrieval.ts`      | 739, 740, 755, 756, 757                               | Email/phone detection with exact spans and a "long digit run is not a phone" refusal; placeholder redaction; a bounded LRU embedding cache; overlapping chunker with source offsets; ranked retrieval-debug rows.                                   |
| `src/lib/accessibilityHealth.ts`    | 849, 851, 855, 866, 874, 877                          | Distinct navigation tones; speed presets inside the engine's range; a curated plain-language substitution list; WCAG ratio calculation and lightness-only contrast enforcement; a bounded crash-recovery log; honest per-feature offline fallbacks. |
| `src/lib/uiCustomization.ts`        | 888, 930, 931, 938, 940                               | Three corner radii; a bounded one-slot-per-document favorites shelf; a breadcrumb trail with page targets; a presentation countdown; clamped HUD opacity and scale.                                                                                 |
| `src/lib/studyStructure.ts`         | 679, 680, 692, 698, 699, 703, 796, 819                | Per-document chat history and Markdown export; quiz scoring; an outline built from headings that exist in the document; flashcards from the reader's own highlights; cross-document concept links; group-highlight merging; audio-note speed steps. |
| `src/lib/systemPolicies.ts`         | 664, 666, 734, 758, 979, 980, 981, 985, 987, 989, 990 | Model-size advice from machine specs; checksum verification; CPU-only mode; a benchmark runner over supplied work; local profiles; PIN/password strength; idle auto-lock; developer mode; CSS sanitizing; settings JSON validation.                 |
| `src/lib/renderingPolicy.ts`        | 120, 122, 123, 299, 600                               | Lazy page window with a buffer; GPU/CPU canvas preference; battery-saver quality tiers; highlight-palette validation; a search benchmark runner with an injected clock.                                                                             |
| `src/lib/documentSuggestions.ts`    | 695, 697, 722, 745, 746, 747, 748, 879                | A mind map from real headings and its markmap export; CEFR simplification limits; cleanup, crop, split and merge-order suggestions; RTL locale direction and logical-side mapping.                                                                  |
| `src/lib/ocrInfrastructure.ts`      | 603, 604, 605, 606, 628, 634, 646, 647, 650, 659, 660 | Scan heuristics; a bounded background queue and progress; selected-page filtering; clipboard text; a layer toggle; index metadata; an OCR-only filter; an error log; an accuracy estimate; a plugin registry.                                       |
| `src/lib/modelAcquisition.ts`       | 663, 665                                              | A catalog limited to loaders this repository has, with hardware-based recommendations; a resumable byte-range download plan and progress.                                                                                                           |
| `src/lib/presentationTools.ts`      | 937                                                   | A three-state pointer tool cycle, persisted-value validation and the overlay style it implies.                                                                                                                                                      |
| `src/lib/readerExperience.ts`       | 47, 672, 681, 682, 696, 754, 875, 929, 1021           | A page-shadow toggle; prompt construction for executive/ELI5/expert modes; clickable mind-map targets; narrator tone presets; battery-low auto-pause; title-bar text; a license attribution list.                                                   |

What these do **not** claim: they do not generate text, detect names or
addresses, drive a real speaker, enforce contrast inside the render tree, or
wire new buttons into `App.tsx`. The features that need a local language model,
an OCR engine, a stylus, an account or a platform API remain in the blocked
buckets below. In particular:

- **PII redaction is deliberately narrow.** Regexes find emails and
  phone-shaped digit runs; names, postal addresses and national-id formats are
  not detected, and a document described as "redacted" must not be trusted
  for those.
- **Plain-language mode is a 14-word substitution list**, not a rewriting
  model. It changes only the pairs in `PLAIN_LANGUAGE_SWAPS`.
- **Contrast enforcement changes lightness only**, preserving the chosen hue;
  it is a helper for theme code, not a proof that every rendered node passes.
- **AI job cancellation only applies to queued jobs** — a running generation
  needs a backend stop signal, which is not in these modules.
- **Study "generation" is arrangement only.** The outline, flashcards, concept
  links and group merge use material the reader supplied; no question, summary
  or concept is invented. Chat export is Markdown of turns already stored.
- **The PIN helper is not a credential store.** `pinFingerprint` is a display
  fingerprint; a real PIN lock must live in the OS keychain, and sqlcipher and
  biometric lock remain blocked.
- **CSS sanitizing is a filter, not a sandbox.** It strips `@import`,
  `expression()`, javascript URLs and script tags, but a plugin supplying CSS
  can still cover or reshape the UI; untrusted plugin CSS is not claimed.
- **Suggestions never edit the document.** Crop, split, merge, cleanup and
  mind map return values for the caller to apply; the benchmark measures only
  the work it is given.
- **OCR infrastructure is not an OCR engine.** The queue, progress, filter,
  metadata, error log and plugin registry arrange results; Tesseract, ML Kit
  and Windows.Media.Ocr are still blocked, and "accuracy" is a confidence
  estimate from supplied scores, not a measured word-error rate.
- **Download planning is not a download.** `modelAcquisition` computes byte
  ranges and progress; the transfer, checksum and adoption stay with the
  installer, and no model is fetched by these helpers.
- **Explain-mode templates are prompts, not answers.** Features 672, 681 and
  682 build the instruction sent to a local model; the model that would answer
  is still blocked, so no summary or explanation is claimed here.

Also fixed in this pass: three useless-regex-escape lint errors and five unused
bindings from earlier waves; five pre-existing `tsc` errors in test files; the
word-span-aware `NarrationOverlay` assertion; and double-encoded em dashes in
`noteReminders.ts`, `ReaderSurface.tsx` and an annotations test. The full
verification ladder was re-run after all edits.

## Blocked: an engine this repository does not have

### The TTS path (updated 28 December)

The read-aloud backend loads **Paradee 8M v1.2** when its pack is installed:
`voices/paradee/paradee_int8.onnx` (8,462,119 bytes, int8, one graph) with
`config.json` and `tokenizer.json` pinned to revision
`ed2934d4df8a4fd891e29584c5e1104649409765` of
`huggingface.co/sahilmahendrakar/Paradee-8M-v1.2` (`src-tauri/assets/paradee-manifest.json`).
Run `npm run paradee:install` (or click **Install Paradee 1.2 (8.5 MB)** in the audio dock /
narration overlay in the desktop app) to download and SHA-256 verify all three files into
`<resolve_data_dir()>/voices/paradee/`.

Verified on Linux Ubuntu 24.04 (`espeak-ng 1.51` with `en-us` and `en-gb`) via
`cargo test --manifest-path src-tauri/Cargo.toml --test paradee_synthesis -- --ignored --nocapture`
(all 3 tests passed in 2.61 s):

- `af_heart` (en-us): 87,600 samples, 24,000 Hz, 3.65 s, peak 15,259, RMS 0.05051
- `bf_isabella` (en-gb): 85,800 samples, 24,000 Hz, 3.58 s, peak 15,578, RMS 0.08168
- `am_puck` (en-us): 91,800 samples, 24,000 Hz, 3.83 s, peak 23,923, RMS 0.08319
- `bm_fable` (en-gb): 85,800 samples, 24,000 Hz, 3.58 s, peak 14,719, RMS 0.04283

Fixed and honestly tracked:

- **Single BOS/EOS zero framing:** removed double zero-padding in `ParadeeBackend::synthesize`.
- **Cache isolation by engine and speed:** `ChunkKey::id()` and `idx_audio_chunks_identity`
  now include both engine id and speed step (`<doc>:<page>:<utt>:<voice>:<engine>:<speed_step>`),
  preventing cross-engine and cross-speed collisions.
- **No speed double-application:** live narration synthesizes at `1.0×` and lets `rodio` control
  playback rate consistently; `advance_past` subtracts each retired chunk's duration.
- **Live pronunciation rules & voice selection:** `NarrationSession::fill()` now applies
  pronunciation rules and reads the selected global or per-document voice. The frontend
  (`AudioDock` and `NarrationOverlay`) exposes all four voices with US/UK labels and a
  one-click Paradee installer button (`tts_list_voices`, `tts_set_voice`, `tts_install_paradee`,
  `tts_speak_word`).
- **British voices use `en-gb` eSpeak NG**, not `en-us`, while noting eSpeak NG approximates
  misaki-British vowels in words like "bath", "dance", and "fast".
- **CPU only** on this machine; headless CI/VMs without an audio output device can synthesize
  and test waveforms, but live speaker output is not verified in a soundless container.
- **Kokoro 82M** remains supported as an optional fallback (`npm run kokoro:install`), not
  installed in this environment.
- **Feature 387 (single-word pronunciation backend):** `tts_speak_word` is now implemented in
  Rust and wrapped as `speakNarrationWord` in `src/lib/narration.ts`; wiring a dedicated button
  inside dictionary cards remains optional future polish.

### The new reality of the narration slice

Everything the narration engine does — transport, range reads, skip intervals,
fade-out, follow-highlight — reaches the reader through whichever engine the
machine can load. The verification harnesses measure either one or the other;
the deterministic `FakeBackend` remains the test-time engine. The
`tests/paradee_synthesis.rs` run proved the Paradee path does not silently
produce a tensor of zeros. The `kokoro_synthesis` test proves the same for the
fallback.

### OCR (module G, 601–660)

Tesseract is **not installed** on this machine, and `Cargo.toml` and
`package.json` are fenced — no OCR crate may be added. ML Kit is Android-only,
and `Windows.Media.Ocr` is a WinRT API that a Rust crate would have to bind.

What that blocks: everything that _runs_ an OCR engine — 601, 602, 607, 608,
609, 610, 611, 612, 613, 614, 615, 616, 617, 618, 619, 620, 621, 622, 623,
624, 625, 626, 627, 629, 630, 631, 632, 635, 636, 637, 638, 639, 640, 641,
642, 643, 644, 645, 648, 650, 651, 652, 653, 654, 655, 656, 657, 658.

What is **not** blocked, and is queued: 603 (auto-detect a scanned page from
the PDF's own structure), 604 (the queue), 605 (progress), 606 (selected
pages), 628 (copy the text), 633 (side-by-side view), 634 (the text-layer
toggle), 646 (OCR text in the search index), 647 (an OCR-only filter), 649
(the result cache), 659 (the accuracy statistics), 660 (the plugin API).

The honest shape of the slice is an **engine interface with a "no engine
installed" outcome that is a first-class result rather than an error**. On the
day an engine appears, the slice is live.

### The AI features that need a language model (module H)

The local inference runtime exists — `ort` is already a dependency, and it
serves the Kokoro voice models — but the model store's manifest carries
**speech** models only. There is no GGUF or ONNX language model on this
machine, and downloading a multi-billion-parameter model is not something this
repository does on its own.

That blocks everything that asks a model to _write_: 667–686, 688, 690–695,
697, 699, 700, 703, 704, 708, 710, 712–725, 727, 728, 729, 739–743, 750–754, 759.

**What is not blocked**, and is the largest honest slice left in the plan:
the model _manager_ (661–666) is built on machinery that already exists
(`services/model_store.rs` does manifests, digests, resumable downloads and
quantisation choices); and a large part of module H is **classical text
analysis, not model inference**:

- 687 auto chapter detection (the document's own outline)
- 688 key concept extraction, 689 key term lists (term weighting)
- 702 related concepts, 705 auto-tagging, 706 auto-categorising
- 707 reading level analysis, 711 table extraction to CSV
- 714 code block explanation, 715 auto-glossary, 716 auto-index
- 717 citation extraction, 718 citation format conversion
- 719 a paper review assistant (structure, not judgement)
- 744 auto table-of-contents repair, 745 PDF structure cleanup suggestions
- 746 smart crop, 747 split suggestions, 748 merge order, 749 duplicate
  paragraph detection, 750 terminology drift
- 734–738, 755–758, 760 the AI infrastructure and privacy controls

Roughly **forty** features of module H are buildable without a language model.
That is the next wave.

### Platform-bound features

These need a platform integration the desktop build does not have and cannot
fake:

| Feature                                                                                            | Why                           |
| -------------------------------------------------------------------------------------------------- | ----------------------------- |
| 286 pause on an incoming call                                                                      | The telephony API is OS-level |
| 288–290 Bluetooth keys, media session, now-playing                                                 | OS-level media integration    |
| 333–337 car mode, Android Auto, CarPlay, Wear OS, Watch                                            | Platform apps                 |
| 338 head gestures                                                                                  | Camera + model                |
| 339 voice command control                                                                          | A speech recogniser           |
| 345 background playback on mobile                                                                  | The mobile build              |
| 294 shake to reset the sleep timer                                                                 | A mobile motion sensor        |
| 295 auto-pause when the reader is asleep (experimental)                                            | An audio input on the device  |
| 475–476 attachment and sound annotations                                                           | A file picker and a recorder  |
| 534–539 handwriting to text, shape recognition, palm rejection, pressure, tilt, stylus-flip eraser | A stylus and a model          |
| 540 annotation sync via cloud                                                                      | An account                    |
| 551 semantic search                                                                                | An embedding model            |
| 572 search inside scanned pages                                                                    | The OCR engine                |
| 598 image-based search                                                                             | A vision model                |

### Licence and account-bound features

759 (fallback to a cloud AI provider) needs the reader's own API key and a
terms-of-service decision that is not this repository's to make. 551 needs an
embedding model with a licence that permits local use.

### The `papyrus://` scheme needs an OS registration

The parsing, the validation and the library-containment check are built and
tested: a link that names a path outside the reader's own data directory or
library comes back as _unknown with a reason_, and `../../etc/passwd` is
refused by name.

What is missing is the **registration** — the operating system has to be told
that `papyrus://` belongs to this app. That needs `tauri-plugin-deep-link`, and
`Cargo.toml` and `package.json` are fenced: no dependency may be added without
a decision. The exact diff is in the slice's report, and it is four lines
across three files.

Until then the scheme is reachable by the app's own command line and by
`system_resolve_uri`, but a browser cannot hand a link to it.

### A URL on the command line is parsed, not fetched

`papyrus-reader https://example/a.pdf` is recognised as a URL and the path is
remembered. Fetching it needs a download, a cache and a hash check — the same
machinery the voice-pack installer uses. Not built; the URL goes nowhere
today, and the app says so rather than hanging on a request it will never
make.

### The heap size is not measured

The performance panel's "Memory in use" row reports **not measured**. This
build has no portable way to measure the Rust heap without a new dependency,
and a fabricated number is worse than none.

### Other features the slices reported as not built

- **1013 release notes, 1022 changelog viewer, 1023 offline help centre,
  1021 licence and attribution panel** — each needs a content source and a
  home. The app ships no release-notes file and the licence text is not a
  service.
- **1016 the shortcuts cheat sheet** — needs a key handler in a fenced file
  and a shortcut registry. `src/lib/accessibility.ts` already has
  `DEFAULT_SHORTCUTS` and there is a `ShortcutEditor`, so the registry is
  nearly there.
- **1017 contextual tips** — there is no source of truth for "what the reader
  is doing right now".
- **1018 the first-run model setup wizard** — the voice-pack roster and the
  download flow belong to the narration slice; the welcome screen explains the
  voice pack instead.
- **990 the advanced settings JSON editor** — **delivered**: paste JSON, see
  the diff, apply, with the refused entries and their reasons.

### What the local analyses can and cannot see

The document-analysis slice (702, 706, 708, 709, 711, 714, 716–719) is
deterministic and local, and five of its limits are worth stating plainly,
because the panel states them too:

- **714, the code detector, needs a readable font name.** PDF.js reports the
  PDF's _resource_ name, and an embedded font is often `g_d0_f1` — so on a
  LaTeX-produced technical document the detector finds nothing and says so.
  Reading the real base font needs the operator list, which the detector's
  shape does not reach.
- **711, the table detector's column threshold is half a character height.** A
  table with columns closer together than that reads as one column, and prose
  split into several runs with wide gaps _can_ read as a table. Ordinary
  single-run prose never does.
- **717, a reference needs a marker** — a parenthesised year or a leading
  `[n]`. A reference that wraps across two lines yields only its first line,
  and a sentence that mentions a year ("The results (1999) showed…") is
  deliberately not a citation.
- **708, the sentiment lexicon is about a hundred English words**, with
  negation flipping. It measures word choice, not the author's opinion.
- **719, the paper checklist's thresholds are in the labels** — 1,000 words,
  three sections, one figure, one table, one reference — so that no check is a
  silent judgement. It is structural, and it says so.
- **710, fact against opinion, is not built.** Separating the two is a
  judgement call, which is exactly the class of work that needs the model.

### Features that need the renderer, not a control

Three of the reading features are _carried_ but cannot take effect in a PDF
viewer, because PDF.js positions every text run absolutely from the document's
own font metrics. The settings are in the record and the panel exposes them;
the panel says what they do today. They are not claimed.

- **45, paragraph spacing** — extra space between paragraphs cannot be
  inserted without re-flowing the text, and moving a run moves the _selection
  box_ off the painted glyphs, which this repository treats as a bug. It
  needs the reflowable reader (features 36–39).
- **19, a smooth zoom** — the _policy_ is built and tested (under reduced
  motion the page is at the new scale immediately; otherwise there is a
  duration), and the stylesheet declares the transition. But the page's size
  is set by the canvas's width and height, and a canvas that is resized does
  not animate. A real animated zoom is a renderer change.
- **34, the curl page-turn** — a 3D page curl cannot be done with a CSS
  transform on a flat page; it needs a renderer that bends the page. The
  other three kinds (none, fade, slide) and the 3D flip are built.

### Features that need a gesture, a panel or an OS API

- **72, highlight all matches** — the match list and the term highlighting
  are built and tested; _painting_ the matches is the text layer's job.
- **88, named destinations** — the resolution is built and tested; the _list_
  of a document's named destinations needs a panel, and no panel was in the
  slice's file list.
- **154, a thumbnail on hover over the scrollbar** — the preview component is
  built and exported; a native scrollbar cannot be hover-detected, so it needs
  a hit strip beside it in the scroll view.
- **159, lock the zoom** — the preference is persisted; the _enforcement_ is a
  pinch handler, and the app has no pinch handling today.

**Moved to the buildable queue (22 October sweep):** the TTS voice work
landed a real volume pipeline (`tts/voice.rs` Pitch/Volume, applied in
`services/tts.rs::append_all`), so **293, the audible fade-out**, is no
longer "a schedule with nowhere to go" — the ramp now has a volume to ramp.
It is queued with the buildable list below.

- **122, a GPU toggle** — PDF.js chooses the offscreen-canvas path
  internally and exposes no switch. The app can report the _capability_, but a
  switch that does not switch is a label.
- **272, the karaoke highlight for "read the selection"** — the button and
  the audio work, but the backend measures a spoken position against the
  text it was given. Handed the selection, the highlight lands on the first
  words of the page rather than on the selected words.
- **105, the booklet layout** — two pages per sheet in reading order is
  built. A saddle-stitched booklet needs the page order changed, which is a
  rendering decision.
- **107, a flattened copy** — the metadata editor renames the document in
  the _library_, not in the file. Rewriting a PDF's metadata means rewriting
  the file, which is this feature.

---

## Open: waiting only for time

The remaining unclaimed features are all buildable. They are ordered by how
much of the reader's day they change.

1. **Module A, core reading** — the window, the pointer tools, the print
   path, the document tabs, the split views, the session restore.
2. **Module I, study** — the remaining 9 features: the spaced-repetition
   scheduler's settings, the deck browser, the note-to-card flow.
3. **Module M, power user** — the multi-window handling, the keyboard
   remapping, the plugin surface.
4. **Module D, dictionary** — the remaining 20: the provider chain, the
   pronunciation audio, the word lists.
5. **Module L, import and export** — the remaining 16: the other formats, the
   batch operations, the interoperability with the other readers' formats.
6. **Module H without a language model** — see above, roughly forty features.
7. **Module G's OCR infrastructure** — see above, roughly eleven features.

### The C and F remainders (22 October sweep)

The playback slice recovered the TTS voice/export/playlist/pregenerate/
pronunciation modules, which left module C at **77 of 110** and the search
module at **58 of 60**. The remainders split three ways:

**Built and claimed (the 22 October transport audit):** 251–254 the
play/pause/resume/stop transport, 271 read the current page, and 281 the
cache clear were shown from the code and now carry their feature markers.
That took module C to **83 of 110**. The **332 audiobook shelf** joined
them the same day: an "Audiobooks" section in the library listing the
export queue (document, file, time, and the queue's own states), built on
the already-registered export list command. It records two honest
omissions: no file size, because nothing persists it on the queue record,
and no open/reveal button, because no backend path check accepts arbitrary
files — both need Rust work by the export owner before they exist.

**Open, buildable, queued:** the audit showed each of these is missing rather
than hidden, so they stay honestly unclaimed:

- 255–257 the skip steps by utterance, not by seconds, and there is no
  custom-interval setting — the five/ten/fifteen-second skips need a
  time-mapped seek first
- 260 the chapter list exists for export, but nothing jumps playback to a
  chapter
- 273–276 reading a selection exists; reading from the cursor to the end,
  the whole document, one TOC chapter, and a user-defined page range do not
  (the queue walks pages as they are synthesised, and there is no way to
  point it at a range)
- 299 the follow-highlight colour is fixed in the overlay stylesheet
- 293 the sleep-timer fade: the ramp is computed and carries a marker
  (291–293), but no playback volume applies it while the timer is running
- 353 the quoted-text voice mixing covers quotations; assigning voices per
  document section by language is not wired
- 354 annotations are not fed to the narrator
- 599 search knows no collection filter
- 600 the search performance benchmark tool

**Platform-bound** — added to the table above: 294 (shake to reset), 295
(silence auto-pause).

---

## The rule these decisions follow

**A feature that cannot be built is reported, not stubbed.**

A button that renders and does nothing is worse than a missing button: it
costs the reader a click and teaches them that the app lies. So when a slice
cannot reach a feature, the slice says so in its report, this file records it,
and the coverage number stays honest.

The coverage report counts **claims**, not truths. A marker in the source
says a developer said "this file implements feature 451". Whether it works is
answered by the test suites, not by the ledger — and both are run in
`npm run verify`.
