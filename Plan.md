# Papyrus Reader — Complete Product Blueprint (v2.0)

**Cross-platform, offline-first PDF reader + audiobook + study suite with built-in dictionary**
Target platforms: Windows, Linux, macOS, Android, iOS, and Web (PWA)

---

## PART 1 — Executive Summary

Build **one Rust core + one React/TypeScript UI** compiled for every platform. The Rust engine (parsing, TTS, audio, OCR, database, search) is platform-agnostic and compiled natively per target. The UI is a single React codebase adapted with platform-specific shells. Everything works offline by default; cloud sync is opt-in.

**Core differentiators:**
- Offline Kokoro TTS narration (82M ONNX model, CPU-first, optional CUDA/DirectML/CoreML)
- Built-in offline dictionary (WordNet + Wiktionary snapshot, pronunciation audio, multi-language packs)
- AI study layer (local models via llama.cpp/ONNX: summaries, Q&A, flashcards)
- Modern, calm, customizable reading UI inspired by Notion/Obsidian/Craft

---

## PART 2 — Final Tech Stack Decision

### 2.1 The "One Core, Every Platform" architecture

| Layer | Technology | Why |
|---|---|---|
| Application core | **Rust** | Memory safety, single core reused on 6 platforms, C-compatible FFI |
| Desktop shell | **Tauri 2** | Tiny binaries (~10–15 MB), native webview, Rust-native, supports Windows/macOS/Linux |
| Mobile shell | **Tauri 2 Mobile** (Capacitor fallback) | Same Rust core + React UI on Android/iOS; Capacitor as fallback if native plugin gaps appear |
| Web/PWA | React build + **WebAssembly Rust core** (wasm-bindgen) | Same code compiled to WASM for browsers; TTS falls back to Kokoro-wasm or browser SpeechSynthesis |
| UI | **React 19 + TypeScript + Vite** | One UI codebase, huge ecosystem |
| Mobile-native alternative (decision point) | Flutter + flutter_rust_bridge | Only choose if Tauri Mobile hits limitations in 2026; otherwise stay unified |

**Recommendation: Tauri 2 everywhere, including mobile.** One team, one codebase, native performance. Evaluate Tauri Mobile maturity in a 2-week spike before committing.

### 2.2 Component choices

| Component | Choice | Notes |
|---|---|---|
| PDF rendering (desktop/web) | PDF.js | Mature, text layer, reliable |
| PDF rendering (mobile) | PDFium (via `pdfium-render`) | Faster, lower memory on mobile |
| PDF processing/OCR-prep | MuPDF (Rust bindings) | Text extraction, redaction, merging |
| TTS | **Kokoro 82M via ONNX Runtime** | CPU fallback everywhere; CUDA/DirectML on Windows; CoreML on macOS/iOS; NNAPI on Android |
| Audio playback | `rodio` (desktop), `cpal`+platform audio (mobile) | Cross-platform, low latency |
| Audio streaming pipeline | Chunked synthesis with ring buffer | Never block UI, never hold whole book in RAM |
| Database | **SQLite + FTS5 + sqlcipher** | Encrypted at rest, full-text search |
| Dictionary engine | Custom Rust module: **WordNet 3.1 + Wiktionary snapshot (Kaikki) + FreeDict** | Fully offline, SQL/compact binary format |
| Dictionary pronunciation | Locally stored audio (user downloads packs) + IPA + Kokoro-based TTS pronunciation fallback | Works offline |
| AI (summaries/Q&A) | **llama.cpp (GGUF)** with Qwen/Llama 3.2 1B–3B quantized, or ONNX MiniLM for embeddings | On your GTX 1050 4GB: 1B–3B Q4 models fit in RAM comfortably; GPU optional |
| Embeddings/semantic search | ONNX `all-MiniLM-L6-v2` | Fast on CPU |
| OCR | **Tesseract** (desktop), **ML Kit on-device** (mobile) | Scanned PDF support |
| EPUB/MOBI | `epub-rs` / custom parser | Phase 4 |
| Image handling | `image` + `tiny-skia` | Rendering pipeline |
| State management | **Zustand** + TanStack Query | Lightweight, predictable |
| Styling | Tailwind CSS + Radix UI + Framer Motion | Accessible, modern, animated |
| Testing | Rust tests, Vitest, Playwright, cargo-mobile E2E | — |
| Packaging | Tauri bundles (MSI/DMG/AppImage/deb), Play Store / App Store via Tauri Mobile, PWA manifest for web | — |
| Crash reporting | self-hosted Sentry (opt-in) | Privacy-first |
| Updates | Tauri updater (desktop), store updates (mobile) | — |

### 2.3 Kokoro integration decision

**Choose: Native Rust integration** (not Python sidecar).

Rationale: single process, lower memory (critical for 16GB laptop), simpler packaging on all 6 platforms, `ort` crate (ONNX Runtime) has CUDA/DirectML/CoreML execution providers. Python sidecar adds ~200MB+ per platform, packaging pain on iOS/Android, and IPC complexity. Keep a Python sidecar only as a dev tool for model experimentation.

### 2.4 Dictionary architecture (new subsystem)

```
src-tauri/src/dictionary/
├── engine.rs          # lookup, lemmatization, fuzzy matching (SymSpell)
├── providers.rs       # offline DBs + optional online (Wiktionary API, Google dict) 
├── audio.rs           # pronunciation playback, Kokoro fallback pronunciation
├── cards.rs           # one-tap "save word" → flashcard deck (Anki export)
├── context.rs         # in-text definitions (double-click / hover)
└── languages.rs       # language pack manager (EN, ES, FR, DE, ZH, JA, HI...)
```

Data sources (all offline, redistributable): WordNet (Princeton license), Kaikki Wiktionary extracts (CC-BY-SA), FreeDict, CC-CEDICT (Chinese), JMDict (Japanese), Hunspell dictionaries for lemmatization/spelling.

---

## PART 3 — UI/UX Design System ("Modern Look")

**Design language: "Calm Paper"** — a warm, distraction-free aesthetic.

- **Typography**: Inter / Source Serif for reading; adjustable font (system, serif, sans, dyslexia-friendly OpenDyslexic, custom font import); fluid font scaling 8–72pt.
- **Color system**: semantic tokens (bg/surface/elevated/border/accent); 8 hand-tuned themes (Paper Light, Sepia, Midnight, OLED Black, Forest, Ocean, High Contrast, Solarized) + full custom theme builder (hue/saturation/accent sliders with live preview).
- **Layout**: 3-pane adaptive shell — Library | Reading Surface | Context Panel (dictionary, notes, AI chat). Collapsible to pure reading mode. Sidebar morphs to bottom sheet on mobile.
- **Motion**: 120–200ms micro-animations (page turn, panel slide, highlight fade), reduced-motion respect, physics-based page curl optional.
- **Reader surface**: PDF.js canvas + text layer; margin control, column mode (1–3 columns), vertical scrolling / horizontal paging / book-mode spread view, auto-hyphenation, line-height/letter-spacing controls, ruler and focus-line overlays.
- **Floating toolbar**: contextual, appears on selection — Copy, Highlight, Define, Listen, Search, Ask AI.
- **Audio dock**: bottom mini-player showing sentence waveform, play/pause, speed, voice, sleep timer; full-screen "now narrating" view with synced highlight.
- **Dictionary popover**: elegant card — word, IPA, speaker button, POS, definitions with example sentences, synonyms carousel, translation, "Save to flashcards".
- **Icons**: Lucide icon set, consistent 1.5px stroke.
- **Accessibility**: WCAG AA contrast, full keyboard navigation, screen reader labels, scalable UI (80%–200%).

---

## PART 4 — Master Feature Catalog (1,000+ Features)

*Numbered continuously. Grouped by module.*

### A. Core PDF Reading (1–160)

1. Open PDF via file dialog
2. Drag-and-drop PDF opening
3. Open from recent files
4. Open from command line / "Open with"
5. Double-click file association (installer-level)
6. Single-page view
7. Continuous vertical scroll
8. Continuous horizontal scroll
9. Two-page book spread
10. Right-to-left spread support
11. Cover page spread handling
12. Zoom in (pinch, ctrl+scroll, buttons)
13. Zoom out
14. Zoom to percentage (custom input)
15. Zoom fit-to-width
16. Zoom fit-to-page
17. Zoom fit-to-text-column
18. Zoom memory per document
19. Zoom animation smoothing
20. Rotation 90° clockwise
21. Rotation 90° counterclockwise
22. Auto-rotation by page dimensions
23. Page number input jump
24. Slider scrubber navigation
25. Thumbnail sidebar (resizable)
26. Thumbnail lazy loading
27. Thumbnail page preview on scrub
28. Scroll-to-page by hash/URL
29. Smooth scroll animations
30. Page transition: none
31. Page transition: fade
32. Page transition: slide
33. Page transition: 3D flip
34. Page transition: curl (optional performance mode)
35. Spread/book mode gutters
36. Margin adjustment (narrow/medium/wide/custom)
37. Column mode: single
38. Column mode: two columns
39. Column mode: three columns
40. Reflowable text mode (extract & reflow)
41. Reading line-height control
42. Reading font-family control (PDF fonts permitting)
43. Letter-spacing control
44. Word-spacing control
45. Paragraph spacing control
46. Background dimming around page
47. Page shadow toggle
48. Fullscreen reading
49. Presentation mode
50. Kiosk mode (lock UI for kids/displays)
51. Text selection (word)
52. Text selection (line)
53. Text selection (paragraph)
54. Select all text on page
55. Copy selected text
56. Copy with citation (page number + doc title)
57. Copy as plain text / preserve line breaks
58. Share selected text (system share sheet)
59. Text-to-speech selection directly
60. Define selection in dictionary
61. Translate selection
62. Search Google/web for selection
63. Smart selection (auto-expand to sentence)
64. Column-aware text selection
65. Selection highlight persists in session
66. Pan tool (hand tool)
67. Select tool toggle
68. Marquee zoom tool
69. In-document text search (Ctrl+F)
70. Search next match
71. Search previous match
72. Highlight all matches
73. Case-sensitive search toggle
74. Whole-word search toggle
75. Regex search toggle
76. Search across current page only toggle
77. Match counter display (3/42)
78. Search result navigation chips
79. Quick jump to top of page
80. Quick jump to bottom
81. Go back to previous location (history stack)
82. Go forward in location history
83. Breadcrumb of recent pages
84. Overview mode (grid of all pages)
85. Chapter/TOC sidebar with indentation
86. TOC click navigation
87. TOC sync with current position
88. Named destination navigation
89. Internal link support (clickable links)
90. External link handling (open in browser, with confirmation)
91. Annotation popups display
92. Form field display
93. Form filling (AcroForms) desktop
94. Form saving (fill & flatten)
95. Digital signature display
96. Attachment panel (embedded files)
97. Layer (OCG) panel for CAD/complex PDFs
98. Layer visibility toggling
99. Optional content rendering modes
100. Annotation/comment sidebar
101. Print document
102. Print current page only
103. Print page range
104. Print fit settings
105. Print booklet layout
106. Save a copy
107. Save as flattened copy
108. Save optimized (web-optimized, compressed)
109. Document properties panel (title, author, pages, size, dates)
110. Metadata editing
111. PDF version display
112. File size display
113. Page dimensions display
114. Permissions/restriction flags display
115. Password-protected PDF opening
116. Password manager for PDFs (secure enclave)
117. Encrypted PDF save (re-encrypt with password)
118. Certificate-based decryption support
119. Memory-efficient large-file mode (>1GB files)
120. Lazy page rendering
121. Render quality toggle (draft/balanced/high)
122. GPU-accelerated canvas rendering toggle
123. Battery-saver rendering mode
124. Multi-tab document interface
125. Split view: two documents side by side
126. Split view: two pages of same doc
127. Document compare view (visual diff)
128. Auto-reload file on external change
129. File-change conflict dialog
130. Recovery of unsaved session on crash
131. Session restore (reopen all tabs)
132. Reading progress bar (thin top bar)
133. Estimated reading time display
134. Word count per document
135. Character count
136. Page-by-page word density
137. Reading speed calibration (tests your wpm)
138. Speed-reading mode (RSVP word display)
139. Speed-reading adjustable wpm
140. Speed-reading chunk size (1/2/3 words)
141. Speed-reading ORP focal point highlight
142. Bionic reading mode (bold word prefixes)
143. Bionic reading intensity slider
144. Focus mode (dim all but current paragraph)
145. Typewriter auto-scroll
146. Paragraph-by-paragraph scrolling
147. Scrollbar minimap (page preview rail)
148. Click minimap to jump
149. Visual scrollbar page markers (highlights/bookmarks shown)
150. Freeze header option
151. Status bar toggle (page x/y, zoom %, time)
152. Clock display in status bar toggle
153. Battery indicator in status bar toggle
154. Page thumbnail on hover over scrollbar
155. Multi-monitor window restore
156. Window always-on-top toggle
157. Compact mode (minimal chrome)
158. Zen mode (everything hidden, auto-show on mouse move)
159. Lock zoom toggle (pinch doesn't change zoom)
160. Invert colors for images only (smart invert)

### B. Library & File Management (161–250)

161. Local library view (grid/list)
162. Document cover thumbnails auto-generated
163. Folder watching (auto-import)
164. Import via drag folder
165. Import from scanner (WIA/TWAIN)
166. Import from phone camera (mobile scan)
167. Recent documents list
168. Recently read with progress indicators
169. Continue reading shelf
170. Favorites/starred documents
171. Custom collections/shelves
172. Nested collections
173. Drag-and-drop into collections
174. Tags system (multi-tag)
175. Tag colors
176. Tag-based filtering
177. Smart collections (rules: author, tag, unread)
178. Ratings (1–5 stars)
179. Read status: unread/reading/finished
180. Reading progress % on covers
181. Bookmarks per document sync
182. Duplicate detection (hash)
183. Duplicate merge dialog
184. Missing file detection & relink
165→(skip) 
185. Rename document (title metadata)
186. Batch import
187. Batch tag
188. Batch delete
189. Batch export
190. Library search (title/author)
191. Filter by file size
192. Filter by page count
193. Filter by date added
194. Filter by date read
195. Sort by title/author/date/size/progress
196. Grid density control
197. Cover size slider
198. List view with columns
199. Table view with custom columns
200. Virtualized scrolling (100k docs smooth)
201. Select all
202. Invert selection
203. Library statistics dashboard (books, pages read, hours listened)
204. Reading streaks calendar
205. Reading goals (books/pages per month)
206. Goal progress rings
207. Annual reading recap (year in review)
208. Author grouping view
209. Series grouping view
210. Series reading order
211. OPDS client (browse online catalogs) optional
212. OPDS download to library
213. WebDAV mount (ownCloud/Nextcloud)
214. SMB/network share browsing
215. Google Drive integration (optional)
216. Dropbox integration (optional)
217. OneDrive integration (optional)
218. iCloud Drive (macOS/iOS)
219. Local network transfer (Wi-Fi file drop)
220. QR-code file send to mobile app
221. Auto-organize rule engine (move files by rule)
222. Filename template builder
223. Metadata auto-fetch (ISBN lookup online, optional)
224. Cover art fetch (optional online)
225. Trash folder with restore
226. Permanent delete with confirm
227. Storage usage breakdown
228. Cache management & clear
229. Database integrity check
230. Database export (JSON/CSV)
231. Library backup archive
232. Restore from backup
233. Multiple library support (work/personal)
234. Library switching hotkey
235. Archive browsing (zip of PDFs)
236. Auto-extract and index archives
237. Document linking (related docs)
238. Document notes (document-level sticky note)
239. Pin documents to top
240. Hide documents (archive flag)
241. Hidden items toggle
242. Quick preview on hover
243. Peek document (spacebar quick look)
244. Context menu actions (desktop)
245. Send to device (cross-device share)
246. Print from library
247. Email/share document (system share)
248. Checksum verification on import
249. Import queue with progress
250. File conflict on import handling

### C. Audiobook & TTS Engine (251–360)

251. Play narration
252. Pause narration
253. Resume narration
254. Stop narration
255. Seek forward 5s/15s/30s
256. Seek backward 5s/15s/30s
257. Custom skip intervals
258. Sentence-by-sentence skip forward
259. Sentence-by-sentence skip backward
260. Chapter-level skip
261. Speed control 0.5×–3.0×
262. Fine-grained speed (0.05 steps)
263. Voice selection (per language packs)
264. Multiple voice personalities
265. Voice preview in settings
266. Download/purchase-free voice packs
267. Voice mixing (different voice for quotes)
268. Pitch adjustment
269. Volume normalization
270. Per-document voice memory
271. Read current page
272. Read current selection
273. Read from cursor to end
274. Read entire document
275. Read TOC chapter
276. Read user-defined range (pages 10–20)
277. Queue-based synthesis (never block UI)
278. Streaming playback (synthesize ahead ~30s)
279. Chunk caching on disk (LRU)
280. Cache size limit setting
281. Cache clear
282. Offline pre-generation of full audiobook
283. Background pre-generation scheduling
284. Pre-generation progress indicator
285. Battery-aware pre-generation (only when charging)
286. Pause on incoming call (mobile)
287. Duck audio with other apps toggle
288. Bluetooth headset controls (play/pause/skip)
289. Media session integration (lock screen controls)
290. Now-playing rich notification
291. Sleep timer 5/10/15/30/45/60 min
292. Sleep timer "end of chapter"
293. Sleep timer fade-out
294. Shake to reset sleep timer (mobile)
295. Auto-pause when silence detected (user asleep) — experimental
296. Sentence highlighting synced with audio
297. Word-level highlighting when alignment available
298. Karaoke-style word color fill
299. Highlight color customization
300. Scrolling follows narration
301. Manual scroll pauses follow mode
302. Follow-mode catch-up animation
303. Narration waveform visualization
304. Click waveform to seek within sentence
305. Mini player dock
306. Full-screen narration view
307. Narration queue panel (see upcoming sentences)
308. Edit text before speaking (pronunciation fixes)
309. Custom pronunciation dictionary (per user)
310. Pronunciation dictionary import/export
311. Regex-based pronunciation rules
312. Number/abbreviation expansion rules
313. Skip reading: page numbers, headers, footnotes
314. Read footnotes inline or at section end
315. Read figure captions toggle
316. Read table content toggle
317. Pause at punctuation duration control
318. Paragraph gap duration control
319. Long-sentence splitting heuristics
320. SSML support (advanced)
321. Export narration as MP3
322. Export as M4B (audiobook format with chapters)
323. Export as WAV
324. Export with chapter markers from TOC
325. Export with embedded cover art
326. Batch export all open docs
327. Per-chapter export
328. Quality/bitrate settings for export
329. Export queue background processing
330. Export to device music folder
331. Share exported audio (system share)
332. Audiobook shelf in library (exported files)
333. Lockscreen/car mode UI (big buttons)
334. Android Auto support
335. Apple CarPlay support
336. Wear OS remote control
337. Apple Watch companion
338. Head gesture skip (AirPods double-tap etc.)
339. Voice command control ("pause", "next chapter") on-device
340. Narration scheduling (read at specific times)
341. Playlist: narrate multiple documents sequentially
342. Playlist reorder
343. Crossfade between documents
344. Intro/outro silence padding
345. Background playback on mobile (OS-level)
346. Low-memory TTS mode (smaller batches)
347. GPU TTS toggle (CUDA/DirectML/CoreML)
348. Fallback provider chain (GPU → CPU → cloud optional)
349. TTS engine self-test/diagnostic panel
350. Latency display (ms per sentence)
351. Voice quality A/B comparison tool
352. Auto-select voice by document language detection
353. Multi-language documents: per-section voice switching
354. Read comments/annotations aloud toggle
355. Read highlighted passages only mode
356. Repeat sentence mode (language learning)
357. Slow-down-on-demand (hold button = 0.75×)
358. Shadowing mode (pause after each sentence for repeat)
359. Dictation comparison (record yourself vs TTS)
360. Narration history log

### D. Built-in Dictionary & Language Tools (361–450)

361. Double-click any word → instant definition
362. Hover (optional) definition preview
363. Floating definition card
364. Keyboard shortcut definition lookup
365. Right-click "Define" context menu
366. Selection toolbar "Define" button
367. Offline WordNet English dictionary
368. Part-of-speech labels (noun, verb, adj…)
369. Multiple sense/definition numbering
370. Example sentences per sense
371. Synonyms per sense
372. Antonyms
373. Hypernyms/hyponyms (word hierarchy tree)
374. Meronyms/holonyms (part-of relationships)
375. Similar/related terms
376. Derivationally related forms
377. Lexical domain/category tags
378. Frequency indicator (common/rare)
379. Word forms (plurals, tenses, comparatives)
380. Lemmatization (looked → look)
381. Fuzzy matching for misspellings
382. "Did you mean?" suggestions
383. IPA pronunciation display
384. Phonetic respelling (simple) display
385. Pronunciation audio playback (downloadable packs)
386. American vs British IPA variants
387. Kokoro-based pronunciation fallback (TTS the word)
388. Syllable breakdown display
389. Stress mark display
390. Homophone detection
391. Homograph handling (separate entries)
392. Etymology display (from Wiktionary)
393. Word origin timeline/roots (Latin/Greek)
394. Usage notes (formal/informal/archaic)
395. Regional usage labels (US/UK/AU/IN)
396. Register labels (slang, technical, literary)
397. Idioms & phrases containing the word
398. Phrasal verbs lookup (look up, look after)
399. Compound word breakdown
400. Inflection tables (verb conjugations)
401. Noun declensions (for supported languages)
402. Translation side-panel (EN↔ES/FR/DE/IT/PT/ZH/JA/HI/AR/RU)
403. Downloadable language packs (50+ languages)
404. Pack manager with sizes (10–300MB each)
105. Auto language detection of document
406. Dictionary UI follows document language
407. Multi-dictionary stacking (general + technical + medical)
408. Custom glossary import (CSV/TSV/JSON)
409. Personal dictionary of saved words
410. Saved words with context sentence
411. Saved words with source document reference
412. Saved words with timestamp
413. Flashcard generation from saved words
414. Spaced repetition scheduler (SM-2 algorithm)
415. Flashcard review sessions
416. Flashcard decks by document/tag
417. Card front/back editor
418. Image support on cards
429. Audio on cards (pronunciation)
430. Anki export (.apkg)
431. Anki import
432. Vocabulary learning statistics
433. Mastery levels per word (learning/known/mastered)
434. Word frequency lists per language (top 5k/10k)
435. "Known words" highlighting (dim familiar words)
436. Highlight rare words toggle (learn mode)
437. Click-to-define in dictionary's own definitions
438. Dictionary history (recent lookups)
439. Favorite words list
440. Word of the day on home screen
441. Dictionary search (browse mode)
442. Wildcard search (diction* )
443. Anagram solver
444. Crossword mode search (?et?rn)
445. Rhyme finder
446. Thesaurus mode (synonym explorer graph)
447. Word-family explorer
448. Collocation display (words that go together)
449. Corpus frequency graphs (usage over decades)
450. Offline Wikipedia/Wiktionary full-text reader (optional pack, ZIM files)

### E. Annotations, Notes & Highlights (451–540)

451. Text highlighting (select + color)
452. Highlight colors: 8 presets
453. Custom highlight colors (color picker)
454. Underline annotation
455. Strikethrough annotation
456. Squiggly annotation
457. Caret/insertion mark annotation
458. Margin note (anchored to text)
459. Sticky note (icon + popup)
460. Freehand ink drawing (pen)
461. Pen colors & thickness
462. Highlighter pen (translucent ink)
463. Eraser (stroke/pixel)
464. Shape tools: rectangle
465. Shape tools: ellipse
466. Shape tools: line
467. Shape tools: arrow
468. Shape snapping to text
469. Text box annotation
470. Stamp annotations (Approved, Draft, etc.)
471. Custom stamps (image upload)
472. Signature drawing pad
473. Saved signatures
474. Date/time stamp
475. Attachment annotation (embed file)
476. Sound annotation
477. Link annotation (draw link area)
478. Annotation layers (separate layers per purpose)
479. Layer show/hide
480. Annotation list panel
481. Annotations sorted by page
482. Annotations sorted by color
483. Annotations sorted by date
484. Click annotation → jump to location
485. Edit annotation text
486. Delete annotation
487. Batch color change
488. Copy annotation to another page
489. Copy annotation to another document
490. Import annotations from file
491. Export annotations only (JSON/XFDF)
492. Import XFDF (Adobe compatible)
493. Export with annotations burned-in (flatten)
494. Export without annotations (clean copy)
495. Annotation auto-save
496. Annotation versioning/history
497. Restore deleted annotations (trash)
498. Highlight note (attach text note to highlight)
499. Highlight tags
500. Filter annotations by tag/color/type
501. Search within annotations
502. Annotation summary export as markdown
503. Margin review mode (all highlights as outline)
504. Extract all highlights to new document
505. Highlights copied to clipboard as quotes
506. Quote citation format templates (APA/MLA/Chicago)
507. Citation auto-copy with page numbers
508. Bookmark page
459. Named bookmarks
510. Bookmark folders
511. Quick bookmark (one-click star)
512. Bookmark thumbnails
513. Bookmark notes
514. Bookmark search
515. Reading position auto-bookmark
516. Multiple named reading positions
517. Reading position history
518. Global notes app (not tied to doc)
519. Linked notes (wiki-style backlinks between notes)
520. Note templates (meeting, study, summary)
521. Daily notes
522. Note pinning
523. Note editor: rich text (bold/italic/lists)
524. Note editor: markdown mode
525. Note word count
526. Note export (PDF/HTML/MD/TXT)
527. Note split view alongside document
528. Note + document side-by-side sync scroll
529. Zettelkasten-style note IDs
530. Note graph view (Obsidian-style)
531. Kanban notes board
532. Todo items inside notes
533. Note reminders (date-based)
534. Handwriting-to-text conversion (ink → text)
535. Shape recognition (drawn lines → perfect shapes)
536. Palm rejection (tablet/stylus)
537. Pressure sensitivity (stylus)
538. Tilt support (stylus)
539. Eraser by stylus flip (supported pens)
540. Annotation sync via cloud (optional)

### F. Search (541–600)

541. Full-text search within document
542. Search results panel with snippets
543. Search result page preview
544. Search result jump
545. Search filters: case, whole word, regex
546. Search scope: current page / doc / all docs
547. Search across entire library (indexed)
548. Global search by title/author/tags
549. Search within annotations & notes
550. Search within dictionary history
551. Semantic search (natural language query → relevant passages, via embeddings)
552. Search highlighting in page
553. Search match navigation
554. Replace text (in notes/annotations)
555. Saved searches
556. Search history
557. Boolean operators (AND/OR/NOT)
558. Phrase search with quotes
559. Proximity search (NEAR)
560. Wildcard search in library
561. Field search (author:smith title:physics)
562. Search by date range
563. FTS5 snippet generation with context
564. Search speed indicator
565. Index status panel (docs indexed, pending)
566. Index on import (background)
567. Index pause on battery/CPU limit
568. Rebuild index
569. Exclude folders from indexing
570. OCR-needed documents flagged in search
571. Search result sorting (relevance/date/page)
572. Search inside scanned pages (OCR-then-search)
573. Fuzzy library search (tolerates typos)
574. Recent searches autocomplete
575. Search suggestions dropdown
576. Quick open (Ctrl+P fuzzy file finder)
577. Quick command palette (Ctrl+K)
578. Command palette with recent commands
579. Go-to-page in command palette
580. Go-to-highlight in command palette
581. Go-to-bookmark in command palette
582. Dictionary command palette
583. Settings search
584. Shortcut search in settings
585. Emoji search in notes
586. Symbol search in notes
587. Citation search (find by citation text)
588. Duplicate phrase finder across documents
589. Cross-reference finder (doc A quotes doc B)
590. Reading-time-aware search snippets
591. Search filter by highlight color
592. Search filter by annotation author
593. Search in trash toggle
594. Search indexing scheduler (nightly)
595. Search API for plugins
596. Search export (results to CSV)
597. Highlight-to-search (search selected phrase across library)
598. Image-based search placeholder (AI: find charts)
599. Search per collection
600. Search performance benchmark tool

### G. OCR (601–660)

601. OCR scanned PDFs (Tesseract, 100+ languages)
602. On-device OCR (ML Kit mobile)
603. Auto-detect scanned pages (no text layer)
604. OCR queued in background
605. OCR progress per page
606. OCR only selected pages
607. OCR language auto-detect
608. OCR language packs downloadable
609. OCR quality modes (fast/balanced/best)
610. Deskew auto-correction
611. Denoise preprocessing
612. Contrast enhancement for OCR
613. Multi-column OCR handling
614. Table structure detection (OCR tables → text grid)
615. Preserve OCR text positions → searchable layer
616. OCR hidden-text-layer embedding (searchable scanned PDF export)
617. OCR confidence display
618. Low-confidence word review UI
619. Manual correction of OCR text
620. Batch OCR entire library
601. OCR on import automatically (toggle)
622. OCR scheduling (Wi-Fi + charging only)
623. Handwriting OCR (experimental model)
624. Math formula OCR (pix2tex experimental)
625. OCR of embedded images in text PDFs
626. Screenshot-region OCR (screen capture tool)
627. Camera OCR (mobile: photo → text)
628. OCR text copy directly
629. OCR text-to-speech directly
630. OCR → dictionary define
631. OCR translate
632. OCR export as TXT/DOCX
633. Side-by-side original vs OCR text view
634. OCR text layer toggle (show/hide)
635. OCR language per document override
636. Vertical text OCR (CJK/JA)
637. Mixed-language page OCR
638. OCR engine selection (Tesseract/ML Kit/Windows.Media)
639. OCR speed test in settings
640. Redact text via OCR search
641. OCR dictionary/spell-fix pass
642. Preserve reading order heuristics
643. Page segmentation mode override
644. OCR of stamps/signatures skip
645. Batch re-OCR with new engine
646. OCR metadata in search index
647. OCR-only collection filter
648. Skip OCR for image-only figures toggle
649. OCR result caching (don't re-run)
650. OCR error log
651. Thin/faded text enhancement filter
652. Remove background (stamp/paper texture removal)
653. Page curvature correction (book photo)
654. Finger/shadow removal (mobile scan)
655. Multi-page scan merge into one PDF
656. Scan-to-PDF with auto-crop
657. Scan color modes (B&W/document/photo)
658. e-reader "scan mode" continuous capture
659. OCR text statistics (accuracy estimate)
660. Third-party OCR plugin API

### H. AI Features (Local, Privacy-First) (661–760)

661. Local AI engine manager (download/delete models)
662. Model store UI (GGUF/ONNX models with size/RAM info)
663. Recommended models for your hardware
664. AI hardware check (auto-detect GPU/RAM, suggest model size)
665. One-click model download with resume
666. Model verification (checksum)
667. Document summarization (whole doc)
668. Chapter/section summarization
669. Page-range summary
670. Summary length control (brief/detailed/outline)
671. Bullet-point summaries
672. Executive summary mode
673. TL;DR sidebar always available
674. Ask questions about document (RAG chat)
675. Chat grounded with citations (page numbers)
676. Click citation → jump to passage
677. Highlighted source passages in chat answer
678. Multi-document chat (chat across several open docs)
679. Chat history saved per document
680. Chat export (markdown/PDF)
681. "Explain like I'm 5" mode
682. "Explain to an expert" mode
683. Simplify complex passages
684. Rewrite for clarity (keeps meaning)
685. Grammar/spelling check for notes
686. Translation of selections (local NLLB model optional)
687. Auto chapter detection (AI TOC)
688. Key concept extraction
689. Key term list generation
690. Flashcard auto-generation from chapter
691. Quiz generation (multiple choice)
692. Quiz scoring & review
693. Essay question generation
694. Study guide generation
695. Mind map generation from document
696. Mind map interactive view (click → jump to page)
697. Mind map export (PNG/PDF/markmap)
698. Outline generation
699. Flashcards from highlights (AI enrich)
700. Analogy generator for hard concepts
701. "Continue reading" next-section prediction
702. Related concepts inside document
703. Cross-document concept linking
704. Smart highlight suggestions (important sentences)
705. Auto-tagging documents
706. Auto-categorize library (suggest collections)
707. Reading level analysis
708. Sentiment analysis of text
709. Argument/claim mapping
710. Fact vs opinion marking (experimental)
711. Table extraction to CSV
712. Figure/chart description (vision model optional)
713. Formula explanation (LaTeX OCR + explain)
714. Code block explanation in technical PDFs
715. Auto-glossary generation for document
716. Auto-index generation
717. Auto-citation extraction (bibliography parse)
718. Citation format conversion (BibTeX/APA/MLA)
719. Paper review assistant (for academic PDFs: strengths/weaknesses)
720. Math solver hints (step explanations, optional pack)
721. Language learning: difficulty grading of text
722. Text simplification levels (A1–C2)
723. Vocabulary list by CEFR level
724. AI writing assistant in notes (continue text)
725. Note summarization
726. Note question generation (self-test)
727. Voice notes transcription (whisper.cpp optional)
728. Meeting-notes action item extraction
729. Brainstorm mode (chat with no document)
730. Prompt library (saved prompts)
731. Custom prompt templates with variables
732. System prompt editor (advanced)
733. AI usage stats (tokens, time, battery)
734. CPU-only AI mode (force no GPU)
735. AI processing queue management
736. Cancel generation anytime
737. Background generation with notification
738. AI offline indicator (works offline badge)
739. Redaction detection (find PII, warn before share)
740. PII redact tool (names, emails, phones)
741. Document comparison summary (diff two docs)
742. Version-change summary (what changed v1 vs v2)
743. Contract clause risk flags (experimental)
744. Auto table of contents repair
745. PDF structure cleanup suggestions
746. Smart crop suggestions (trim margins)
747. Split document suggestions (by chapters)
748. Merge order suggestions
749. Duplicate paragraph detection within doc
750. Consistency checker (terminology drift)
751. Reading comprehension questions
752. Speed reading comprehension check
753. Podcast-style two-voice summary (experimental)
754. AI narrator tone presets (neutral/news/story)
755. Local embedding cache management
756. RAG chunk size tuning (advanced)
757. Retrieval debug panel (advanced)
758. Model benchmark panel (runs local benchmark)
759. Fallback to cloud AI (optional user API key: OpenAI/Anthropic/local server)
760. Full privacy mode (all AI disabled/locked by admin)

### I. Study & Learning Tools (761–830)

761. Spaced repetition for highlights
762. Review queue dashboard (due today)
763. Highlight → flashcard one-tap
764. Cloze deletion cards
765. Image occlusion cards (cover labels on images)
766. Study sessions with timer
767. Study streak tracking
768. Exam mode (hide notes, active recall)
769. Self-testing: blur text mode
770. Fill-in-the-blank generation
771. Matching exercise generation
772. Timeline generation from history texts
773. Concept map editor (manual)
774. Cornell notes template
775. SQ3R study template
776. Outlining tool nested
777. Outline → flashcards
778. Glossary builder per document
779. Formula sheet builder
780. Cheat-sheet generator (condensed notes)
781. Practice exam assembler (from multiple docs)
782. Grading rubric template
783. Project planner for research
784. Literature review matrix
785. Source evaluation checklist
786. Annotation color coding scheme presets (study methods)
787. Memory palace notes (text hooks)
788. Mnemonic generator
789. Pomodoro timer in app
790. Focus session with stats
791. Distraction blocker during focus
792. Study playlist (narration of highlights)
793. Teacher mode: build question sets
794. Student mode: receive question sets
795. Class/collection sharing (local network)
796. Reading group highlights merge view
797. Discussion thread on annotation (local)
798. Peer review workflow (comment statuses)
799. Grade tracker for assignments
800. Syllabus → schedule planner
801. Deadline reminders
802. Note linking to calendar (export .ics)
803. Flashcard print layouts
804. Flashcard test print (paper quiz)
805. Answer shuffling in quizzes
806. Confidence rating per flashcard
807. Leitner box system view
808. Review heatmap (GitHub-style)
809. Time-to-mastery estimate per deck
810. Weak-area detection report
811. Study plan generator (from exam date)
812. Daily study goal (minutes/cards)
813. Weekly study report
814. Export study data (JSON)
815. Import Anki decks
816. Import Quizlet (CSV export)
817. Note sequence/ordering
818. Audio notes (record voice)
819. Audio note playback speed
820. Sketch notes (ink canvas)
821. Math notes (KaTeX rendering)
822. Chemistry equation rendering
823. Code snippet highlighting in notes
824. Mermaid diagrams in notes
825. Note embedding of pages/screenshots
826. Note table of contents
827. Note split/merge
628. Note version history
629. Note word/sentence count goals
830. Focus reading timer log

### J. Accessibility & Health (831–880)

831. Screen reader support (ARIA full)
832. Keyboard-only navigation
833. Full shortcut customization (record keys)
834. Shortcut profiles (Vim/Sublime/Acrobat presets)
835. High contrast theme
836. Dyslexia-friendly font option
837. Dyslexia spacing option
838. Line focus ruler (colored band)
839. Read-aloud with word highlighting (combined)
840. Voice control navigation (on-device)
841. Switch control support
842. Colorblind-safe annotation palette
843. Reduced motion mode
844. Font size system-wide scaling
845. Cursor size scaling
846. Sticky keys-friendly toolbar
847. One-handed mode (mobile, left/right)
848. Haptic feedback toggles (mobile)
849. Audio cues for navigation (optional)
850. Braille display support (via OS)
851. TTS voice speed for accessibility presets
852. Caption-style narration text (large)
853. Print disability: DAISY export
854. EPUB 3 accessibility export
855. Plain-language mode simplification
856. Sign language video dictionary links (optional online)
857. 20-20-20 eye break reminders
858. Blue-light filter schedule
859. Reading position auto-pause reminders
860. Posture reminder
861. Water break reminders
862. Session time limits (parental)
863. Per-day usage stats
864. Reading in dark warnings
865. Auto-brightness follow toggle
866. Minimum contrast enforcement
867. Text-to-speech for UI elements
868. Simplified UI mode (elderly-friendly)
869. Big touch mode (mobile)
870. Shake-to-undo (mobile)
871. Undo/redo everywhere (Ctrl+Z/Y)
872. Confirmation dialogs verbosity setting
873. Safe mode (disable plugins/themes)
874. Crash recovery with session log
875. Battery low auto-pause TTS
876. Thermal throttling detection → reduce AI
877. Offline fallback for all online features (graceful)
878. Multilingual UI (30+ languages)
879. RTL UI layout support
880. Input method editor support (CJK)

### K. Themes, Appearance & UI Customization (881–940)

881. 10 curated themes
882. Custom theme builder
883. Accent color picker
884. Background texture options (paper grain)
885. Page color tint per document
886. Night mode auto-schedule (sunset/sunrise)
887. Auto theme by ambient light sensor
888. Rounded corners toggle
889. UI density (compact/comfortable/spacious)
890. Font family for UI
891. Font family for reading
892. Custom font import (TTF/OTF)
893. Cursor style options
894. Scrollbar style (thin/hidden/overlay)
895. Sidebar position (left/right)
896. Sidebar auto-collapse
897. Toolbar position (top/bottom/floating)
898. Toolbar customization (add/remove buttons)
899. Custom toolbars per mode
900. Reading progress bar styles
911. Page shadow intensity
912. Animation speed control
913. Animation off toggle
914. Transparency/blur effects toggle (Mica/Acrylic)
915. Window frame style (native/custom)
916. Always show page numbers toggle
917. Status bar widget selection
918. Grid/list default per section
919. Cover aspect ratio (book/A4/square)
920. Cover quality (render DPI)
921. Icon theme (outline/filled/duotone)
922. Splash screen customization
923. Home screen layout editor
924. Widgets on home (recent, goals, word of day)
925. Widget sizes editable
926. Per-workspace layouts
927. Multi-window support (drag tab to new window)
928. Window snapping layouts remembered
929. Title bar info customization
930. Bookmarks bar (favorites shelf)
931. Breadcrumb navigation bar
932. Tab styles (chrome-like/doc-like)
933. Color-coded tabs
934. Tab pinning
935. Tab groups
936. Saved window sessions/layouts
937. Presentation pointer tools (laser/spotlight)
938. Presentation timer overlay
939. Live captions overlay during narration
940. HUD customization (opacity/size)

### L. Import/Export/Interoperability (941–975)

941. Export pages as PNG/JPG
942. Export pages as SVG (vector)
943. Export page range as new PDF
944. Merge multiple PDFs
945. Split PDF by pages/bookmarks/size
946. Extract images from PDF
947. Extract fonts list
948. Extract embedded files
949. Export text as TXT/MD/DOCX
950. Export annotations as CSV/JSON/XFDF
951. Export highlights to Readwise (optional)
952. Export to Obsidian (markdown with links)
953. Export to Notion (optional API)
954. Export to Evernote (ENEX)
955. Print annotations-only pages
956. Send to Kindle (optional email)
957. Send to e-reader via USB (firmware formats EPUB)
958. Convert PDF → EPUB (basic flow export)
959. Convert EPUB → PDF
960. Import CHM/DJVU/TXT/HTML as convert-to-PDF
961. Markdown → PDF (notes print)
962. HTML → PDF (web page save as PDF)
963. Image → PDF (combine photos)
964. Office docs → PDF via system converters
965. LaTeX source compile (if local TeX installed)
966. Zotero integration (import citations)
967. Mendeley import
968. BibTeX import/export
969. DOI metadata fetch (optional)
970. Crossref lookup (optional)
971. Archive.org download (optional)
972. RSS of reading activity (private feed)
973. Web clipper companion (save URL as PDF)
974. CLI headless mode (convert/merge/OCR via command line)
975. Plugin SDK + API docs + sample plugins

### M. Power User, Security & System (976–1030)

976. Command line arguments (open with flags)
977. URI scheme handler (papyrus://open?file=)
978. Deep links from browser
979. Multi-user profiles (family PC)
980. Profile PIN/password lock
981. App-level password lock
982. Biometric lock (fingerprint/face mobile)
983. Database encryption (sqlcipher)
984. Encryption key in OS keychain
985. Auto-lock after idle
976. Secure folder (encrypted hidden docs)
977. Audit log of app actions
978. Disable telemetry toggle (opt-in only default)
979. Local-first sync engine (CRDT, peer-to-peer optional)
980. Sync via own server (WebDAV/Syncthing)
981. End-to-end encrypted cloud sync (optional service)
982. Conflict resolution UI for sync
983. Device manager (view linked devices)
984. Remote wipe of synced data
985. Plugin system (WASM sandboxed plugins)
986. Plugin marketplace (curated, optional online)
987. Theme/plugin developer mode
988. Hot reload for plugin dev
989. Custom CSS injection
990. Advanced settings JSON editor
991. Settings import/export
992. Settings sync across devices (optional)
993. Portable mode (USB stick, config in folder)
994. Silent install flags (enterprise MSI)
995. Enterprise policies (GPO/MDM: disable features)
996. MSI enterprise deployment
997. Auto-start with Windows toggle
998. Minimize to tray
999. Tray quick controls (play/pause narration)
1000. Global hotkeys (works when minimized)
1001. Second-screen companion (phone as remote)
1002. API server mode (local REST for automation)
1003. Webhook triggers (automation: finished reading, etc.)
1004. Backup scheduler (auto-backup weekly)
1005. Versioned backups (keep last N)
1006. Database vacuum/maintenance tool
1007. Log viewer (diagnostics)
1008. Performance profiler panel
1009. Memory usage display
1010. Render benchmark
1011. Crash report preview before sending
1012. Beta channel toggle
1013. Release notes in-app
1014. Feature voting/feedback panel (optional)
1015. Onboarding tutorial (interactive)
1016. Interactive shortcuts cheat sheet (hold ? key)
1017. Contextual tips system
1018. First-run model setup wizard
1019. Hardware recommendation wizard
1020. Migration tool from other readers (imports settings/books)
1021. License/attribution panel (open-source credits)
1022. Update changelog viewer
1023. Offline help center (built-in docs)
1024. Video tutorial library (bundled, optional pack)
1025. Community forum link (optional)
1026. Beta features flags panel
1027. A/B test opt-out
1028. Analytics dashboard (self-hosted, opt-in)
1029. Data export request (full GDPR export)
1030. Factory reset (clean slate)

*(~1,030 features enumerated across 13 modules)*

---

## PART 5 — Hardware Fit (Your GTX 1050 4GB / 16GB RAM / i7-7th Gen)

- **Default profile: "Balanced CPU"** — Kokoro on CPU (~0.3 RTF on your i7, comfortable), 1B AI models quantized Q4 in RAM (not VRAM).
- **Optional "GPU Boost" profile** — Kokoro via DirectML; AI via llama.cpp CUDA with `--gpu-layers` tuned to fit ~3GB VRAM.
- TTS batch size auto-tuned; memory guard: if RAM > 80%, reduce chunk buffer.
- AI models capped at 3B params on this class of hardware; UI clearly shows "this model may be slow on your device."

---

## PART 6 — Development Roadmap (18 months)

| Phase | Duration | Deliverables |
|---|---|---|
| **0. Foundation** | 4 weeks | Repo, CI (GitHub Actions: 6 targets), design system, Rust core skeleton, Tauri shells (Win/Linux/macOS), PDF.js viewer basic |
| **1. Core Reader** | 8 weeks | Features 1–160 (desktop), library 161–250, settings, themes |
| **2. TTS Audiobook** | 8 weeks | Features 251–360, Kokoro ONNX integration, audio dock, export MP3/M4B |
| **3. Dictionary** | 6 weeks | Features 361–450, WordNet pack, flashcards/SRS, language packs EN + 5 more |
| **4. Annotations + Search** | 8 weeks | Features 451–600, FTS5 indexing, command palette |
| **5. Mobile (Android/iOS)** | 10 weeks | Features in A–E adapted, Tauri Mobile, PDFium, ML Kit OCR, one-hand UI |
| **6. Web/PWA** | 6 weeks | WASM core build, browser TTS fallback, service worker offline |
| **7. OCR + AI** | 10 weeks | Features 601–760 (local only), model store |
| **8. Study Suite** | 8 weeks | Features 761–830, Anki interchange |
| **9. Polish + Launch** | 8 weeks | Accessibility audit (831–880), perf pass, app store submissions, PWA launch |

---

## PART 7 — Key Architecture Decisions (final)

1. **One React UI + one Rust core** for all 6 platforms; Capacitor only as documented fallback.
2. **Native Rust Kokoro** (no Python sidecar) — best packaging and memory profile.
3. **Dictionary is a first-class subsystem**, not an afterthought: offline WordNet/Wiktionary + SRS flashcards + pronunciation audio + Kokoro fallback.
4. **Local-first, privacy-first**: sync and cloud AI are strictly opt-in; everything works offline.
5. **SQLite/FTS5 + embeddings** = instant search + semantic search.
6. **Feature-gated performance**: CPU default, GPU optional, hardware wizard on first run.

This blueprint gives you a modern, cross-platform reader with narration, a built-in dictionary, and a full study suite — while staying realistic for your hardware.