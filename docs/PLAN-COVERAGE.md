# Plan coverage

**780 of 1005** blueprint features carry a source claim (77.6%).

A claim is a feature number written into a source comment. It says a developer said this file implements that feature. It does not say the implementation works — the test suites answer that.

| Module | Claimed | Total | Unclaimed |
| --- | ---: | ---: | ---: |
| A. Core PDF Reading | 129 | 160 | 31 |
| B. Library & File Management | 77 | 90 | 13 |
| C. Audiobook & TTS Engine | 95 | 110 | 15 |
| D. Built-in Dictionary & Language Tools | 76 | 79 | 3 |
| E. Annotations, Notes & Highlights | 81 | 89 | 8 |
| F. Search | 60 | 60 | 0 |
| G. OCR | 11 | 59 | 48 |
| H. AI Features (Local, Privacy-First) | 65 | 100 | 35 |
| I. Study & Learning Tools | 61 | 68 | 7 |
| J. Accessibility & Health | 39 | 50 | 11 |
| K. Themes, Appearance & UI Customization | 41 | 50 | 9 |
| L. Import/Export/Interoperability | 19 | 35 | 16 |
| M. Power User, Security & System | 26 | 55 | 29 |

## Unclaimed features

### A. Core PDF Reading

- 4. Open from command line / "Open with"
- 5. Double-click file association (installer-level)
- 8. Continuous horizontal scroll
- 58. Share selected text (system share sheet)
- 91. Annotation popups display
- 92. Form field display
- 93. Form filling (AcroForms) desktop
- 94. Form saving (fill & flatten)
- 95. Digital signature display
- 96. Attachment panel (embedded files)
- 97. Layer (OCG) panel for CAD/complex PDFs
- 98. Layer visibility toggling
- 99. Optional content rendering modes
- 100. Annotation/comment sidebar
- 106. Save a copy
- 107. Save as flattened copy
- 108. Save optimized (web-optimized, compressed)
- 115. Password-protected PDF opening
- 116. Password manager for PDFs (secure enclave)
- 117. Encrypted PDF save (re-encrypt with password)
- 118. Certificate-based decryption support
- 124. Multi-tab document interface
- 125. Split view: two documents side by side
- 126. Split view: two pages of same doc
- 127. Document compare view (visual diff)
- 128. Auto-reload file on external change
- 129. File-change conflict dialog
- 130. Recovery of unsaved session on crash
- 131. Session restore (reopen all tabs)
- 155. Multi-monitor window restore
- 156. Window always-on-top toggle

### B. Library & File Management

- 211. OPDS client (browse online catalogs) optional
- 212. OPDS download to library
- 213. WebDAV mount (ownCloud/Nextcloud)
- 214. SMB/network share browsing
- 215. Google Drive integration (optional)
- 216. Dropbox integration (optional)
- 217. OneDrive integration (optional)
- 218. iCloud Drive (macOS/iOS)
- 219. Local network transfer (Wi-Fi file drop)
- 220. QR-code file send to mobile app
- 223. Metadata auto-fetch (ISBN lookup online, optional)
- 224. Cover art fetch (optional online)
- 245. Send to device (cross-device share)

### C. Audiobook & TTS Engine

- 286. Pause on incoming call (mobile)
- 287. Duck audio with other apps toggle
- 288. Bluetooth headset controls (play/pause/skip)
- 289. Media session integration (lock screen controls)
- 290. Now-playing rich notification
- 294. Shake to reset sleep timer (mobile)
- 295. Auto-pause when silence detected (user asleep) — experimental
- 333. Lockscreen/car mode UI (big buttons)
- 334. Android Auto support
- 335. Apple CarPlay support
- 336. Wear OS remote control
- 337. Apple Watch companion
- 338. Head gesture skip (AirPods double-tap etc.)
- 339. Voice command control ("pause", "next chapter") on-device
- 345. Background playback on mobile (OS-level)

### D. Built-in Dictionary & Language Tools

- 448. Collocation display (words that go together)
- 449. Corpus frequency graphs (usage over decades)
- 450. Offline Wikipedia/Wiktionary full-text reader (optional pack, ZIM files)

### E. Annotations, Notes & Highlights

- 527. Note split view alongside document
- 534. Handwriting-to-text conversion (ink → text)
- 535. Shape recognition (drawn lines → perfect shapes)
- 536. Palm rejection (tablet/stylus)
- 537. Pressure sensitivity (stylus)
- 538. Tilt support (stylus)
- 539. Eraser by stylus flip (supported pens)
- 540. Annotation sync via cloud (optional)

### G. OCR

- 601. OCR scanned PDFs (Tesseract, 100+ languages)
- 602. On-device OCR (ML Kit mobile)
- 607. OCR language auto-detect
- 608. OCR language packs downloadable
- 609. OCR quality modes (fast/balanced/best)
- 610. Deskew auto-correction
- 611. Denoise preprocessing
- 612. Contrast enhancement for OCR
- 613. Multi-column OCR handling
- 614. Table structure detection (OCR tables → text grid)
- 615. Preserve OCR text positions → searchable layer
- 616. OCR hidden-text-layer embedding (searchable scanned PDF export)
- 617. OCR confidence display
- 618. Low-confidence word review UI
- 619. Manual correction of OCR text
- 620. Batch OCR entire library
- 622. OCR scheduling (Wi-Fi + charging only)
- 623. Handwriting OCR (experimental model)
- 624. Math formula OCR (pix2tex experimental)
- 625. OCR of embedded images in text PDFs
- 626. Screenshot-region OCR (screen capture tool)
- 627. Camera OCR (mobile: photo → text)
- 629. OCR text-to-speech directly
- 630. OCR → dictionary define
- 631. OCR translate
- 632. OCR export as TXT/DOCX
- 633. Side-by-side original vs OCR text view
- 635. OCR language per document override
- 636. Vertical text OCR (CJK/JA)
- 637. Mixed-language page OCR
- 638. OCR engine selection (Tesseract/ML Kit/Windows.Media)
- 639. OCR speed test in settings
- 640. Redact text via OCR search
- 641. OCR dictionary/spell-fix pass
- 642. Preserve reading order heuristics
- 643. Page segmentation mode override
- 644. OCR of stamps/signatures skip
- 645. Batch re-OCR with new engine
- 648. Skip OCR for image-only figures toggle
- 649. OCR result caching (don't re-run)
- 651. Thin/faded text enhancement filter
- 652. Remove background (stamp/paper texture removal)
- 653. Page curvature correction (book photo)
- 654. Finger/shadow removal (mobile scan)
- 655. Multi-page scan merge into one PDF
- 656. Scan-to-PDF with auto-crop
- 657. Scan color modes (B&W/document/photo)
- 658. e-reader "scan mode" continuous capture

### H. AI Features (Local, Privacy-First)

- 661. Local AI engine manager (download/delete models)
- 662. Model store UI (GGUF/ONNX models with size/RAM info)
- 673. TL;DR sidebar always available
- 674. Ask questions about document (RAG chat)
- 675. Chat grounded with citations (page numbers)
- 676. Click citation → jump to passage
- 677. Highlighted source passages in chat answer
- 678. Multi-document chat (chat across several open docs)
- 683. Simplify complex passages
- 684. Rewrite for clarity (keeps meaning)
- 685. Grammar/spelling check for notes
- 686. Translation of selections (local NLLB model optional)
- 690. Flashcard auto-generation from chapter
- 693. Essay question generation
- 694. Study guide generation
- 700. Analogy generator for hard concepts
- 701. "Continue reading" next-section prediction
- 710. Fact vs opinion marking (experimental)
- 712. Figure/chart description (vision model optional)
- 713. Formula explanation (LaTeX OCR + explain)
- 720. Math solver hints (step explanations, optional pack)
- 724. AI writing assistant in notes (continue text)
- 725. Note summarization
- 726. Note question generation (self-test)
- 727. Voice notes transcription (whisper.cpp optional)
- 728. Meeting-notes action item extraction
- 729. Brainstorm mode (chat with no document)
- 737. Background generation with notification
- 741. Document comparison summary (diff two docs)
- 742. Version-change summary (what changed v1 vs v2)
- 743. Contract clause risk flags (experimental)
- 751. Reading comprehension questions
- 752. Speed reading comprehension check
- 753. Podcast-style two-voice summary (experimental)
- 759. Fallback to cloud AI (optional user API key: OpenAI/Anthropic/local server)

### I. Study & Learning Tools

- 795. Class/collection sharing (local network)
- 820. Sketch notes (ink canvas)
- 821. Math notes (KaTeX rendering)
- 822. Chemistry equation rendering
- 823. Code snippet highlighting in notes
- 824. Mermaid diagrams in notes
- 825. Note embedding of pages/screenshots

### J. Accessibility & Health

- 847. One-handed mode (mobile, left/right)
- 848. Haptic feedback toggles (mobile)
- 850. Braille display support (via OS)
- 853. Print disability: DAISY export
- 854. EPUB 3 accessibility export
- 856. Sign language video dictionary links (optional online)
- 865. Auto-brightness follow toggle
- 867. Text-to-speech for UI elements
- 876. Thermal throttling detection → reduce AI
- 878. Multilingual UI (30+ languages)
- 880. Input method editor support (CJK)

### K. Themes, Appearance & UI Customization

- 881. 10 curated themes
- 887. Auto theme by ambient light sensor
- 926. Per-workspace layouts
- 927. Multi-window support (drag tab to new window)
- 928. Window snapping layouts remembered
- 934. Tab pinning
- 935. Tab groups
- 936. Saved window sessions/layouts
- 939. Live captions overlay during narration

### L. Import/Export/Interoperability

- 951. Export highlights to Readwise (optional)
- 953. Export to Notion (optional API)
- 956. Send to Kindle (optional email)
- 957. Send to e-reader via USB (firmware formats EPUB)
- 958. Convert PDF → EPUB (basic flow export)
- 959. Convert EPUB → PDF
- 962. HTML → PDF (web page save as PDF)
- 964. Office docs → PDF via system converters
- 965. LaTeX source compile (if local TeX installed)
- 966. Zotero integration (import citations)
- 967. Mendeley import
- 969. DOI metadata fetch (optional)
- 970. Crossref lookup (optional)
- 971. Archive.org download (optional)
- 972. RSS of reading activity (private feed)
- 973. Web clipper companion (save URL as PDF)

### M. Power User, Security & System

- 982. Biometric lock (fingerprint/face mobile)
- 983. Database encryption (sqlcipher)
- 984. Encryption key in OS keychain
- 986. Plugin marketplace (curated, optional online)
- 988. Hot reload for plugin dev
- 992. Settings sync across devices (optional)
- 994. Silent install flags (enterprise MSI)
- 995. Enterprise policies (GPO/MDM: disable features)
- 996. MSI enterprise deployment
- 997. Auto-start with Windows toggle
- 998. Minimize to tray
- 999. Tray quick controls (play/pause narration)
- 1000. Global hotkeys (works when minimized)
- 1001. Second-screen companion (phone as remote)
- 1002. API server mode (local REST for automation)
- 1003. Webhook triggers (automation: finished reading, etc.)
- 1012. Beta channel toggle
- 1013. Release notes in-app
- 1014. Feature voting/feedback panel (optional)
- 1016. Interactive shortcuts cheat sheet (hold ? key)
- 1017. Contextual tips system
- 1020. Migration tool from other readers (imports settings/books)
- 1022. Update changelog viewer
- 1023. Offline help center (built-in docs)
- 1024. Video tutorial library (bundled, optional pack)
- 1025. Community forum link (optional)
- 1026. Beta features flags panel
- 1028. Analytics dashboard (self-hosted, opt-in)
- 1029. Data export request (full GDPR export)

## Duplicate numbers in the blueprint

- 105 appears more than once in Plan.md. Kept: "Print booklet layout". Also: "Auto language detection of document".
- 459 appears more than once in Plan.md. Kept: "Sticky note (icon + popup)". Also: "Named bookmarks".
- 601 appears more than once in Plan.md. Kept: "OCR scanned PDFs (Tesseract, 100+ languages)". Also: "OCR on import automatically (toggle)".
- 628 appears more than once in Plan.md. Kept: "OCR text copy directly". Also: "Note version history".
- 629 appears more than once in Plan.md. Kept: "OCR text-to-speech directly". Also: "Note word/sentence count goals".
- 976 appears more than once in Plan.md. Kept: "Command line arguments (open with flags)". Also: "Secure folder (encrypted hidden docs)".
- 977 appears more than once in Plan.md. Kept: "URI scheme handler (papyrus://open?file=)". Also: "Audit log of app actions".
- 978 appears more than once in Plan.md. Kept: "Deep links from browser". Also: "Disable telemetry toggle (opt-in only default)".
- 979 appears more than once in Plan.md. Kept: "Multi-user profiles (family PC)". Also: "Local-first sync engine (CRDT, peer-to-peer optional)".
- 980 appears more than once in Plan.md. Kept: "Profile PIN/password lock". Also: "Sync via own server (WebDAV/Syncthing)".
- 981 appears more than once in Plan.md. Kept: "App-level password lock". Also: "End-to-end encrypted cloud sync (optional service)".
- 982 appears more than once in Plan.md. Kept: "Biometric lock (fingerprint/face mobile)". Also: "Conflict resolution UI for sync".
- 983 appears more than once in Plan.md. Kept: "Database encryption (sqlcipher)". Also: "Device manager (view linked devices)".
- 984 appears more than once in Plan.md. Kept: "Encryption key in OS keychain". Also: "Remote wipe of synced data".
- 985 appears more than once in Plan.md. Kept: "Auto-lock after idle". Also: "Plugin system (WASM sandboxed plugins)".

## Claims by feature

| Feature | Description | Claimed in |
| ---: | --- | --- |
| 1 | Open PDF via file dialog | `src/components/Sidebar.tsx:58` |
| 2 | Drag-and-drop PDF opening | `src/App.tsx:69`, `src/App.tsx:171`, `src/components/RecentFiles.tsx:11` (+4) |
| 3 | Open from recent files | `src/App.tsx:69`, `src/App.tsx:171`, `src/components/RecentFiles.tsx:11` (+4) |
| 4 | Open from command line / "Open with" | — |
| 5 | Double-click file association (installer-level) | — |
| 6 | Single-page view | `src/components/ReaderSurface.test.tsx:334`, `src/components/ReaderSurface.tsx:635`, `src/components/ReaderSurface.tsx:1495` |
| 7 | Continuous vertical scroll | `src/components/PdfScrollView.tsx:86`, `src/components/ReaderSurface.test.tsx:334`, `src/components/ReaderSurface.tsx:635` |
| 8 | Continuous horizontal scroll | — |
| 9 | Two-page book spread | `src/components/ReaderSurface.test.tsx:334`, `src/components/ReaderSurface.tsx:635`, `src/components/ReaderSurface.tsx:1185` (+5) |
| 10 | Right-to-left spread support | `src/components/ReaderSurface.tsx:1185`, `src/components/SpreadSurface.test.tsx:222`, `src/components/SpreadSurface.tsx:29` (+5) |
| 11 | Cover page spread handling | `src/components/ReaderSurface.tsx:1185`, `src/components/SpreadSurface.test.tsx:199`, `src/components/SpreadSurface.tsx:61` (+4) |
| 12 | Zoom in (pinch, ctrl+scroll, buttons) | `src/components/ReaderSurface.tsx:1109`, `src/components/ZoomControl.test.tsx:7`, `src/components/ZoomControl.test.tsx:15` (+2) |
| 13 | Zoom out | `src/components/ReaderSurface.tsx:1109`, `src/components/ZoomControl.test.tsx:7`, `src/components/ZoomControl.test.tsx:15` (+2) |
| 14 | Zoom to percentage (custom input) | `src/components/ReaderSurface.tsx:1109`, `src/components/ZoomControl.test.tsx:7`, `src/components/ZoomControl.test.tsx:45` (+2) |
| 15 | Zoom fit-to-width | `src/components/PdfViewer.test.tsx:322`, `src/components/ReaderSurface.tsx:1123`, `src/lib/fitModes.test.ts:14` (+7) |
| 16 | Zoom fit-to-page | `src/components/PdfViewer.test.tsx:322`, `src/components/ReaderSurface.tsx:1123`, `src/lib/fitModes.test.ts:59` (+5) |
| 17 | Zoom fit-to-text-column | `src/components/ReaderSurface.tsx:1145`, `src/lib/fitModes.ts:20`, `src/lib/navigation.test.ts:119` (+4) |
| 18 | Zoom memory per document | `src/components/ReaderSurface.tsx:787`, `src/lib/api.ts:142`, `src/lib/api.ts:182` (+9) |
| 19 | Zoom animation smoothing | `src/components/ReaderSurface.tsx:338`, `src/components/ReaderSurface.tsx:1109`, `src/components/ZoomControl.test.tsx:7` (+6) |
| 20 | Rotation 90° clockwise | `src/components/PageThumbnail.tsx:18`, `src/components/PdfPage.tsx:38`, `src/components/PdfPageCanvas.tsx:13` (+10) |
| 21 | Rotation 90° counterclockwise | `src/components/PageThumbnail.tsx:18`, `src/components/PdfPage.tsx:38`, `src/components/PdfPageCanvas.tsx:13` (+10) |
| 22 | Auto-rotation by page dimensions | `src/components/PageThumbnail.tsx:18`, `src/components/PdfPage.tsx:38`, `src/components/PdfPageCanvas.tsx:13` (+11) |
| 23 | Page number input jump | `src/components/PageScrubber.tsx:9`, `src/lib/navigation.ts:406` |
| 24 | Slider scrubber navigation | `src/components/PageScrubber.test.tsx:6`, `src/components/PageScrubber.test.tsx:42`, `src/components/PageScrubber.tsx:9` (+3) |
| 25 | Thumbnail sidebar (resizable) | `src/components/PdfViewer.tsx:44`, `src/components/ReaderSurface.tsx:1314`, `src/components/ThumbnailRail.test.tsx:193` (+6) |
| 26 | Thumbnail lazy loading | `src/components/PdfViewer.tsx:44`, `src/components/ReaderSurface.tsx:1314`, `src/components/ThumbnailRail.tsx:53` (+1) |
| 27 | Thumbnail page preview on scrub | `src/components/PageScrubber.test.tsx:6`, `src/components/PageScrubber.test.tsx:76`, `src/components/PageScrubber.tsx:9` (+4) |
| 28 | Scroll-to-page by hash/URL | `src/components/ReaderSurface.tsx:775`, `src/lib/navigation.test.ts:337`, `src/lib/navigation.ts:571` |
| 29 | Smooth scroll animations | `src/components/ReaderSurface.tsx:338` |
| 30 | Page transition: none | `src/components/PageTransition.tsx:5`, `src/components/ReaderSurface.tsx:1657`, `src/components/ReaderSurface.tsx:1974` (+2) |
| 31 | Page transition: fade | `src/components/PageTransition.tsx:5`, `src/components/ReaderSurface.tsx:1657`, `src/components/ReaderSurface.tsx:1974` (+2) |
| 32 | Page transition: slide | `src/components/PageTransition.tsx:5`, `src/components/ReaderSurface.tsx:1657`, `src/components/ReaderSurface.tsx:1974` (+2) |
| 33 | Page transition: 3D flip | `src/components/PageTransition.tsx:5`, `src/components/ReaderSurface.tsx:1657`, `src/components/ReaderSurface.tsx:1974` (+2) |
| 34 | Page transition: curl (optional performance mode) | `src/components/PageTransition.tsx:5`, `src/components/ReaderSurface.tsx:1657`, `src/components/ReaderSurface.tsx:1974` (+2) |
| 35 | Spread/book mode gutters | `src/components/PdfViewer.test.tsx:102`, `src/components/SpreadSurface.test.tsx:72`, `src/components/SpreadSurface.test.tsx:160` (+2) |
| 36 | Margin adjustment (narrow/medium/wide/custom) | `src/components/PdfScrollView.tsx:78`, `src/components/PdfScrollView.tsx:132`, `src/components/PdfViewer.tsx:131` (+21) |
| 37 | Column mode: single | `src/components/ReaderSurface.test.tsx:115`, `src/components/ReaderSurface.test.tsx:436`, `src/components/ReaderSurface.tsx:56` (+17) |
| 38 | Column mode: two columns | `src/components/ReaderSurface.test.tsx:115`, `src/components/ReaderSurface.test.tsx:436`, `src/components/ReaderSurface.tsx:56` (+19) |
| 39 | Column mode: three columns | `src/components/ReaderSurface.test.tsx:115`, `src/components/ReaderSurface.test.tsx:436`, `src/components/ReaderSurface.tsx:56` (+17) |
| 40 | Reflowable text mode (extract & reflow) | `src/components/ReaderSurface.test.tsx:459`, `src/components/ReaderSurface.tsx:1224`, `src/lib/readingColumns.test.ts:30` (+3) |
| 41 | Reading line-height control | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 42 | Reading font-family control (PDF fonts permitting) | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 43 | Letter-spacing control | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 44 | Word-spacing control | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 45 | Paragraph spacing control | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 46 | Background dimming around page | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 47 | Page shadow toggle | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:30`, `src/lib/readerExperience.ts:5` |
| 48 | Fullscreen reading | `src/components/ReaderSurface.tsx:898`, `src/components/ReaderSurface.tsx:1535`, `src/components/ReaderSurface.tsx:1678` (+4) |
| 49 | Presentation mode | `src/components/ReaderSurface.tsx:1678`, `src/lib/readerWindow.ts:475`, `src/store/prefs.ts:86` |
| 50 | Kiosk mode (lock UI for kids/displays) | `src/components/ReaderSurface.tsx:1678`, `src/lib/readerWindow.ts:475`, `src/lib/readerWindow.ts:543` (+1) |
| 51 | Text selection (word) | `src/components/PdfTextLayer.tsx:177`, `e2e/fixtures/viewer.tsx:27` |
| 52 | Text selection (line) | `src/components/PdfTextLayer.tsx:177`, `e2e/fixtures/viewer.tsx:27` |
| 53 | Text selection (paragraph) | `src/components/PdfTextLayer.tsx:177`, `e2e/fixtures/viewer.tsx:27` |
| 54 | Select all text on page | `src/components/ReaderSurface.test.tsx:57`, `src/components/ReaderSurface.test.tsx:469`, `src/components/ReaderSurface.tsx:56` (+5) |
| 55 | Copy selected text | `src/components/ReaderSurface.tsx:2089`, `src/components/SelectionToolbar.tsx:41` |
| 56 | Copy with citation (page number + doc title) | `src/components/ReaderSurface.tsx:2089`, `src/components/SelectionToolbar.tsx:41`, `src/lib/pdfText.ts:188` |
| 57 | Copy as plain text / preserve line breaks | `src/components/SelectionToolbar.test.tsx:218`, `src/components/SelectionToolbar.tsx:123`, `src/components/SelectionToolbar.tsx:232` (+4) |
| 58 | Share selected text (system share sheet) | — |
| 59 | Text-to-speech selection directly | `src/components/ReaderSurface.tsx:2089`, `src/components/SelectionToolbar.tsx:41` |
| 60 | Define selection in dictionary | `src/components/ReaderSurface.tsx:881`, `src/components/ReaderSurface.tsx:2089`, `src/components/SelectionToolbar.tsx:41` (+2) |
| 61 | Translate selection | `src/lib/pdfText.ts:206` |
| 62 | Search Google/web for selection | `src/components/ReaderSurface.tsx:56`, `src/components/SelectionToolbar.test.tsx:240`, `src/components/SelectionToolbar.tsx:152` (+6) |
| 63 | Smart selection (auto-expand to sentence) | `src/lib/sentence.test.ts:5`, `src/lib/sentence.test.ts:48`, `src/lib/sentence.ts:2` |
| 64 | Column-aware text selection | `src/lib/columns.test.ts:5`, `src/lib/columns.test.ts:24`, `src/lib/columns.test.ts:85` (+2) |
| 65 | Selection highlight persists in session | `src/components/ReaderSurface.test.tsx:511`, `src/components/ReaderSurface.tsx:56`, `src/components/ReaderSurface.tsx:720` (+14) |
| 66 | Pan tool (hand tool) | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 67 | Select tool toggle | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 68 | Marquee zoom tool | `src/components/ReaderSurface.tsx:1718`, `src/components/ReaderSurface.tsx:2019`, `src/components/TypographyPanel.tsx:25` (+2) |
| 69 | In-document text search (Ctrl+F) | `src/components/ReaderSurface.test.tsx:108`, `src/components/ReaderSurface.test.tsx:490`, `src/components/ReaderSurface.tsx:595` |
| 70 | Search next match | `src/components/ReaderSurface.tsx:770`, `src/components/ReaderSurface.tsx:864`, `src/components/ReaderSurface.tsx:1894` (+3) |
| 71 | Search previous match | `src/components/ReaderSurface.tsx:770`, `src/components/ReaderSurface.tsx:864`, `src/components/ReaderSurface.tsx:1894` (+3) |
| 72 | Highlight all matches | `src/lib/navigation.test.ts:501`, `src/lib/navigation.ts:784`, `src/lib/navigation.ts:842` |
| 73 | Case-sensitive search toggle | `src/components/ReaderSurface.tsx:224`, `src/components/ReaderSurface.tsx:1836`, `src/lib/readerWindow.ts:832` |
| 74 | Whole-word search toggle | `src/components/ReaderSurface.tsx:224`, `src/components/ReaderSurface.tsx:1836`, `src/lib/readerWindow.ts:832` |
| 75 | Regex search toggle | `src/components/ReaderSurface.tsx:224`, `src/components/ReaderSurface.tsx:1836`, `src/lib/readerWindow.ts:832` |
| 76 | Search across current page only toggle | `src/components/ReaderSurface.tsx:224`, `src/components/ReaderSurface.tsx:1836`, `src/lib/readerWindow.ts:832` |
| 77 | Match counter display (3/42) | `src/components/ReaderSurface.tsx:2129` |
| 78 | Search result navigation chips | `src/components/ReaderSurface.tsx:770`, `src/components/ReaderSurface.tsx:1894`, `src/lib/navigation.test.ts:501` (+1) |
| 79 | Quick jump to top of page | `src/components/ReaderSurface.tsx:671`, `src/lib/readerWindow.ts:915` |
| 80 | Quick jump to bottom | `src/components/ReaderSurface.tsx:675`, `src/lib/readerWindow.ts:915` |
| 81 | Go back to previous location (history stack) | `src/components/ReaderSurface.tsx:762`, `src/components/ReaderSurface.tsx:847`, `src/components/ReaderSurface.tsx:1086` (+11) |
| 82 | Go forward in location history | `src/components/ReaderSurface.tsx:762`, `src/components/ReaderSurface.tsx:847`, `src/components/ReaderSurface.tsx:1086` (+11) |
| 83 | Breadcrumb of recent pages | `src/components/ReaderSurface.tsx:1755` |
| 84 | Overview mode (grid of all pages) | `src/components/OverviewGrid.test.tsx:15`, `src/components/OverviewGrid.tsx:40`, `src/components/PdfViewer.test.tsx:243` (+17) |
| 85 | Chapter/TOC sidebar with indentation | `src/components/OutlinePanel.tsx:15`, `src/components/ReaderSurface.tsx:364` |
| 86 | TOC click navigation | `src/lib/navigation.test.ts:364`, `src/lib/navigation.ts:605` |
| 87 | TOC sync with current position | `src/lib/navigation.test.ts:364`, `src/lib/navigation.ts:605`, `src/lib/navigation.ts:609` |
| 88 | Named destination navigation | `src/lib/navigation.test.ts:537`, `src/lib/navigation.ts:849` |
| 89 | Internal link support (clickable links) | `src/lib/readerToolsApi.ts:389`, `src/lib/readerToolsApi.ts:405`, `src-tauri/src/commands/properties.rs:2` (+5) |
| 90 | External link handling (open in browser, with confirmation) | `src/lib/readerToolsApi.ts:428`, `src/lib/readerToolsApi.ts:443`, `src-tauri/src/commands/properties.rs:2` (+3) |
| 91 | Annotation popups display | — |
| 92 | Form field display | — |
| 93 | Form filling (AcroForms) desktop | — |
| 94 | Form saving (fill & flatten) | — |
| 95 | Digital signature display | — |
| 96 | Attachment panel (embedded files) | — |
| 97 | Layer (OCG) panel for CAD/complex PDFs | — |
| 98 | Layer visibility toggling | — |
| 99 | Optional content rendering modes | — |
| 100 | Annotation/comment sidebar | — |
| 101 | Print document | `src/components/ReaderSurface.tsx:917`, `src/components/ReaderSurface.tsx:1548`, `src/lib/readerToolsApi.ts:533` |
| 102 | Print current page only | `src/components/ReaderSurface.tsx:917`, `src/components/ReaderSurface.tsx:1548`, `src/lib/readerToolsApi.ts:533` |
| 103 | Print page range | `src/components/ReaderSurface.tsx:917`, `src/components/ReaderSurface.tsx:1548`, `src/lib/readerToolsApi.ts:533` |
| 104 | Print fit settings | `src/components/ReaderSurface.tsx:917`, `src/components/ReaderSurface.tsx:1548`, `src/lib/readerToolsApi.ts:533` |
| 105 | Print booklet layout | `src/components/ReaderSurface.tsx:917`, `src/components/ReaderSurface.tsx:1548`, `src/lib/readerToolsApi.ts:533` |
| 106 | Save a copy | — |
| 107 | Save as flattened copy | — |
| 108 | Save optimized (web-optimized, compressed) | — |
| 109 | Document properties panel (title, author, pages, size, dates) | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+5) |
| 110 | Metadata editing | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+8) |
| 111 | PDF version display | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+5) |
| 112 | File size display | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+5) |
| 113 | Page dimensions display | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+5) |
| 114 | Permissions/restriction flags display | `src/components/PropertiesPanel.tsx:14`, `src/components/ReaderSurface.tsx:1402`, `src/components/ReaderSurface.tsx:2061` (+8) |
| 115 | Password-protected PDF opening | — |
| 116 | Password manager for PDFs (secure enclave) | — |
| 117 | Encrypted PDF save (re-encrypt with password) | — |
| 118 | Certificate-based decryption support | — |
| 119 | Memory-efficient large-file mode (>1GB files) | `src/components/ReaderSurface.tsx:1694`, `src/lib/readerWindow.ts:579`, `src/store/prefs.ts:75` |
| 120 | Lazy page rendering | `src/lib/renderingPolicy.test.ts:2`, `src/lib/renderingPolicy.test.ts:24`, `src/lib/renderingPolicy.ts:5` |
| 121 | Render quality toggle (draft/balanced/high) | `src/components/PdfPageCanvas.tsx:55`, `src/components/ReaderSurface.tsx:1694`, `src/lib/readerWindow.ts:579` (+1) |
| 122 | GPU-accelerated canvas rendering toggle | `src/lib/renderingPolicy.test.ts:2`, `src/lib/renderingPolicy.test.ts:49`, `src/lib/renderingPolicy.ts:5` |
| 123 | Battery-saver rendering mode | `src/lib/renderingPolicy.test.ts:2`, `src/lib/renderingPolicy.test.ts:59`, `src/lib/renderingPolicy.ts:5` |
| 124 | Multi-tab document interface | — |
| 125 | Split view: two documents side by side | — |
| 126 | Split view: two pages of same doc | — |
| 127 | Document compare view (visual diff) | — |
| 128 | Auto-reload file on external change | — |
| 129 | File-change conflict dialog | — |
| 130 | Recovery of unsaved session on crash | — |
| 131 | Session restore (reopen all tabs) | — |
| 132 | Reading progress bar (thin top bar) | `src/components/PdfScrollView.tsx:280`, `src/components/ReaderSurface.tsx:424`, `src/components/ReaderSurface.tsx:1793` (+3) |
| 133 | Estimated reading time display | `src/components/ReaderSurface.tsx:405`, `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5` (+6) |
| 134 | Word count per document | `src/components/ReaderSurface.tsx:405`, `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5` (+4) |
| 135 | Character count | `src/components/ReaderSurface.tsx:405`, `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5` (+1) |
| 136 | Page-by-page word density | `src/components/ReaderSurface.tsx:405`, `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5` (+4) |
| 137 | Reading speed calibration (tests your wpm) | `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5`, `src/components/ReadingModesBar.tsx:43` (+4) |
| 138 | Speed-reading mode (RSVP word display) | `src/App.tsx:329`, `src/components/ReadingModesBar.tsx:41`, `src/components/RsvpOverlay.tsx:18` (+3) |
| 139 | Speed-reading adjustable wpm | `src/App.tsx:329`, `src/components/RsvpOverlay.tsx:18`, `src/components/RsvpOverlay.tsx:51` (+7) |
| 140 | Speed-reading chunk size (1/2/3 words) | `src/App.tsx:329`, `src/components/RsvpOverlay.tsx:18`, `src/components/RsvpOverlay.tsx:49` (+6) |
| 141 | Speed-reading ORP focal point highlight | `src/App.tsx:329`, `src/components/RsvpOverlay.tsx:18`, `src/lib/rsvp.test.ts:68` (+5) |
| 142 | Bionic reading mode (bold word prefixes) | `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5`, `src/components/ReadingModesBar.tsx:27` (+7) |
| 143 | Bionic reading intensity slider | `src/components/ReaderSurface.tsx:1776`, `src/components/ReadingModesBar.tsx:5`, `src/components/ReadingModesBar.tsx:31` (+4) |
| 144 | Focus mode (dim all but current paragraph) | `src/components/PdfPage.tsx:67`, `src/components/PdfScrollView.tsx:65`, `src/components/PdfTextLayer.tsx:44` (+13) |
| 145 | Typewriter auto-scroll | `src/components/PdfScrollView.tsx:67`, `src/components/PdfTextLayer.tsx:53`, `src/components/PdfViewer.tsx:89` (+8) |
| 146 | Paragraph-by-paragraph scrolling | `src/components/PdfScrollView.tsx:67`, `src/components/PdfTextLayer.tsx:53`, `src/components/PdfViewer.tsx:89` (+7) |
| 147 | Scrollbar minimap (page preview rail) | `src/components/PdfViewer.tsx:544`, `src/components/ScrollMinimap.test.tsx:8`, `src/components/ScrollMinimap.test.tsx:69` (+11) |
| 148 | Click minimap to jump | `src/components/PdfViewer.tsx:544`, `src/components/ScrollMinimap.test.tsx:8`, `src/components/ScrollMinimap.test.tsx:115` (+9) |
| 149 | Visual scrollbar page markers (highlights/bookmarks shown) | `src/components/PdfViewer.tsx:64`, `src/components/PdfViewer.tsx:72`, `src/components/PdfViewer.tsx:544` (+38) |
| 150 | Freeze header option | `src/components/ReaderSurface.tsx:2112`, `src/components/StatusBar.test.tsx:6`, `src/components/StatusBar.tsx:11` (+2) |
| 151 | Status bar toggle (page x/y, zoom %, time) | `src/components/ReaderSurface.tsx:2112`, `src/components/StatusBar.test.tsx:6`, `src/components/StatusBar.test.tsx:48` (+4) |
| 152 | Clock display in status bar toggle | `src/components/ReaderSurface.tsx:2112`, `src/components/StatusBar.test.tsx:6`, `src/components/StatusBar.test.tsx:70` (+7) |
| 153 | Battery indicator in status bar toggle | `src/components/ReaderSurface.tsx:2112`, `src/components/StatusBar.test.tsx:6`, `src/components/StatusBar.test.tsx:87` (+7) |
| 154 | Page thumbnail on hover over scrollbar | `src/components/PageScrubber.tsx:116` |
| 155 | Multi-monitor window restore | — |
| 156 | Window always-on-top toggle | — |
| 157 | Compact mode (minimal chrome) | `src/App.tsx:152`, `src/components/StatusBar.test.tsx:112`, `src/components/StatusBar.tsx:202` (+3) |
| 158 | Zen mode (everything hidden, auto-show on mouse move) | `src/App.tsx:152`, `src/components/StatusBar.test.tsx:112`, `src/components/StatusBar.tsx:44` (+4) |
| 159 | Lock zoom toggle (pinch doesn't change zoom) | `src/store/prefs.ts:319` |
| 160 | Invert colors for images only (smart invert) | `src/components/PageThumbnail.tsx:20`, `src/components/PageTintPicker.tsx:6`, `src/components/PdfScrollView.tsx:45` (+7) |
| 161 | Local library view (grid/list) | `src-tauri/src/commands/library.rs:2` |
| 162 | Document cover thumbnails auto-generated | `src-tauri/src/commands/library.rs:2` |
| 163 | Folder watching (auto-import) | `src-tauri/src/commands/library.rs:2` |
| 164 | Import via drag folder | `src-tauri/src/commands/library.rs:2` |
| 165 | Import from scanner (WIA/TWAIN) | `src-tauri/src/commands/library.rs:2` |
| 166 | Import from phone camera (mobile scan) | `src-tauri/src/commands/library.rs:2` |
| 167 | Recent documents list | `src-tauri/src/commands/library.rs:2` |
| 168 | Recently read with progress indicators | `src/lib/dictionary.ts:775`, `src-tauri/src/commands/library.rs:2` |
| 169 | Continue reading shelf | `src-tauri/src/commands/library.rs:2` |
| 170 | Favorites/starred documents | `src-tauri/src/commands/library.rs:2` |
| 171 | Custom collections/shelves | `src-tauri/src/commands/library.rs:2` |
| 172 | Nested collections | `src-tauri/src/commands/library.rs:2` |
| 173 | Drag-and-drop into collections | `src-tauri/src/commands/library.rs:2` |
| 174 | Tags system (multi-tag) | `src-tauri/src/commands/library.rs:2` |
| 175 | Tag colors | `src-tauri/src/commands/library.rs:2` |
| 176 | Tag-based filtering | `src-tauri/src/commands/library.rs:2` |
| 177 | Smart collections (rules: author, tag, unread) | `src-tauri/src/commands/library.rs:2` |
| 178 | Ratings (1–5 stars) | `src-tauri/src/commands/library.rs:2` |
| 179 | Read status: unread/reading/finished | `src-tauri/src/commands/library.rs:2` |
| 180 | Reading progress % on covers | `src-tauri/src/commands/library.rs:2` |
| 181 | Bookmarks per document sync | `src-tauri/src/commands/library.rs:2` |
| 182 | Duplicate detection (hash) | `src-tauri/src/commands/library.rs:2` |
| 183 | Duplicate merge dialog | `src-tauri/src/commands/library.rs:2` |
| 184 | Missing file detection & relink | `src-tauri/src/commands/library.rs:2` |
| 185 | Rename document (title metadata) | `src-tauri/src/commands/library.rs:2` |
| 186 | Batch import | `src-tauri/src/commands/library.rs:2` |
| 187 | Batch tag | `src-tauri/src/commands/library.rs:2` |
| 188 | Batch delete | `src-tauri/src/commands/library.rs:2` |
| 189 | Batch export | `src-tauri/src/commands/library.rs:2` |
| 190 | Library search (title/author) | `src-tauri/src/commands/library.rs:2` |
| 191 | Filter by file size | `src-tauri/src/commands/library.rs:2` |
| 192 | Filter by page count | `src-tauri/src/commands/library.rs:2` |
| 193 | Filter by date added | `src-tauri/src/commands/library.rs:2` |
| 194 | Filter by date read | `src-tauri/src/commands/library.rs:2` |
| 195 | Sort by title/author/date/size/progress | `src-tauri/src/commands/library.rs:2` |
| 196 | Grid density control | `src-tauri/src/commands/library.rs:2` |
| 197 | Cover size slider | `src-tauri/src/commands/library.rs:2` |
| 198 | List view with columns | `src-tauri/src/commands/library.rs:2` |
| 199 | Table view with custom columns | `src-tauri/src/commands/library.rs:2` |
| 200 | Virtualized scrolling (100k docs smooth) | `src-tauri/src/commands/library.rs:2` |
| 201 | Select all | `src-tauri/src/commands/library.rs:2` |
| 202 | Invert selection | `src-tauri/src/commands/library.rs:2` |
| 203 | Library statistics dashboard (books, pages read, hours listened) | `src-tauri/src/commands/library.rs:2` |
| 204 | Reading streaks calendar | `src-tauri/src/commands/library.rs:2` |
| 205 | Reading goals (books/pages per month) | `src-tauri/src/commands/library.rs:2` |
| 206 | Goal progress rings | `src-tauri/src/commands/library.rs:2` |
| 207 | Annual reading recap (year in review) | `src-tauri/src/commands/library.rs:2` |
| 208 | Author grouping view | `src-tauri/src/commands/library.rs:2` |
| 209 | Series grouping view | `src-tauri/src/commands/library.rs:2` |
| 210 | Series reading order | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 211 | OPDS client (browse online catalogs) optional | — |
| 212 | OPDS download to library | — |
| 213 | WebDAV mount (ownCloud/Nextcloud) | — |
| 214 | SMB/network share browsing | — |
| 215 | Google Drive integration (optional) | — |
| 216 | Dropbox integration (optional) | — |
| 217 | OneDrive integration (optional) | — |
| 218 | iCloud Drive (macOS/iOS) | — |
| 219 | Local network transfer (Wi-Fi file drop) | — |
| 220 | QR-code file send to mobile app | — |
| 221 | Auto-organize rule engine (move files by rule) | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 222 | Filename template builder | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 223 | Metadata auto-fetch (ISBN lookup online, optional) | — |
| 224 | Cover art fetch (optional online) | — |
| 225 | Trash folder with restore | `src-tauri/src/commands/library.rs:2` |
| 226 | Permanent delete with confirm | `src-tauri/src/commands/library.rs:2` |
| 227 | Storage usage breakdown | `src-tauri/src/commands/library.rs:2` |
| 228 | Cache management & clear | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 229 | Database integrity check | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 230 | Database export (JSON/CSV) | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 231 | Library backup archive | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 232 | Restore from backup | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 233 | Multiple library support (work/personal) | `src-tauri/src/commands/library.rs:2` |
| 234 | Library switching hotkey | `src-tauri/src/commands/organise.rs:1` |
| 235 | Archive browsing (zip of PDFs) | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 236 | Auto-extract and index archives | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 237 | Document linking (related docs) | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 238 | Document notes (document-level sticky note) | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 239 | Pin documents to top | `src-tauri/src/commands/library.rs:2` |
| 240 | Hide documents (archive flag) | `src-tauri/src/commands/library.rs:2` |
| 241 | Hidden items toggle | `src-tauri/src/commands/library.rs:2` |
| 242 | Quick preview on hover | `src-tauri/src/commands/organise.rs:1` |
| 243 | Peek document (spacebar quick look) | `src-tauri/src/commands/organise.rs:1` |
| 244 | Context menu actions (desktop) | `src-tauri/src/commands/organise.rs:1` |
| 245 | Send to device (cross-device share) | — |
| 246 | Print from library | `src-tauri/src/commands/organise.rs:1` |
| 247 | Email/share document (system share) | `src-tauri/src/commands/organise.rs:1` |
| 248 | Checksum verification on import | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 249 | Import queue with progress | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 250 | File conflict on import handling | `src-tauri/src/commands/organise.rs:1`, `src-tauri/src/services/organise.rs:2` |
| 251 | Play narration | `src/components/AudioDock.tsx:115`, `src/lib/narration.ts:540`, `src/store/narration.ts:116` (+3) |
| 252 | Pause narration | `src/components/AudioDock.tsx:115`, `src/lib/narration.ts:545`, `src/store/narration.ts:118` (+3) |
| 253 | Resume narration | `src/components/AudioDock.tsx:115`, `src/lib/narration.ts:540`, `src/store/narration.ts:116` (+3) |
| 254 | Stop narration | `src/components/AudioDock.tsx:115`, `src/lib/narration.ts:550`, `src/store/narration.ts:120` (+3) |
| 255 | Seek forward 5s/15s/30s | `src-tauri/src/tts/queue.rs:157`, `src-tauri/src/tts/session.rs:46`, `src-tauri/src/tts/session.rs:50` (+4) |
| 256 | Seek backward 5s/15s/30s | `src-tauri/src/tts/queue.rs:157`, `src-tauri/src/tts/session.rs:230`, `src-tauri/src/tts/session.rs:338` (+1) |
| 257 | Custom skip intervals | `src/lib/narrationCustomization.test.ts:2`, `src/lib/narrationCustomization.test.ts:40`, `src/lib/narrationCustomization.ts:3` (+1) |
| 258 | Sentence-by-sentence skip forward | `src/lib/narration.ts:2`, `src/store/narration.ts:123`, `src-tauri/src/commands/tts.rs:1` (+6) |
| 259 | Sentence-by-sentence skip backward | `src/lib/narration.ts:2`, `src/store/narration.ts:123`, `src-tauri/src/commands/tts.rs:1` (+6) |
| 260 | Chapter-level skip | `src/lib/narrationCustomization.test.ts:2`, `src/lib/narrationCustomization.test.ts:91`, `src/lib/narrationCustomization.ts:3` (+1) |
| 261 | Speed control 0.5×–3.0× | `src/lib/narration.ts:2`, `src/lib/narration.ts:224`, `src-tauri/src/commands/tts.rs:1` (+7) |
| 262 | Fine-grained speed (0.05 steps) | `src/lib/narration.ts:2`, `src/lib/narration.ts:224`, `src-tauri/src/commands/tts.rs:1` (+7) |
| 263 | Voice selection (per language packs) | `src-tauri/src/tts/voice.rs:1` |
| 264 | Multiple voice personalities | `src-tauri/src/tts/voice.rs:1` |
| 265 | Voice preview in settings | `src-tauri/src/tts/voice.rs:1` |
| 266 | Download/purchase-free voice packs | `src-tauri/src/commands/model_store.rs:1`, `src-tauri/src/services/model_store.rs:1`, `src-tauri/src/tts/engine.rs:137` (+1) |
| 267 | Voice mixing (different voice for quotes) | `src-tauri/src/tts/voice.rs:1` |
| 268 | Pitch adjustment | `src-tauri/src/tts/voice.rs:1` |
| 269 | Volume normalization | `src-tauri/src/tts/voice.rs:1` |
| 270 | Per-document voice memory | `src-tauri/src/tts/voice.rs:1` |
| 271 | Read current page | `src/components/ReaderSurface.tsx:523`, `src/lib/narration.ts:503`, `src/store/narration.ts:108` (+2) |
| 272 | Read current selection | `src/components/ReaderSurface.tsx:960`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` (+2) |
| 273 | Read from cursor to end | `src-tauri/src/services/tts.rs:381`, `src-tauri/src/tts/session.rs:44`, `src-tauri/src/tts/session.rs:69` (+7) |
| 274 | Read entire document | `src-tauri/src/services/tts.rs:381`, `src-tauri/src/tts/session.rs:44`, `src-tauri/src/tts/session.rs:69` (+7) |
| 275 | Read TOC chapter | `src-tauri/src/services/tts.rs:381`, `src-tauri/src/tts/session.rs:44`, `src-tauri/src/tts/session.rs:69` (+7) |
| 276 | Read user-defined range (pages 10–20) | `src-tauri/src/services/tts.rs:381`, `src-tauri/src/tts/session.rs:44`, `src-tauri/src/tts/session.rs:69` (+7) |
| 277 | Queue-based synthesis (never block UI) | `src/components/ReaderSurface.tsx:435`, `src/lib/narration.ts:2`, `src/lib/narration.ts:263` (+6) |
| 278 | Streaming playback (synthesize ahead ~30s) | `src/components/ReaderSurface.tsx:540`, `src/lib/narration.ts:2`, `src-tauri/src/commands/tts.rs:1` (+2) |
| 279 | Chunk caching on disk (LRU) | `src/lib/narration.ts:2`, `src/lib/narration.ts:86`, `src/store/narration.ts:133` (+8) |
| 280 | Cache size limit setting | `src/lib/narration.ts:2`, `src/lib/narration.ts:86`, `src/store/narration.ts:133` (+12) |
| 281 | Cache clear | `src/lib/narration.ts:597`, `src/store/narration.ts:135`, `src-tauri/src/services/tts.rs:506` (+1) |
| 282 | Offline pre-generation of full audiobook | `src-tauri/src/tts/pregenerate.rs:1` |
| 283 | Background pre-generation scheduling | `src-tauri/src/tts/pregenerate.rs:1` |
| 284 | Pre-generation progress indicator | `src-tauri/src/tts/pregenerate.rs:1` |
| 285 | Battery-aware pre-generation (only when charging) | `src-tauri/src/tts/pregenerate.rs:1` |
| 286 | Pause on incoming call (mobile) | — |
| 287 | Duck audio with other apps toggle | — |
| 288 | Bluetooth headset controls (play/pause/skip) | — |
| 289 | Media session integration (lock screen controls) | — |
| 290 | Now-playing rich notification | — |
| 291 | Sleep timer 5/10/15/30/45/60 min | `src/components/AudioDock.tsx:174`, `src/components/SleepTimerMenu.tsx:15` |
| 292 | Sleep timer "end of chapter" | `src/components/AudioDock.tsx:174`, `src/components/SleepTimerMenu.tsx:15` |
| 293 | Sleep timer fade-out | `src/components/AudioDock.tsx:174`, `src/components/SleepTimerMenu.tsx:15` |
| 294 | Shake to reset sleep timer (mobile) | — |
| 295 | Auto-pause when silence detected (user asleep) — experimental | — |
| 296 | Sentence highlighting synced with audio | `src/components/PdfPage.tsx:56`, `src/components/PdfScrollView.tsx:57`, `src/components/PdfTextLayer.tsx:29` (+14) |
| 297 | Word-level highlighting when alignment available | `src/components/PdfScrollView.tsx:63`, `src/components/PdfTextLayer.tsx:38`, `src/components/PdfTextLayer.tsx:178` (+5) |
| 298 | Karaoke-style word color fill | `src/components/PdfScrollView.tsx:63`, `src/components/PdfTextLayer.tsx:38`, `src/components/PdfTextLayer.tsx:178` (+5) |
| 299 | Highlight color customization | `src/lib/renderingPolicy.test.ts:2`, `src/lib/renderingPolicy.test.ts:75`, `src/lib/renderingPolicy.ts:5` |
| 300 | Scrolling follows narration | `src/lib/narration.ts:2`, `src/lib/narration.ts:298`, `src/store/narration.ts:2` (+7) |
| 301 | Manual scroll pauses follow mode | `src/lib/narration.ts:2`, `src/lib/narration.ts:298`, `src/store/narration.ts:2` (+7) |
| 302 | Follow-mode catch-up animation | `src/lib/narration.ts:2`, `src/lib/narration.ts:298`, `src/store/narration.ts:2` (+8) |
| 303 | Narration waveform visualization | `src/components/NarrationOverlay.tsx:27`, `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1` (+1) |
| 304 | Click waveform to seek within sentence | `src/components/NarrationOverlay.tsx:27`, `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1` (+1) |
| 305 | Mini player dock | `src/App.tsx:192`, `src/components/AudioDock.tsx:8`, `src/components/ReaderSurface.tsx:435` (+8) |
| 306 | Full-screen narration view | `src/components/NarrationOverlay.tsx:27`, `src/components/ReaderSurface.tsx:1362`, `src/components/ReaderSurface.tsx:2101` (+4) |
| 307 | Narration queue panel (see upcoming sentences) | `src/components/NarrationOverlay.tsx:27`, `src/components/ReaderSurface.tsx:2101`, `src/lib/narrationTools.ts:3` (+2) |
| 308 | Edit text before speaking (pronunciation fixes) | `src/components/ExportPanel.tsx:43`, `src/components/ExportPanel.tsx:474`, `src/lib/narrationTools.ts:3` (+3) |
| 309 | Custom pronunciation dictionary (per user) | `src/components/ExportPanel.tsx:43`, `src/components/ExportPanel.tsx:474`, `src/lib/narrationTools.ts:3` (+5) |
| 310 | Pronunciation dictionary import/export | `src/components/ExportPanel.tsx:43`, `src/components/ExportPanel.tsx:474`, `src/lib/narrationTools.ts:3` (+5) |
| 311 | Regex-based pronunciation rules | `src/components/ExportPanel.tsx:43`, `src/components/ExportPanel.tsx:474`, `src/lib/narrationTools.ts:3` (+3) |
| 312 | Number/abbreviation expansion rules | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` (+1) |
| 313 | Skip reading: page numbers, headers, footnotes | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 314 | Read footnotes inline or at section end | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 315 | Read figure captions toggle | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 316 | Read table content toggle | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 317 | Pause at punctuation duration control | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 318 | Paragraph gap duration control | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 319 | Long-sentence splitting heuristics | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 320 | SSML support (advanced) | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` |
| 321 | Export narration as MP3 | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 322 | Export as M4B (audiobook format with chapters) | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 323 | Export as WAV | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 324 | Export with chapter markers from TOC | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 325 | Export with embedded cover art | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+4) |
| 326 | Batch export all open docs | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+4) |
| 327 | Per-chapter export | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 328 | Quality/bitrate settings for export | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+4) |
| 329 | Export queue background processing | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+5) |
| 330 | Export to device music folder | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+4) |
| 331 | Share exported audio (system share) | `src/App.tsx:228`, `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3` (+3) |
| 332 | Audiobook shelf in library (exported files) | `src/components/AudiobookShelf.tsx:6`, `src/components/LibraryPanel.tsx:213`, `src/lib/libraryApi.ts:109` (+2) |
| 333 | Lockscreen/car mode UI (big buttons) | — |
| 334 | Android Auto support | — |
| 335 | Apple CarPlay support | — |
| 336 | Wear OS remote control | — |
| 337 | Apple Watch companion | — |
| 338 | Head gesture skip (AirPods double-tap etc.) | — |
| 339 | Voice command control ("pause", "next chapter") on-device | — |
| 340 | Narration scheduling (read at specific times) | `src-tauri/src/tts/playlist.rs:2` |
| 341 | Playlist: narrate multiple documents sequentially | `src-tauri/src/tts/playlist.rs:2` |
| 342 | Playlist reorder | `src-tauri/src/tts/playlist.rs:2` |
| 343 | Crossfade between documents | `src-tauri/src/tts/playlist.rs:2` |
| 344 | Intro/outro silence padding | `src-tauri/src/tts/playlist.rs:2` |
| 345 | Background playback on mobile (OS-level) | — |
| 346 | Low-memory TTS mode (smaller batches) | `src-tauri/src/tts/pregenerate.rs:1` |
| 347 | GPU TTS toggle (CUDA/DirectML/CoreML) | `src-tauri/src/commands/tts.rs:1`, `src-tauri/src/commands/tts.rs:141`, `src-tauri/src/services/tts.rs:496` (+1) |
| 348 | Fallback provider chain (GPU → CPU → cloud optional) | `src-tauri/src/commands/tts.rs:1`, `src-tauri/src/commands/tts.rs:141`, `src-tauri/src/services/tts.rs:496` (+1) |
| 349 | TTS engine self-test/diagnostic panel | `src/components/NarrationOverlay.tsx:27`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` (+2) |
| 350 | Latency display (ms per sentence) | `src/components/NarrationOverlay.tsx:27`, `src-tauri/src/commands/tts/tests.rs:1`, `src-tauri/src/commands/tts.rs:3` (+2) |
| 351 | Voice quality A/B comparison tool | `src-tauri/src/tts/voice.rs:1` |
| 352 | Auto-select voice by document language detection | `src-tauri/src/tts/voice.rs:1` |
| 353 | Multi-language documents: per-section voice switching | `src/lib/narrationCustomization.test.ts:2`, `src/lib/narrationCustomization.test.ts:138`, `src/lib/narrationCustomization.ts:3` (+1) |
| 354 | Read comments/annotations aloud toggle | `src/lib/narrationCustomization.test.ts:2`, `src/lib/narrationCustomization.test.ts:191`, `src/lib/narrationCustomization.ts:228` (+1) |
| 355 | Read highlighted passages only mode | `src/components/NarrationOverlay.tsx:27`, `src/components/NarrationOverlay.tsx:70`, `src/components/NarrationOverlay.tsx:224` (+3) |
| 356 | Repeat sentence mode (language learning) | `src/components/NarrationOverlay.tsx:27`, `src/components/NarrationOverlay.tsx:196`, `src/lib/narrationTools.ts:3` (+2) |
| 357 | Slow-down-on-demand (hold button = 0.75×) | `src/components/NarrationOverlay.tsx:27`, `src/components/NarrationOverlay.tsx:203`, `src/lib/narrationTools.ts:3` (+2) |
| 358 | Shadowing mode (pause after each sentence for repeat) | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1` |
| 359 | Dictation comparison (record yourself vs TTS) | `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1` |
| 360 | Narration history log | `src/components/ExportPanel.tsx:43`, `src/lib/narrationTools.ts:3`, `src-tauri/src/commands/tts/tests.rs:1` (+2) |
| 361 | Double-click any word → instant definition | `src/components/DictionaryBrowse.tsx:13`, `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2` (+4) |
| 362 | Hover (optional) definition preview | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src/lib/fakeDictionary.ts:288` (+3) |
| 363 | Floating definition card | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 364 | Keyboard shortcut definition lookup | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 365 | Right-click "Define" context menu | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 366 | Selection toolbar "Define" button | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 367 | Offline WordNet English dictionary | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 368 | Part-of-speech labels (noun, verb, adj…) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 369 | Multiple sense/definition numbering | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 370 | Example sentences per sense | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 371 | Synonyms per sense | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 372 | Antonyms | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 373 | Hypernyms/hyponyms (word hierarchy tree) | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:440`, `src/lib/dictionary.ts:463` (+5) |
| 374 | Meronyms/holonyms (part-of relationships) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 375 | Similar/related terms | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 376 | Derivationally related forms | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 377 | Lexical domain/category tags | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 378 | Frequency indicator (common/rare) | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:421`, `src/lib/fakeDictionary.ts:2` (+4) |
| 379 | Word forms (plurals, tenses, comparatives) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 380 | Lemmatization (looked → look) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 381 | Fuzzy matching for misspellings | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 382 | "Did you mean?" suggestions | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 383 | IPA pronunciation display | `src/components/DictionaryCard.test.tsx:480`, `src/lib/pronunciation.ts:2` |
| 384 | Phonetic respelling (simple) display | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:481`, `src/components/DictionaryCard.tsx:162` (+1) |
| 385 | Pronunciation audio playback (downloadable packs) | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:528`, `src/lib/pronunciationPlayback.test.ts:9` (+2) |
| 386 | American vs British IPA variants | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:513`, `src/components/DictionaryCard.tsx:121` (+5) |
| 387 | Kokoro-based pronunciation fallback (TTS the word) | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.tsx:121`, `src/lib/pronunciationPlayback.test.ts:9` (+2) |
| 388 | Syllable breakdown display | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:492`, `src/components/DictionaryCard.tsx:121` (+6) |
| 389 | Stress mark display | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:492`, `src/components/DictionaryCard.test.tsx:503` (+7) |
| 390 | Homophone detection | `src/components/DictionaryCard.test.tsx:480`, `src/components/DictionaryCard.test.tsx:601`, `src/components/DictionaryCard.tsx:268` (+4) |
| 391 | Homograph handling (separate entries) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 392 | Etymology display (from Wiktionary) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 393 | Word origin timeline/roots (Latin/Greek) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 394 | Usage notes (formal/informal/archaic) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 395 | Regional usage labels (US/UK/AU/IN) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 396 | Register labels (slang, technical, literary) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 397 | Idioms & phrases containing the word | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 398 | Phrasal verbs lookup (look up, look after) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:625` (+2) |
| 399 | Compound word breakdown | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:155`, `src/lib/fakeDictionary.ts:2` (+4) |
| 400 | Inflection tables (verb conjugations) | `src/lib/fakeDictionary.ts:343` |
| 401 | Noun declensions (for supported languages) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src/lib/fakeDictionary.ts:343` (+2) |
| 402 | Translation side-panel (EN↔ES/FR/DE/IT/PT/ZH/JA/HI/AR/RU) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` |
| 403 | Downloadable language packs (50+ languages) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` (+1) |
| 404 | Pack manager with sizes (10–300MB each) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` (+1) |
| 406 | Dictionary UI follows document language | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` (+1) |
| 407 | Multi-dictionary stacking (general + technical + medical) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` (+1) |
| 408 | Custom glossary import (CSV/TSV/JSON) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/dictionary/mod.rs:1` (+2) |
| 409 | Personal dictionary of saved words | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` (+1) |
| 410 | Saved words with context sentence | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` |
| 411 | Saved words with source document reference | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` |
| 412 | Saved words with timestamp | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/services/saved_words.rs:1` |
| 413 | Flashcard generation from saved words | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+4) |
| 414 | Spaced repetition scheduler (SM-2 algorithm) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+5) |
| 415 | Flashcard review sessions | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+2) |
| 416 | Flashcard decks by document/tag | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+2) |
| 417 | Card front/back editor | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+2) |
| 418 | Image support on cards | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+2) |
| 429 | Audio on cards (pronunciation) | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+2) |
| 430 | Anki export (.apkg) | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:576`, `src/lib/dictionary.ts:652` (+6) |
| 431 | Anki import | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:576`, `src/lib/dictionary.ts:674` (+7) |
| 432 | Vocabulary learning statistics | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/database/migrations.rs:799` (+6) |
| 433 | Mastery levels per word (learning/known/mastered) | `src/lib/dictionary.ts:845`, `src/lib/dictionary.ts:859` |
| 434 | Word frequency lists per language (top 5k/10k) | `src/lib/frequency.test.ts:2`, `src/lib/frequency.ts:2`, `src/lib/frequency.ts:25` (+2) |
| 435 | "Known words" highlighting (dim familiar words) | `src/components/DictionaryCard.test.tsx:541`, `src/components/DictionaryCard.test.tsx:556`, `src/components/DictionaryCard.tsx:436` (+8) |
| 436 | Highlight rare words toggle (learn mode) | `src/components/KnownWordsText.test.tsx:48`, `src/components/KnownWordsText.tsx:2`, `src/lib/frequency.test.ts:2` (+11) |
| 437 | Click-to-define in dictionary's own definitions | `src/components/DictionaryCard.test.tsx:127`, `src/components/DictionaryCard.test.tsx:541`, `src/components/DictionaryCard.test.tsx:579` (+5) |
| 438 | Dictionary history (recent lookups) | `src/lib/dictionary.ts:176`, `src/lib/fakeDictionary.ts:288`, `src-tauri/src/database/models.rs:1487` (+5) |
| 439 | Favorite words list | `src/components/DictionaryCard.test.tsx:541`, `src/components/DictionaryCard.test.tsx:542`, `src/components/DictionaryCard.tsx:242` (+3) |
| 440 | Word of the day on home screen | `src/lib/wordOfDay.test.ts:2`, `src/lib/wordOfDay.ts:2`, `src/lib/wordOfDay.ts:81` (+1) |
| 441 | Dictionary search (browse mode) | `src/components/DictionaryBrowse.test.tsx:2`, `src/components/DictionaryBrowse.tsx:2`, `src/components/DictionaryBrowse.tsx:13` |
| 442 | Wildcard search (diction* ) | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:712`, `src/lib/fakeDictionary.ts:2` (+4) |
| 443 | Anagram solver | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src/lib/fakeDictionary.ts:288` (+3) |
| 444 | Crossword mode search (?et?rn) | `src/lib/dictionary.ts:2`, `src/lib/dictionary.ts:712`, `src/lib/dictionary.ts:757` (+5) |
| 445 | Rhyme finder | `src/lib/dictionary.ts:2`, `src/lib/fakeDictionary.ts:2`, `src-tauri/src/dictionary/matches.rs:1` (+2) |
| 446 | Thesaurus mode (synonym explorer graph) | `src/components/DictionaryCard.test.tsx:593`, `src/components/DictionaryCard.tsx:383`, `src/lib/thesaurus.test.ts:2` (+2) |
| 447 | Word-family explorer | `src/components/DictionaryCard.test.tsx:541`, `src/components/DictionaryCard.test.tsx:568`, `src/components/DictionaryCard.tsx:399` (+8) |
| 448 | Collocation display (words that go together) | — |
| 449 | Corpus frequency graphs (usage over decades) | — |
| 450 | Offline Wikipedia/Wiktionary full-text reader (optional pack, ZIM files) | — |
| 451 | Text highlighting (select + color) | `src/components/PdfPage.tsx:46`, `src/components/PdfPage.tsx:233`, `src/components/PdfScrollView.tsx:48` (+21) |
| 452 | Highlight colors: 8 presets | `src/components/AnnotationLayer.test.tsx:278`, `src/components/AnnotationLayer.tsx:40`, `src/components/AnnotationLayer.tsx:187` (+15) |
| 453 | Custom highlight colors (color picker) | `src/components/AnnotationLayer.test.tsx:295`, `src/components/AnnotationLayer.tsx:40`, `src/components/AnnotationLayer.tsx:214` (+14) |
| 454 | Underline annotation | `src/components/AnnotationLayer.tsx:40`, `src/components/AnnotationLayer.tsx:153`, `src/components/PdfPage.tsx:46` (+11) |
| 455 | Strikethrough annotation | `src/components/AnnotationLayer.tsx:40`, `src/components/AnnotationLayer.tsx:153`, `src/components/PdfPage.tsx:46` (+11) |
| 456 | Squiggly annotation | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src-tauri/src/commands/annotations/tests.rs:1` (+2) |
| 457 | Caret/insertion mark annotation | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src-tauri/src/commands/annotations/tests.rs:1` (+2) |
| 458 | Margin note (anchored to text) | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src-tauri/src/commands/annotations/tests.rs:1` (+2) |
| 459 | Sticky note (icon + popup) | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src-tauri/src/commands/annotations/tests.rs:1` (+2) |
| 460 | Freehand ink drawing (pen) | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src-tauri/src/commands/annotations/tests.rs:1` (+2) |
| 461 | Pen colors & thickness | `src/components/AnnotationPanel.tsx:91`, `src/components/AnnotationPanel.tsx:188`, `src/components/AnnotationPanel.tsx:582` (+12) |
| 462 | Highlighter pen (translucent ink) | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 463 | Eraser (stroke/pixel) | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 464 | Shape tools: rectangle | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 465 | Shape tools: ellipse | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 466 | Shape tools: line | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 467 | Shape tools: arrow | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 468 | Shape snapping to text | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/InkLayer.tsx:67` (+12) |
| 469 | Text box annotation | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+9) |
| 470 | Stamp annotations (Approved, Draft, etc.) | `src/components/AnnotationPanel.tsx:704`, `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36` (+6) |
| 471 | Custom stamps (image upload) | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+5) |
| 472 | Signature drawing pad | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+4) |
| 473 | Saved signatures | `src/components/AnnotationPanel.tsx:322`, `src/components/AnnotationPanel.tsx:333`, `src/components/AnnotationPanel.tsx:835` (+13) |
| 474 | Date/time stamp | `src/components/InkLayer.test.tsx:7`, `src/components/InkLayer.tsx:36`, `src/components/ReaderSurface.tsx:250` (+4) |
| 475 | Attachment annotation (embed file) | `src/components/ReaderSurface.tsx:250`, `src/lib/ink.ts:2` |
| 476 | Sound annotation | `src/components/ReaderSurface.tsx:250`, `src/lib/ink.ts:2` |
| 477 | Link annotation (draw link area) | `src/components/AnnotationPanel.tsx:735`, `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2` (+6) |
| 478 | Annotation layers (separate layers per purpose) | `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2`, `src/lib/annotations.ts:402` (+14) |
| 479 | Layer show/hide | `src/components/AnnotationPanel.tsx:100`, `src/components/ReaderSurface.tsx:250`, `src/lib/annotations.ts:2` (+8) |
| 480 | Annotation list panel | `src/components/AnnotationPanel.test.tsx:102`, `src/components/AnnotationPanel.tsx:107`, `src/components/BookmarkPanel.test.tsx:65` (+9) |
| 481 | Annotations sorted by page | `src/components/AnnotationPanel.test.tsx:235`, `src/components/AnnotationPanel.tsx:107`, `src/components/AnnotationPanel.tsx:513` (+7) |
| 482 | Annotations sorted by color | `src/components/AnnotationPanel.test.tsx:235`, `src/components/AnnotationPanel.tsx:107`, `src/components/ReaderSurface.tsx:250` (+5) |
| 483 | Annotations sorted by date | `src/components/AnnotationPanel.test.tsx:235`, `src/components/AnnotationPanel.tsx:107`, `src/components/ReaderSurface.tsx:250` (+5) |
| 484 | Click annotation → jump to location | `src/components/AnnotationPanel.test.tsx:126`, `src/components/AnnotationPanel.tsx:82`, `src/components/AnnotationPanel.tsx:107` (+13) |
| 485 | Edit annotation text | `src/components/AnnotationPanel.test.tsx:419`, `src/components/AnnotationPanel.tsx:86`, `src/components/AnnotationPanel.tsx:107` (+6) |
| 486 | Delete annotation | `src/components/AnnotationPanel.test.tsx:298`, `src/components/AnnotationPanel.tsx:107`, `src/components/BookmarkPanel.test.tsx:231` (+5) |
| 487 | Batch color change | `src/components/AnnotationPanel.test.tsx:364`, `src/components/AnnotationPanel.tsx:377`, `src/components/ReaderSurface.tsx:250` (+6) |
| 488 | Copy annotation to another page | `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035`, `src/lib/api.ts:311` (+8) |
| 489 | Copy annotation to another document | `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035`, `src/lib/api.ts:311` (+8) |
| 490 | Import annotations from file | `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035`, `src/lib/api.ts:311` (+3) |
| 491 | Export annotations only (JSON/XFDF) | `src/components/AnnotationPanel.tsx:282`, `src/components/AnnotationPanel.tsx:795`, `src/components/ReaderSurface.tsx:250` (+10) |
| 492 | Import XFDF (Adobe compatible) | `src/components/AnnotationPanel.tsx:260`, `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035` (+10) |
| 493 | Export with annotations burned-in (flatten) | `src/components/AnnotationPanel.tsx:293`, `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035` (+10) |
| 494 | Export without annotations (clean copy) | `src/components/AnnotationPanel.tsx:309`, `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035` (+9) |
| 495 | Annotation auto-save | `src/components/AnnotationPanel.tsx:957`, `src/components/AnnotationPanel.tsx:981`, `src/components/AnnotationPanel.tsx:1071` (+11) |
| 496 | Annotation versioning/history | `src/components/ReaderSurface.tsx:250`, `src/components/ReaderSurface.tsx:2035`, `src/lib/annotationHistory.test.ts:33` (+11) |
| 497 | Restore deleted annotations (trash) | `src/components/AnnotationPanel.test.tsx:298`, `src/components/AnnotationPanel.tsx:107`, `src/components/AnnotationPanel.tsx:420` (+11) |
| 498 | Highlight note (attach text note to highlight) | `src/components/AnnotationPanel.test.tsx:250`, `src/components/AnnotationPanel.tsx:107`, `src/components/ReaderSurface.tsx:250` (+5) |
| 499 | Highlight tags | `src/components/AnnotationPanel.test.tsx:215`, `src/components/AnnotationPanel.tsx:107`, `src/components/ReaderSurface.tsx:250` (+7) |
| 500 | Filter annotations by tag/color/type | `src/components/AnnotationPanel.test.tsx:184`, `src/components/AnnotationPanel.tsx:107`, `src/components/ReaderSurface.tsx:250` (+2) |
| 501 | Search within annotations | `src/components/AnnotationPanel.test.tsx:148`, `src/components/AnnotationPanel.tsx:107`, `src/components/AnnotationPanel.tsx:495` (+6) |
| 502 | Annotation summary export as markdown | `src/components/AnnotationPanel.test.tsx:382`, `src/components/AnnotationPanel.tsx:107`, `src/components/AnnotationPanel.tsx:389` (+5) |
| 503 | Margin review mode (all highlights as outline) | `src/components/AnnotationPanel.test.tsx:468`, `src/components/AnnotationPanel.test.tsx:469`, `src/components/AnnotationPanel.tsx:107` (+5) |
| 504 | Extract all highlights to new document | `src/components/AnnotationPanel.test.tsx:468`, `src/components/AnnotationPanel.test.tsx:487`, `src/components/AnnotationPanel.tsx:107` (+4) |
| 505 | Highlights copied to clipboard as quotes | `src/components/AnnotationPanel.test.tsx:468`, `src/components/AnnotationPanel.test.tsx:506`, `src/components/AnnotationPanel.tsx:107` (+4) |
| 506 | Quote citation format templates (APA/MLA/Chicago) | `src/components/AnnotationPanel.tsx:107`, `src/components/CitationButtons.test.tsx:25`, `src/lib/highlightExport.test.ts:155` (+4) |
| 507 | Citation auto-copy with page numbers | `src/components/AnnotationPanel.test.tsx:468`, `src/components/AnnotationPanel.test.tsx:539`, `src/components/AnnotationPanel.test.tsx:551` (+5) |
| 508 | Bookmark page | `src/components/BookmarkPanel.test.tsx:166`, `src/components/BookmarkPanel.tsx:31`, `src/components/BookmarkPanel.tsx:39` (+17) |
| 510 | Bookmark folders | `src/components/BookmarkPanel.test.tsx:245`, `src/components/BookmarkPanel.tsx:39`, `src/components/BookmarkPanel.tsx:342` (+24) |
| 511 | Quick bookmark (one-click star) | `src/components/BookmarkPanel.test.tsx:127`, `src/components/BookmarkPanel.tsx:33`, `src/components/BookmarkPanel.tsx:39` (+16) |
| 512 | Bookmark thumbnails | `src/components/BookmarkPanel.tsx:39`, `src/components/ReaderSurface.tsx:259`, `src/components/ReaderSurface.tsx:2048` (+5) |
| 513 | Bookmark notes | `src/components/BookmarkPanel.test.tsx:73`, `src/components/BookmarkPanel.tsx:39`, `src/components/ReaderSurface.tsx:259` (+13) |
| 514 | Bookmark search | `src/components/BookmarkPanel.test.tsx:95`, `src/components/BookmarkPanel.tsx:39`, `src/components/BookmarkPanel.tsx:192` (+11) |
| 515 | Reading position auto-bookmark | `src/components/BookmarkPanel.tsx:39`, `src/components/ReaderSurface.tsx:259`, `src/components/ReaderSurface.tsx:298` (+17) |
| 516 | Multiple named reading positions | `src/components/BookmarkPanel.tsx:39`, `src/components/ReaderSurface.tsx:259`, `src/components/ReaderSurface.tsx:2048` (+7) |
| 517 | Reading position history | `src/components/BookmarkPanel.test.tsx:300`, `src/components/BookmarkPanel.test.tsx:324`, `src/components/BookmarkPanel.tsx:39` (+23) |
| 518 | Global notes app (not tied to doc) | `src/App.tsx:247`, `src/components/NotesPanel.tsx:4`, `src/components/ReaderSurface.tsx:1358` (+10) |
| 519 | Linked notes (wiki-style backlinks between notes) | `src/components/NotesPanel.tsx:4`, `src/store/notes.ts:4`, `src-tauri/src/services/notes.rs:1` (+2) |
| 520 | Note templates (meeting, study, summary) | `src/components/NotesPanel.tsx:4`, `src/store/notes.ts:4`, `src-tauri/src/services/notes.rs:1` |
| 521 | Daily notes | `src/components/NotesPanel.tsx:4`, `src/store/notes.ts:4`, `src-tauri/src/services/notes.rs:1` (+1) |
| 522 | Note pinning | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1`, `src-tauri/src/services/notes.rs:702` (+1) |
| 523 | Note editor: rich text (bold/italic/lists) | `src/components/NotesPanel.formatting.test.tsx:2`, `src/components/NotesPanel.formatting.test.tsx:101`, `src/components/NotesPanel.tsx:4` (+4) |
| 524 | Note editor: markdown mode | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1` |
| 525 | Note word count | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1`, `src-tauri/src/services/notes.rs:954` |
| 526 | Note export (PDF/HTML/MD/TXT) | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1`, `src-tauri/src/services/notes.rs:1047` (+2) |
| 527 | Note split view alongside document | — |
| 528 | Note + document side-by-side sync scroll | `src/App.tsx:250` |
| 529 | Zettelkasten-style note IDs | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1` |
| 530 | Note graph view (Obsidian-style) | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1`, `src-tauri/src/services/notes.rs:914` |
| 531 | Kanban notes board | `src/lib/kanban.test.ts:6`, `src/lib/kanban.test.ts:60`, `src/lib/kanban.ts:2` |
| 532 | Todo items inside notes | `src/components/NotesPanel.tsx:4`, `src-tauri/src/services/notes.rs:1` |
| 533 | Note reminders (date-based) | `src/components/NotesPanel.formatting.test.tsx:2`, `src/components/NotesPanel.formatting.test.tsx:146`, `src/components/NotesPanel.tsx:603` (+8) |
| 534 | Handwriting-to-text conversion (ink → text) | — |
| 535 | Shape recognition (drawn lines → perfect shapes) | — |
| 536 | Palm rejection (tablet/stylus) | — |
| 537 | Pressure sensitivity (stylus) | — |
| 538 | Tilt support (stylus) | — |
| 539 | Eraser by stylus flip (supported pens) | — |
| 540 | Annotation sync via cloud (optional) | — |
| 541 | Full-text search within document | `src/components/ReaderSurface.tsx:2071` |
| 542 | Search results panel with snippets | `src/components/ReaderSurface.tsx:2071` |
| 543 | Search result page preview | `src/components/ReaderSurface.tsx:2071` |
| 544 | Search result jump | `src/components/ReaderSurface.tsx:2071` |
| 545 | Search filters: case, whole word, regex | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/services/search.rs:1229` |
| 546 | Search scope: current page / doc / all docs | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:21`, `src-tauri/src/commands/search.rs:89` (+2) |
| 547 | Search across entire library (indexed) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:89`, `src-tauri/src/commands/search.rs:162` (+3) |
| 548 | Global search by title/author/tags | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:98`, `src-tauri/src/commands/search.rs:89` (+4) |
| 549 | Search within annotations & notes | `src/components/ReaderSurface.tsx:2071`, `src/lib/searchApi.ts:388`, `src-tauri/src/commands/search.rs:162` (+5) |
| 550 | Search within dictionary history | `src/components/ReaderSurface.tsx:2071`, `src/lib/searchApi.ts:406`, `src-tauri/src/commands/search.rs:162` (+4) |
| 551 | Semantic search (natural language query → relevant passages, via embeddings) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 552 | Search highlighting in page | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 553 | Search match navigation | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 554 | Replace text (in notes/annotations) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 555 | Saved searches | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:161`, `src/lib/searchApi.ts:552` (+7) |
| 556 | Search history | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:170`, `src/lib/searchApi.ts:597` (+6) |
| 557 | Boolean operators (AND/OR/NOT) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162`, `src-tauri/src/services/search.rs:241` (+4) |
| 558 | Phrase search with quotes | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162`, `src-tauri/src/services/search.rs:241` |
| 559 | Proximity search (NEAR) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162`, `src-tauri/src/services/search.rs:241` (+3) |
| 560 | Wildcard search in library | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162`, `src-tauri/src/services/search.rs:241` (+1) |
| 561 | Field search (author:smith title:physics) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:89`, `src-tauri/src/commands/search.rs:162` (+3) |
| 562 | Search by date range | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 563 | FTS5 snippet generation with context | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 564 | Search speed indicator | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 565 | Index status panel (docs indexed, pending) | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:132`, `src/lib/searchApi.ts:426` (+5) |
| 566 | Index on import (background) | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162`, `src-tauri/src/services/search.rs:1585` |
| 567 | Index pause on battery/CPU limit | `src/components/ReaderSurface.tsx:2071`, `src-tauri/src/commands/search.rs:162` |
| 568 | Rebuild index | `src/components/ReaderSurface.tsx:2071`, `src/lib/searchApi.ts:442`, `src-tauri/src/commands/search.rs:162` (+3) |
| 569 | Exclude folders from indexing | `src/components/ReaderSurface.tsx:2071`, `src/lib/searchApi.ts:458`, `src/lib/searchApi.ts:466` (+6) |
| 570 | OCR-needed documents flagged in search | `src/components/ReaderSurface.tsx:2071` |
| 571 | Search result sorting (relevance/date/page) | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:307` |
| 572 | Search inside scanned pages (OCR-then-search) | `src/components/ReaderSurface.tsx:2071` |
| 573 | Fuzzy library search (tolerates typos) | `src/components/ReaderSurface.tsx:2071` |
| 574 | Recent searches autocomplete | `src/components/ReaderSurface.tsx:2071` |
| 575 | Search suggestions dropdown | `src/components/ReaderSurface.tsx:2071` |
| 576 | Quick open (Ctrl+P fuzzy file finder) | `src/components/ReaderSurface.tsx:2071` |
| 577 | Quick command palette (Ctrl+K) | `src/App.tsx:344`, `src/components/CommandPalette.tsx:14`, `src/components/ReaderSurface.tsx:2071` (+4) |
| 578 | Command palette with recent commands | `src/components/CommandPalette.tsx:14`, `src/components/ReaderSurface.tsx:2071`, `src/lib/palette.ts:2` (+4) |
| 579 | Go-to-page in command palette | `src/components/CommandPalette.tsx:14`, `src/components/ReaderSurface.tsx:2071`, `src/lib/palette.ts:2` (+2) |
| 580 | Go-to-highlight in command palette | `src/components/CommandPalette.tsx:14`, `src/components/ReaderSurface.tsx:2071`, `src/lib/palette.ts:2` (+2) |
| 581 | Go-to-bookmark in command palette | `src/components/CommandPalette.tsx:14`, `src/components/ReaderSurface.tsx:2071`, `src/lib/palette.ts:2` (+2) |
| 582 | Dictionary command palette | `src/components/ReaderSurface.tsx:2071` |
| 583 | Settings search | `src/components/ReaderSurface.tsx:2071` |
| 584 | Shortcut search in settings | `src/components/ReaderSurface.tsx:2071` |
| 585 | Emoji search in notes | `src/components/ReaderSurface.tsx:2071` |
| 586 | Symbol search in notes | `src/components/ReaderSurface.tsx:2071` |
| 587 | Citation search (find by citation text) | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:142`, `src/lib/searchApi.ts:479` (+4) |
| 588 | Duplicate phrase finder across documents | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:152`, `src/lib/searchApi.ts:504` (+4) |
| 589 | Cross-reference finder (doc A quotes doc B) | `src/components/ReaderSurface.tsx:2071` |
| 590 | Reading-time-aware search snippets | `src/components/ReaderSurface.tsx:2071` |
| 591 | Search filter by highlight color | `src/components/ReaderSurface.tsx:2071` |
| 592 | Search filter by annotation author | `src/components/ReaderSurface.tsx:2071` |
| 593 | Search in trash toggle | `src/components/ReaderSurface.tsx:2071` |
| 594 | Search indexing scheduler (nightly) | `src/components/ReaderSurface.tsx:2071` |
| 595 | Search API for plugins | `src/components/ReaderSurface.tsx:2071` |
| 596 | Search export (results to CSV) | `src/components/ReaderSurface.tsx:2071`, `src/lib/search.ts:422`, `src/lib/searchApi.ts:528` (+4) |
| 597 | Highlight-to-search (search selected phrase across library) | `src/components/ReaderSurface.tsx:2071` |
| 598 | Image-based search placeholder (AI: find charts) | `src/components/ReaderSurface.tsx:2071` |
| 599 | Search per collection | `src/components/SearchPanel.tsx:117`, `src/components/SearchPanel.tsx:138`, `src/components/SearchPanel.tsx:172` (+20) |
| 600 | Search performance benchmark tool | `src/lib/renderingPolicy.test.ts:89` |
| 601 | OCR scanned PDFs (Tesseract, 100+ languages) | — |
| 602 | On-device OCR (ML Kit mobile) | — |
| 603 | Auto-detect scanned pages (no text layer) | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:31`, `src/lib/ocrInfrastructure.ts:6` |
| 604 | OCR queued in background | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:39`, `src/lib/ocrInfrastructure.ts:6` |
| 605 | OCR progress per page | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:57`, `src/lib/ocrInfrastructure.ts:6` |
| 606 | OCR only selected pages | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:66`, `src/lib/ocrInfrastructure.ts:6` |
| 607 | OCR language auto-detect | — |
| 608 | OCR language packs downloadable | — |
| 609 | OCR quality modes (fast/balanced/best) | — |
| 610 | Deskew auto-correction | — |
| 611 | Denoise preprocessing | — |
| 612 | Contrast enhancement for OCR | — |
| 613 | Multi-column OCR handling | — |
| 614 | Table structure detection (OCR tables → text grid) | — |
| 615 | Preserve OCR text positions → searchable layer | — |
| 616 | OCR hidden-text-layer embedding (searchable scanned PDF export) | — |
| 617 | OCR confidence display | — |
| 618 | Low-confidence word review UI | — |
| 619 | Manual correction of OCR text | — |
| 620 | Batch OCR entire library | — |
| 622 | OCR scheduling (Wi-Fi + charging only) | — |
| 623 | Handwriting OCR (experimental model) | — |
| 624 | Math formula OCR (pix2tex experimental) | — |
| 625 | OCR of embedded images in text PDFs | — |
| 626 | Screenshot-region OCR (screen capture tool) | — |
| 627 | Camera OCR (mobile: photo → text) | — |
| 628 | OCR text copy directly | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:73`, `src/lib/ocrInfrastructure.ts:6` |
| 629 | OCR text-to-speech directly | — |
| 630 | OCR → dictionary define | — |
| 631 | OCR translate | — |
| 632 | OCR export as TXT/DOCX | — |
| 633 | Side-by-side original vs OCR text view | — |
| 634 | OCR text layer toggle (show/hide) | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:89`, `src/lib/ocrInfrastructure.ts:6` |
| 635 | OCR language per document override | — |
| 636 | Vertical text OCR (CJK/JA) | — |
| 637 | Mixed-language page OCR | — |
| 638 | OCR engine selection (Tesseract/ML Kit/Windows.Media) | — |
| 639 | OCR speed test in settings | — |
| 640 | Redact text via OCR search | — |
| 641 | OCR dictionary/spell-fix pass | — |
| 642 | Preserve reading order heuristics | — |
| 643 | Page segmentation mode override | — |
| 644 | OCR of stamps/signatures skip | — |
| 645 | Batch re-OCR with new engine | — |
| 646 | OCR metadata in search index | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:97`, `src/lib/ocrInfrastructure.ts:6` |
| 647 | OCR-only collection filter | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:114`, `src/lib/ocrInfrastructure.ts:6` |
| 648 | Skip OCR for image-only figures toggle | — |
| 649 | OCR result caching (don't re-run) | — |
| 650 | OCR error log | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:126`, `src/lib/ocrInfrastructure.ts:6` |
| 651 | Thin/faded text enhancement filter | — |
| 652 | Remove background (stamp/paper texture removal) | — |
| 653 | Page curvature correction (book photo) | — |
| 654 | Finger/shadow removal (mobile scan) | — |
| 655 | Multi-page scan merge into one PDF | — |
| 656 | Scan-to-PDF with auto-crop | — |
| 657 | Scan color modes (B&W/document/photo) | — |
| 658 | e-reader "scan mode" continuous capture | — |
| 659 | OCR text statistics (accuracy estimate) | `src/lib/ocrInfrastructure.test.ts:2`, `src/lib/ocrInfrastructure.test.ts:139`, `src/lib/ocrInfrastructure.ts:6` |
| 660 | Third-party OCR plugin API | `src/lib/ocrInfrastructure.test.ts:157` |
| 661 | Local AI engine manager (download/delete models) | — |
| 662 | Model store UI (GGUF/ONNX models with size/RAM info) | — |
| 663 | Recommended models for your hardware | `src/lib/modelAcquisition.test.ts:2`, `src/lib/modelAcquisition.test.ts:26`, `src/lib/modelAcquisition.ts:2` (+1) |
| 664 | AI hardware check (auto-detect GPU/RAM, suggest model size) | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:46`, `src/lib/systemPolicies.ts:6` |
| 665 | One-click model download with resume | `src/lib/modelAcquisition.test.ts:44` |
| 666 | Model verification (checksum) | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:64`, `src/lib/systemPolicies.ts:6` |
| 667 | Document summarization (whole doc) | `src-tauri/src/services/insight.rs:2` |
| 668 | Chapter/section summarization | `src-tauri/src/services/insight.rs:2` |
| 669 | Page-range summary | `src-tauri/src/services/insight.rs:2` |
| 670 | Summary length control (brief/detailed/outline) | `src-tauri/src/services/insight.rs:2` |
| 671 | Bullet-point summaries | `src-tauri/src/services/insight.rs:2` |
| 672 | Executive summary mode | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:43`, `src/lib/readerExperience.ts:5` |
| 673 | TL;DR sidebar always available | — |
| 674 | Ask questions about document (RAG chat) | — |
| 675 | Chat grounded with citations (page numbers) | — |
| 676 | Click citation → jump to passage | — |
| 677 | Highlighted source passages in chat answer | — |
| 678 | Multi-document chat (chat across several open docs) | — |
| 679 | Chat history saved per document | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:32`, `src/lib/studyStructure.ts:5` |
| 680 | Chat export (markdown/PDF) | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:57`, `src/lib/studyStructure.ts:5` |
| 681 | "Explain like I'm 5" mode | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:43`, `src/lib/readerExperience.ts:5` |
| 682 | "Explain to an expert" mode | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.ts:5` |
| 683 | Simplify complex passages | — |
| 684 | Rewrite for clarity (keeps meaning) | — |
| 685 | Grammar/spelling check for notes | — |
| 686 | Translation of selections (local NLLB model optional) | — |
| 687 | Auto chapter detection (AI TOC) | `src-tauri/src/services/insight.rs:2` |
| 688 | Key concept extraction | `src-tauri/src/services/insight.rs:2` |
| 689 | Key term list generation | `src-tauri/src/services/insight.rs:2` |
| 690 | Flashcard auto-generation from chapter | — |
| 691 | Quiz generation (multiple choice) | `src-tauri/src/services/insight.rs:2` |
| 692 | Quiz scoring & review | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:73`, `src/lib/studyStructure.ts:5` |
| 693 | Essay question generation | — |
| 694 | Study guide generation | — |
| 695 | Mind map generation from document | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:27`, `src/lib/documentSuggestions.ts:5` |
| 696 | Mind map interactive view (click → jump to page) | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:68`, `src/lib/readerExperience.ts:5` |
| 697 | Mind map export (PNG/PDF/markmap) | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:53`, `src/lib/documentSuggestions.ts:5` |
| 698 | Outline generation | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:92`, `src/lib/studyStructure.ts:5` |
| 699 | Flashcards from highlights (AI enrich) | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:113`, `src/lib/studyStructure.ts:5` |
| 700 | Analogy generator for hard concepts | — |
| 701 | "Continue reading" next-section prediction | — |
| 702 | Related concepts inside document | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 703 | Cross-document concept linking | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:142`, `src/lib/studyStructure.ts:5` |
| 704 | Smart highlight suggestions (important sentences) | `src-tauri/src/services/insight.rs:2` |
| 705 | Auto-tagging documents | `src-tauri/src/services/insight.rs:2` |
| 706 | Auto-categorize library (suggest collections) | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 707 | Reading level analysis | `src-tauri/src/services/insight.rs:2` |
| 708 | Sentiment analysis of text | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 709 | Argument/claim mapping | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 710 | Fact vs opinion marking (experimental) | — |
| 711 | Table extraction to CSV | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` |
| 712 | Figure/chart description (vision model optional) | — |
| 713 | Formula explanation (LaTeX OCR + explain) | — |
| 714 | Code block explanation in technical PDFs | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` |
| 715 | Auto-glossary generation for document | `src-tauri/src/services/insight.rs:2` |
| 716 | Auto-index generation | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 717 | Auto-citation extraction (bibliography parse) | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 718 | Citation format conversion (BibTeX/APA/MLA) | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 719 | Paper review assistant (for academic PDFs: strengths/weaknesses) | `src/App.tsx:197`, `src/components/ReaderSurface.tsx:1382`, `src/lib/documentAnalysis.ts:3` (+1) |
| 720 | Math solver hints (step explanations, optional pack) | — |
| 721 | Language learning: difficulty grading of text | `src-tauri/src/services/insight.rs:2` |
| 722 | Text simplification levels (A1–C2) | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:67`, `src/lib/documentSuggestions.ts:5` |
| 723 | Vocabulary list by CEFR level | `src-tauri/src/services/insight.rs:2` |
| 724 | AI writing assistant in notes (continue text) | — |
| 725 | Note summarization | — |
| 726 | Note question generation (self-test) | — |
| 727 | Voice notes transcription (whisper.cpp optional) | — |
| 728 | Meeting-notes action item extraction | — |
| 729 | Brainstorm mode (chat with no document) | — |
| 730 | Prompt library (saved prompts) | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:46`, `src/lib/aiInfrastructure.ts:5` |
| 731 | Custom prompt templates with variables | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:85`, `src/lib/aiInfrastructure.ts:5` (+1) |
| 732 | System prompt editor (advanced) | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:112`, `src/lib/aiInfrastructure.ts:5` |
| 733 | AI usage stats (tokens, time, battery) | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:129`, `src/lib/aiInfrastructure.ts:5` |
| 734 | CPU-only AI mode (force no GPU) | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:85`, `src/lib/systemPolicies.ts:6` |
| 735 | AI processing queue management | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:150`, `src/lib/aiInfrastructure.ts:5` |
| 736 | Cancel generation anytime | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.ts:5` |
| 737 | Background generation with notification | — |
| 738 | AI offline indicator (works offline badge) | `src/lib/aiInfrastructure.test.ts:2`, `src/lib/aiInfrastructure.test.ts:191`, `src/lib/aiInfrastructure.ts:5` |
| 739 | Redaction detection (find PII, warn before share) | `src/lib/aiSafetyRetrieval.test.ts:2`, `src/lib/aiSafetyRetrieval.test.ts:24`, `src/lib/aiSafetyRetrieval.ts:3` (+1) |
| 740 | PII redact tool (names, emails, phones) | `src/lib/aiSafetyRetrieval.test.ts:2`, `src/lib/aiSafetyRetrieval.test.ts:52`, `src/lib/aiSafetyRetrieval.ts:3` |
| 741 | Document comparison summary (diff two docs) | — |
| 742 | Version-change summary (what changed v1 vs v2) | — |
| 743 | Contract clause risk flags (experimental) | — |
| 744 | Auto table of contents repair | `src-tauri/src/services/insight.rs:2` |
| 745 | PDF structure cleanup suggestions | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:77`, `src/lib/documentSuggestions.ts:5` |
| 746 | Smart crop suggestions (trim margins) | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:105`, `src/lib/documentSuggestions.ts:5` |
| 747 | Split document suggestions (by chapters) | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:124`, `src/lib/documentSuggestions.ts:5` |
| 748 | Merge order suggestions | `src/lib/documentSuggestions.test.ts:2`, `src/lib/documentSuggestions.test.ts:154`, `src/lib/documentSuggestions.ts:5` |
| 749 | Duplicate paragraph detection within doc | `src-tauri/src/services/insight.rs:2` |
| 750 | Consistency checker (terminology drift) | `src-tauri/src/services/insight.rs:2` |
| 751 | Reading comprehension questions | — |
| 752 | Speed reading comprehension check | — |
| 753 | Podcast-style two-voice summary (experimental) | — |
| 754 | AI narrator tone presets (neutral/news/story) | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:82`, `src/lib/readerExperience.ts:5` |
| 755 | Local embedding cache management | `src/lib/aiSafetyRetrieval.test.ts:2`, `src/lib/aiSafetyRetrieval.test.ts:71`, `src/lib/aiSafetyRetrieval.ts:3` |
| 756 | RAG chunk size tuning (advanced) | `src/lib/aiSafetyRetrieval.test.ts:2`, `src/lib/aiSafetyRetrieval.test.ts:110`, `src/lib/aiSafetyRetrieval.ts:3` |
| 757 | Retrieval debug panel (advanced) | `src/lib/aiSafetyRetrieval.test.ts:140` |
| 758 | Model benchmark panel (runs local benchmark) | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:94`, `src/lib/systemPolicies.ts:6` |
| 759 | Fallback to cloud AI (optional user API key: OpenAI/Anthropic/local server) | — |
| 760 | Full privacy mode (all AI disabled/locked by admin) | `src/lib/aiInfrastructure.test.ts:199` |
| 761 | Spaced repetition for highlights | `src/lib/fakeDictionary.ts:416`, `src-tauri/src/database/migrations.rs:799`, `src-tauri/src/database/models.rs:1497` (+2) |
| 762 | Review queue dashboard (due today) | `src/components/StudyDashboard.tsx:3`, `src/lib/dictionary.ts:274`, `src/lib/fakeDictionary.ts:416` (+16) |
| 763 | Highlight → flashcard one-tap | `src-tauri/src/services/sm2.rs:1` |
| 764 | Cloze deletion cards | `src/lib/dictionary.ts:474`, `src/lib/dictionary.ts:515`, `src/lib/dictionary.ts:553` (+1) |
| 765 | Image occlusion cards (cover labels on images) | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 766 | Study sessions with timer | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+6) |
| 767 | Study streak tracking | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+5) |
| 768 | Exam mode (hide notes, active recall) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+2) |
| 769 | Self-testing: blur text mode | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+2) |
| 770 | Fill-in-the-blank generation | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+7) |
| 771 | Matching exercise generation | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+7) |
| 772 | Timeline generation from history texts | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 773 | Concept map editor (manual) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+4) |
| 774 | Cornell notes template | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 775 | SQ3R study template | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 776 | Outlining tool nested | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 777 | Outline → flashcards | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 778 | Glossary builder per document | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 779 | Formula sheet builder | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 780 | Cheat-sheet generator (condensed notes) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 781 | Practice exam assembler (from multiple docs) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+4) |
| 782 | Grading rubric template | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+3) |
| 783 | Project planner for research | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 784 | Literature review matrix | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+5) |
| 785 | Source evaluation checklist | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+4) |
| 786 | Annotation color coding scheme presets (study methods) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+3) |
| 787 | Memory palace notes (text hooks) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+3) |
| 788 | Mnemonic generator | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+3) |
| 789 | Pomodoro timer in app | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:819`, `src/lib/studyTools.ts:2` (+4) |
| 790 | Focus session with stats | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:819`, `src/lib/studyTools.ts:2` (+5) |
| 791 | Distraction blocker during focus | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:819`, `src/lib/studyTools.ts:2` (+3) |
| 792 | Study playlist (narration of highlights) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+2) |
| 793 | Teacher mode: build question sets | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+2) |
| 794 | Student mode: receive question sets | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+2) |
| 795 | Class/collection sharing (local network) | — |
| 796 | Reading group highlights merge view | `src/lib/studyStructure.test.ts:2`, `src/lib/studyStructure.test.ts:159`, `src/lib/studyStructure.ts:5` |
| 797 | Discussion thread on annotation (local) | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 798 | Peer review workflow (comment statuses) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+2) |
| 799 | Grade tracker for assignments | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1032`, `src/lib/studyTools.ts:2` (+2) |
| 800 | Syllabus → schedule planner | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1362`, `src/lib/studyTools.ts:2` (+2) |
| 801 | Deadline reminders | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1362`, `src/lib/studyTools.ts:2` (+2) |
| 802 | Note linking to calendar (export .ics) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1362`, `src/lib/studyTools.ts:2` (+5) |
| 803 | Flashcard print layouts | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+2) |
| 804 | Flashcard test print (paper quiz) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+2) |
| 805 | Answer shuffling in quizzes | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:410`, `src/lib/studyTools.ts:2` (+5) |
| 806 | Confidence rating per flashcard | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src-tauri/src/commands/study.rs:3` (+1) |
| 807 | Leitner box system view | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src-tauri/src/commands/study.rs:3` (+1) |
| 808 | Review heatmap (GitHub-style) | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+5) |
| 809 | Time-to-mastery estimate per deck | `src/components/StudyDashboard.tsx:3`, `src/lib/dictionary.ts:274`, `src/lib/study.ts:2` (+9) |
| 810 | Weak-area detection report | `src/components/StudyDashboard.tsx:3`, `src/lib/dictionary.ts:274`, `src/lib/study.ts:2` (+9) |
| 811 | Study plan generator (from exam date) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1362`, `src/lib/studyTools.ts:2` (+6) |
| 812 | Daily study goal (minutes/cards) | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+6) |
| 813 | Weekly study report | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+8) |
| 814 | Export study data (JSON) | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+5) |
| 815 | Import Anki decks | `src/components/StudyDashboard.tsx:3`, `src/lib/study.ts:2`, `src/store/prefs.ts:148` (+5) |
| 816 | Import Quizlet (CSV export) | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:1646`, `src/lib/studyTools.ts:2` (+5) |
| 817 | Note sequence/ordering | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 818 | Audio notes (record voice) | `src/components/StudyToolsPanel.tsx:3`, `src/lib/studyTools.ts:2`, `src-tauri/src/commands/studytools.rs:3` (+1) |
| 819 | Audio note playback speed | `src/lib/studyStructure.test.ts:183` |
| 820 | Sketch notes (ink canvas) | — |
| 821 | Math notes (KaTeX rendering) | — |
| 822 | Chemistry equation rendering | — |
| 823 | Code snippet highlighting in notes | — |
| 824 | Mermaid diagrams in notes | — |
| 825 | Note embedding of pages/screenshots | — |
| 826 | Note table of contents | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+3) |
| 827 | Note split/merge | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:225`, `src/lib/studyTools.ts:2` (+4) |
| 830 | Focus reading timer log | `src/components/StudyToolsPanel.tsx:3`, `src/components/StudyToolsPanel.tsx:819`, `src/lib/studyTools.ts:2` (+5) |
| 831 | Screen reader support (ARIA full) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 832 | Keyboard-only navigation | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 833 | Full shortcut customization (record keys) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/components/ShortcutEditor.tsx:17` (+1) |
| 834 | Shortcut profiles (Vim/Sublime/Acrobat presets) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/components/ShortcutEditor.tsx:17` (+2) |
| 835 | High contrast theme | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 836 | Dyslexia-friendly font option | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 837 | Dyslexia spacing option | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 838 | Line focus ruler (colored band) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 839 | Read-aloud with word highlighting (combined) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 840 | Voice control navigation (on-device) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 841 | Switch control support | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 842 | Colorblind-safe annotation palette | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/components/AnnotationPanel.tsx:131` (+3) |
| 843 | Reduced motion mode | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 844 | Font size system-wide scaling | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 845 | Cursor size scaling | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 846 | Sticky keys-friendly toolbar | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 847 | One-handed mode (mobile, left/right) | — |
| 848 | Haptic feedback toggles (mobile) | — |
| 849 | Audio cues for navigation (optional) | `src/lib/accessibilityHealth.test.ts:2`, `src/lib/accessibilityHealth.test.ts:31`, `src/lib/accessibilityHealth.ts:5` |
| 850 | Braille display support (via OS) | — |
| 851 | TTS voice speed for accessibility presets | `src/lib/accessibilityHealth.test.ts:2`, `src/lib/accessibilityHealth.test.ts:46`, `src/lib/accessibilityHealth.ts:5` |
| 852 | Caption-style narration text (large) | `src/components/RsvpOverlay.tsx:180` |
| 853 | Print disability: DAISY export | — |
| 854 | EPUB 3 accessibility export | — |
| 855 | Plain-language mode simplification | `src/lib/accessibilityHealth.test.ts:2`, `src/lib/accessibilityHealth.test.ts:60`, `src/lib/accessibilityHealth.ts:5` |
| 856 | Sign language video dictionary links (optional online) | — |
| 857 | 20-20-20 eye break reminders | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 858 | Blue-light filter schedule | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 859 | Reading position auto-pause reminders | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 860 | Posture reminder | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 861 | Water break reminders | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 862 | Session time limits (parental) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 863 | Per-day usage stats | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 864 | Reading in dark warnings | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 865 | Auto-brightness follow toggle | — |
| 866 | Minimum contrast enforcement | `src/lib/accessibilityHealth.test.ts:2`, `src/lib/accessibilityHealth.test.ts:82`, `src/lib/accessibilityHealth.ts:5` (+1) |
| 867 | Text-to-speech for UI elements | — |
| 868 | Simplified UI mode (elderly-friendly) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 869 | Big touch mode (mobile) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 870 | Shake-to-undo (mobile) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 871 | Undo/redo everywhere (Ctrl+Z/Y) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 872 | Confirmation dialogs verbosity setting | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 873 | Safe mode (disable plugins/themes) | `src/App.tsx:263`, `src/components/AccessibilityPanel.tsx:23`, `src/store/accessibility.ts:2` |
| 874 | Crash recovery with session log | `src/lib/accessibilityHealth.test.ts:2`, `src/lib/accessibilityHealth.test.ts:113`, `src/lib/accessibilityHealth.ts:5` |
| 875 | Battery low auto-pause TTS | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:96`, `src/lib/readerExperience.ts:5` |
| 876 | Thermal throttling detection → reduce AI | — |
| 877 | Offline fallback for all online features (graceful) | `src/lib/accessibilityHealth.test.ts:141` |
| 878 | Multilingual UI (30+ languages) | — |
| 879 | RTL UI layout support | `src/lib/documentSuggestions.test.ts:166` |
| 880 | Input method editor support (CJK) | — |
| 881 | 10 curated themes | — |
| 882 | Custom theme builder | `src/components/AppearancePanel.tsx:10`, `src/components/ThemeBuilder.tsx:16`, `src/lib/theme.ts:3` (+2) |
| 883 | Accent color picker | `src/components/AppearancePanel.tsx:10`, `src/components/ThemeBuilder.tsx:16`, `src/lib/theme.ts:3` (+1) |
| 884 | Background texture options (paper grain) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:267`, `src/lib/theme.ts:3` (+3) |
| 885 | Page color tint per document | `src/components/PageThumbnail.tsx:20`, `src/components/PageTintPicker.tsx:6`, `src/components/PdfScrollView.tsx:45` (+7) |
| 886 | Night mode auto-schedule (sunset/sunrise) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/store/appearance.ts:3` (+1) |
| 887 | Auto theme by ambient light sensor | — |
| 888 | Rounded corners toggle | `src/lib/uiCustomization.test.ts:2`, `src/lib/uiCustomization.test.ts:37`, `src/lib/uiCustomization.ts:5` |
| 889 | UI density (compact/comfortable/spacious) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/store/appearance.ts:3` (+1) |
| 890 | Font family for UI | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:33` (+1) |
| 891 | Font family for reading | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:33` (+1) |
| 892 | Custom font import (TTF/OTF) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:78` (+2) |
| 893 | Cursor style options | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:258` (+2) |
| 894 | Scrollbar style (thin/hidden/overlay) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:255` (+2) |
| 895 | Sidebar position (left/right) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:246` (+2) |
| 896 | Sidebar auto-collapse | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:249` (+2) |
| 897 | Toolbar position (top/bottom/floating) | `src/components/AppearancePanel.tsx:10`, `src/components/ReaderSurface.tsx:1029`, `src/lib/appearance.ts:3` (+3) |
| 898 | Toolbar customization (add/remove buttons) | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 899 | Custom toolbars per mode | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 900 | Reading progress bar styles | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:270` (+2) |
| 911 | Page shadow intensity | `src/components/AppearancePanel.tsx:10`, `src/components/PdfPage.tsx:204`, `src/lib/appearance.ts:3` (+3) |
| 912 | Animation speed control | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:264` (+2) |
| 913 | Animation off toggle | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/store/appearance.ts:3` (+1) |
| 914 | Transparency/blur effects toggle (Mica/Acrylic) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/store/appearance.ts:3` (+1) |
| 915 | Window frame style (native/custom) | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 916 | Always show page numbers toggle | `src/components/AppearancePanel.tsx:10`, `src/components/ReaderSurface.tsx:1964`, `src/store/appearance.ts:3` (+1) |
| 917 | Status bar widget selection | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 918 | Grid/list default per section | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 919 | Cover aspect ratio (book/A4/square) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:276` (+2) |
| 920 | Cover quality (render DPI) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:279` (+2) |
| 921 | Icon theme (outline/filled/duotone) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:194` (+2) |
| 922 | Splash screen customization | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 923 | Home screen layout editor | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 924 | Widgets on home (recent, goals, word of day) | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 925 | Widget sizes editable | `src/components/AppearancePanel.tsx:10`, `src/store/appearance.ts:3` |
| 926 | Per-workspace layouts | — |
| 927 | Multi-window support (drag tab to new window) | — |
| 928 | Window snapping layouts remembered | — |
| 929 | Title bar info customization | `src/lib/readerExperience.test.ts:2`, `src/lib/readerExperience.test.ts:110`, `src/lib/readerExperience.ts:5` |
| 930 | Bookmarks bar (favorites shelf) | `src/lib/uiCustomization.test.ts:2`, `src/lib/uiCustomization.test.ts:52`, `src/lib/uiCustomization.ts:5` |
| 931 | Breadcrumb navigation bar | `src/lib/uiCustomization.test.ts:2`, `src/lib/uiCustomization.test.ts:78`, `src/lib/uiCustomization.ts:5` |
| 932 | Tab styles (chrome-like/doc-like) | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/lib/appearance.ts:273` (+2) |
| 933 | Color-coded tabs | `src/components/AppearancePanel.tsx:10`, `src/lib/appearance.ts:3`, `src/store/appearance.ts:3` (+1) |
| 934 | Tab pinning | — |
| 935 | Tab groups | — |
| 936 | Saved window sessions/layouts | — |
| 937 | Presentation pointer tools (laser/spotlight) | `src/lib/presentationTools.test.ts:1`, `src/lib/presentationTools.test.ts:11`, `src/lib/presentationTools.ts:2` |
| 938 | Presentation timer overlay | `src/lib/uiCustomization.test.ts:2`, `src/lib/uiCustomization.test.ts:96`, `src/lib/uiCustomization.ts:5` |
| 939 | Live captions overlay during narration | — |
| 940 | HUD customization (opacity/size) | `src/lib/uiCustomization.test.ts:116` |
| 941 | Export pages as PNG/JPG | `src-tauri/src/commands/export.rs:1` |
| 942 | Export pages as SVG (vector) | `src-tauri/src/commands/export.rs:1` |
| 943 | Export page range as new PDF | `src/lib/exportApi.ts:244`, `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1` (+3) |
| 944 | Merge multiple PDFs | `src/lib/exportApi.ts:205`, `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1` (+3) |
| 945 | Split PDF by pages/bookmarks/size | `src/lib/exportApi.ts:218`, `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1` (+5) |
| 946 | Extract images from PDF | `src-tauri/src/commands/export.rs:1` |
| 947 | Extract fonts list | `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1`, `src-tauri/src/services/export.rs:1` |
| 948 | Extract embedded files | `src/lib/exportApi.ts:287`, `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1` (+3) |
| 949 | Export text as TXT/MD/DOCX | `src/lib/exportApi.ts:266`, `src/lib/exportApi.ts:296`, `src-tauri/src/commands/export/tests.rs:1` (+6) |
| 950 | Export annotations as CSV/JSON/XFDF | `src/lib/exportApi.ts:316`, `src/lib/exportApi.ts:332`, `src-tauri/src/commands/export/tests.rs:1` (+6) |
| 951 | Export highlights to Readwise (optional) | — |
| 952 | Export to Obsidian (markdown with links) | `src/App.tsx:212`, `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3` (+8) |
| 953 | Export to Notion (optional API) | — |
| 954 | Export to Evernote (ENEX) | `src/App.tsx:212`, `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3` (+8) |
| 955 | Print annotations-only pages | `src/App.tsx:212`, `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3` (+8) |
| 956 | Send to Kindle (optional email) | — |
| 957 | Send to e-reader via USB (firmware formats EPUB) | — |
| 958 | Convert PDF → EPUB (basic flow export) | — |
| 959 | Convert EPUB → PDF | — |
| 960 | Import CHM/DJVU/TXT/HTML as convert-to-PDF | `src/App.tsx:212`, `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3` (+8) |
| 961 | Markdown → PDF (notes print) | `src/App.tsx:212`, `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3` (+8) |
| 962 | HTML → PDF (web page save as PDF) | — |
| 963 | Image → PDF (combine photos) | `src/lib/exportApi.ts:353`, `src-tauri/src/commands/export/tests.rs:1`, `src-tauri/src/commands/export.rs:1` (+3) |
| 964 | Office docs → PDF via system converters | — |
| 965 | LaTeX source compile (if local TeX installed) | — |
| 966 | Zotero integration (import citations) | — |
| 967 | Mendeley import | — |
| 968 | BibTeX import/export | `src/App.tsx:212`, `src/lib/interop.ts:3`, `src-tauri/src/commands/interop/tests.rs:1` (+9) |
| 969 | DOI metadata fetch (optional) | — |
| 970 | Crossref lookup (optional) | — |
| 971 | Archive.org download (optional) | — |
| 972 | RSS of reading activity (private feed) | — |
| 973 | Web clipper companion (save URL as PDF) | — |
| 974 | CLI headless mode (convert/merge/OCR via command line) | `src/lib/interop.ts:3`, `src-tauri/src/commands/interop/tests.rs:1`, `src-tauri/src/commands/interop/tests.rs:685` (+6) |
| 975 | Plugin SDK + API docs + sample plugins | `src/components/ExportFormatsPanel.tsx:21`, `src/lib/interop.ts:3`, `src-tauri/src/commands/interop/tests.rs:1` (+7) |
| 976 | Command line arguments (open with flags) | `src/App.tsx:118`, `src-tauri/src/commands/system.rs:3`, `src-tauri/src/services/system.rs:1` |
| 977 | URI scheme handler (papyrus://open?file=) | `src-tauri/src/commands/system.rs:3`, `src-tauri/src/services/system.rs:1` |
| 978 | Deep links from browser | `src-tauri/src/commands/system.rs:3`, `src-tauri/src/services/system.rs:1` |
| 979 | Multi-user profiles (family PC) | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:129`, `src/lib/systemPolicies.ts:6` |
| 980 | Profile PIN/password lock | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:149`, `src/lib/systemPolicies.ts:6` |
| 981 | App-level password lock | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:172`, `src/lib/systemPolicies.ts:6` |
| 982 | Biometric lock (fingerprint/face mobile) | — |
| 983 | Database encryption (sqlcipher) | — |
| 984 | Encryption key in OS keychain | — |
| 985 | Auto-lock after idle | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:186`, `src/lib/systemPolicies.ts:6` |
| 986 | Plugin marketplace (curated, optional online) | — |
| 987 | Theme/plugin developer mode | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:201`, `src/lib/systemPolicies.ts:6` |
| 988 | Hot reload for plugin dev | — |
| 989 | Custom CSS injection | `src/lib/systemPolicies.test.ts:2`, `src/lib/systemPolicies.test.ts:216`, `src/lib/systemPolicies.ts:6` |
| 990 | Advanced settings JSON editor | `src/lib/systemPolicies.test.ts:236` |
| 991 | Settings import/export | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+1) |
| 992 | Settings sync across devices (optional) | — |
| 993 | Portable mode (USB stick, config in folder) | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+1) |
| 994 | Silent install flags (enterprise MSI) | — |
| 995 | Enterprise policies (GPO/MDM: disable features) | — |
| 996 | MSI enterprise deployment | — |
| 997 | Auto-start with Windows toggle | — |
| 998 | Minimize to tray | — |
| 999 | Tray quick controls (play/pause narration) | — |
| 1000 | Global hotkeys (works when minimized) | — |
| 1001 | Second-screen companion (phone as remote) | — |
| 1002 | API server mode (local REST for automation) | — |
| 1003 | Webhook triggers (automation: finished reading, etc.) | — |
| 1004 | Backup scheduler (auto-backup weekly) | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+3) |
| 1005 | Versioned backups (keep last N) | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+3) |
| 1006 | Database vacuum/maintenance tool | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src/lib/systemApi.ts:100` (+9) |
| 1007 | Log viewer (diagnostics) | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+2) |
| 1008 | Performance profiler panel | `src/App.tsx:291`, `src/components/PdfPageCanvas.tsx:88`, `src/components/SystemPanel.tsx:20` (+2) |
| 1009 | Memory usage display | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+1) |
| 1010 | Render benchmark | `src/App.tsx:291`, `src/components/RenderBenchmark.tsx:12`, `src/components/SystemPanel.tsx:20` (+2) |
| 1011 | Crash report preview before sending | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src/lib/systemApi.ts:382` (+6) |
| 1012 | Beta channel toggle | — |
| 1013 | Release notes in-app | — |
| 1014 | Feature voting/feedback panel (optional) | — |
| 1015 | Onboarding tutorial (interactive) | `src/App.tsx:318`, `src/components/WelcomeScreen.tsx:4` |
| 1016 | Interactive shortcuts cheat sheet (hold ? key) | — |
| 1017 | Contextual tips system | — |
| 1018 | First-run model setup wizard | `src/App.tsx:318` |
| 1019 | Hardware recommendation wizard | `src/App.tsx:318`, `src/components/WelcomeScreen.tsx:4` |
| 1020 | Migration tool from other readers (imports settings/books) | — |
| 1021 | License/attribution panel (open-source credits) | `src/lib/readerExperience.test.ts:118` |
| 1022 | Update changelog viewer | — |
| 1023 | Offline help center (built-in docs) | — |
| 1024 | Video tutorial library (bundled, optional pack) | — |
| 1025 | Community forum link (optional) | — |
| 1026 | Beta features flags panel | — |
| 1027 | A/B test opt-out | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src/lib/systemApi.ts:400` (+6) |
| 1028 | Analytics dashboard (self-hosted, opt-in) | — |
| 1029 | Data export request (full GDPR export) | — |
| 1030 | Factory reset (clean slate) | `src/App.tsx:291`, `src/components/SystemPanel.tsx:20`, `src-tauri/src/commands/system.rs:3` (+1) |
