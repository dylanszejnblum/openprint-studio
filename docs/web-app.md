# OpenPrint Studio web app

OpenPrint Studio is a local-first Next.js application. Everything runs in the browser; no document
bytes, telemetry or history leave the device. Hash routes (`#studio`, `#documents`, `#images`,
`#playground`, `#templates`, `#history`, `#devices`, `#developer`, `#settings`) select the active
tool and can be bookmarked.

The layout is a compact three-panel workspace on desktop (sources · paper · print controls) at
`xl` widths and switches to Sources / Center / Print tabs below that (phones and tablets). All panels
scroll independently.

## Mobile experience

- **Bottom navigation** (below `xl`): Studio, Images, Documents, Playground and **More**. More opens a
  bottom sheet with Templates, History, Devices (with live connection state), Developer and Settings.
- **Panel tabs** replace the three columns; pages move you forward automatically:
  - choosing a picture, PDF or text file switches to the preview panel;
  - selecting a generator/template switches to its preview;
  - a sticky **Continue to print** bar on the preview opens the print panel, where the **Print**
    button stays pinned at the bottom of the viewport.
- **Picture flow in 3 taps:** Images → Add/Choose picture (photo library, camera, paste or URL) →
  Continue to print → Print. The image is rasterized locally and the final preview is exactly the
  1-bit raster transmitted.
- Touch targets are 36–44 px on phones; form fields use 16 px text on narrow screens to prevent iOS
  focus zoom; slider thumbs are 20 px; safe-area insets are respected on notched phones; toasts sit
  above the sticky actions and navigation.
- The app uses `100dvh` so browser chrome does not clip the bottom navigation. The PWA manifest
  supports installation; offline behavior matches the desktop build.

## Studio (visual composer)

Continuous thermal-paper composition editor.

- **Left panel:** upload/drop/paste ingestion, 18-block palette, block inspector, template picker.
  The palette **Image** button opens the picture picker directly; uploading from a phone switches to
  the Paper panel automatically. Files are converted locally:
  - PNG/JPEG/WebP/BMP/TIFF/GIF/SVG → image block (SVG sanitized, loaded through an `<img>`; GIF shows
    its first frame in Studio).
  - Markdown → markdown block; HTML → html block (safe text conversion); CSV/TSV → table block;
    JSON/code/log/diff → code block; plain text → paragraph blocks.
  - PDF opens in Documents; HEIC/HEIF, DOCX, XLSX, RTF show an explicit limitation and point to the
    Documents tab or the native CLI/daemon. Nothing is silently broken.
- **Center:** live paper preview rendered from the **final 1-bit raster**, zoom (100/150/200/300%),
  physical dimensions in millimetres, rendered warnings, and the composition list below. Blocks can
  be reordered by drag-and-drop or arrow buttons, duplicated, deleted and selected for editing.
  Keyboard: `⌘/Ctrl+Z` undo, `⇧⌘/Ctrl+Y` redo, `⌘/Ctrl+D` duplicate, `Delete`/`Backspace` remove,
  `Esc` deselect. Undo history stores up to 50 states.
- **Composition blocks:** heading, paragraph, markdown, image, table, chart, QR code, barcode
  (Code 128B), equation, code, terminal, divider, checkbox, checklist, signature, freehand (rasterized
  by templates), date & time, custom HTML, spacer. Templates may include PDF excerpts.
- **Right panel:** typography (font family sans/mono/serif, base size, line height, margin, footer),
  rasterization (7 dithering algorithms, threshold/intensity, brightness, contrast, gamma, exposure,
  sharpness, auto contrast, invert, trim margins), printer, estimate, encode settings, print and queue.
- **Draft persistence:** the current composition, typography, raster settings and name are saved to
  `localStorage` (`openprint-studio-draft-v1`) with a 300 ms debounce and restored on reload.
- **Export without printing:** PNG (2× ink-on-paper raster), PDF (single long page, 48 mm wide,
  embedded JPEG), composition JSON (includes image data URLs and settings). Import accepts the same
  `openprint.composition` JSON format.
- **Save template:** validates against the strict template schema and stores in IndexedDB. Inline
  image data URLs cannot live in the lightweight template format (256 KB cap, `src` ≤ 2048 chars);
  they are replaced by a placeholder with a warning — use composition JSON export to preserve
  embedded images.

## Documents (PDF)

Uses PDF.js locally with the worker at `/pdf.worker.min.mjs`; no network transfer of the file.

- Open via picker or drop: PDF, TXT, Markdown, HTML. DOCX/XLSX/RTF are native-only.
- File limits: 40 MB and 50 selected pages per job in the browser; rendered output over 16,000 rows
  is rejected with a message (split the document or reflow).
- Password-protected PDFs: prompted in the left panel; the password never leaves the page.
- Page selection: thumbnails (first 30 pages), click to toggle, plus a range field (`1-3,5`, `all`)
  validated by page count. More than 8 pages defaults to page 1 selected.
- **Modes:**
  - *Original layout* — render each page at 2× supersampling, crop, scale to printable width, stack
    vertically. Optional rotate, cut separators, page numbers, whitespace trimming.
  - *Reflow* — extract the text layer per page, parse it as Markdown-like blocks and re-lay it out for
    narrow paper. Scanned pages with no text layer show a clear message: local OCR is **not bundled**.
  - *Section* — crop fractions (left/top/width/height sliders) rendered large across the printable
    width. Good for diagrams and dense pages.
  - *Poster* — split each page into 2–4 column tiles (~48 × 48 mm) with page numbers/separators for
    manual assembly.
- Automatic warnings when a page is wider than ~110 mm (e.g. A4) and scaled to 48 mm: small text may
  be illegible; choose Reflow or Section.
- Text preview pane shows extracted text for reflow and text documents.
- Estimate and paper length are computed from the actual rendered raster; PrintPanel enforces the
  paper limit.

## Images

Lightweight local image editor with three live previews: **original colour**, **processed grayscale +
enhancement**, **final 1-bit printer raster** (the exact bitmap transmitted). Upload pictures with the
**Add picture** / **Choose picture** buttons, drag-and-drop, clipboard paste, camera capture or URL; on
phones you can pick directly from the photo library or open the camera. After a picture is added the
editor jumps to the previews, and the sticky **Continue to print** button opens the print panel.

- Sources: file upload/drop (multiple), clipboard paste (`⌘V` or Paste button with async clipboard
  API), camera capture (`getUserMedia`, permission required), direct URL fetch (browser CORS rules
  apply; explicit limitation), GIF (all frames decoded locally; frame slider with delay).
- Multiple images: loaded images list; "Stack N images vertically" composites them (gap 12 px) as the
  processing source.
- Geometry: rotate 90°, flip horizontal/vertical, crop as fractions of the (transformed) image.
- Effects: auto enhance (contrast/sharpness), white-background removal (pixels ≥ 90% luminance become
  white), Sobel edge detection, pixel-art conversion (downsample to 1/8, posterize to 4 levels,
  upscale nearest with hard threshold).
- Rasterization: all 7 algorithms (fixed threshold, adaptive/Bradley, Bayer 8×8, Floyd–Steinberg,
  Atkinson, Jarvis–Judice–Ninke, Stucki), threshold/intensity, brightness, contrast, gamma, exposure,
  sharpness, auto contrast, invert, trim margins.
- The native 16-tone MXW01 gray mode exists in protocol/raster packages and is not exposed as a
  default UI path; the UI prints 1-bit rasters. 4-bit packing is documented as experimental.

## Playground

Turns the printer into a generative output device.

- 28 generators from `@openprint/generators`: quotes, fortune, ASCII art, pixel art, mazes, Sudoku,
  crosswords, geometric patterns, fractals/Mandelbrot, cellular automata, Game of Life, landscapes,
  architecture, formulas, random QR, fictional receipts, poems, journal prompts, daily challenges,
  fictional headlines, technical diagrams, simulated logs, terminal output, retro graphics, fictional
  boarding passes, generative art and character illustrations.
- Deterministic seeds; Surprise Me picks a random seed and generator. Controls: seed, complexity,
  density, style, height, variations (1–6 stacked with cut separators).
- Fictional documents carry visible FICTIONAL / SIMULATED / SPECIMEN labels.
- **Custom generators** run in a dedicated Web Worker. See [custom generators](docs/custom-generators.md).
- **Continuous printing** is explicit and bounded: arming checkbox required; positive limits for jobs
  (hard cap 100), paper length and session duration; no "unlimited" option. It shows live counters and
  a persistent Emergency Stop that halts the timer and cancels queued jobs. Defaults: every 15 s, max 5
  jobs, 500 mm paper, 15 min. Use the emulator first.

## Templates

- Combines the built-in library (40 templates, 5 categories) with custom templates stored in
  IndexedDB.
- Filter by category/search, preview the actual raster, then: Edit in Studio (loads blocks into the
  composer), Duplicate, Export JSON, Import JSON (strict validation: known block types/fields,
  string/item/size caps, 256 KB template limit, prototype-pollution key rejection), Delete (custom
  only), and print through PrintPanel.
- Built-in templates are never overwritten by the UI; copies are created as custom templates.

## History

- Local job history with status, printer/profile, paper length, coverage, created time, physical
  confirmation and errors. Search, status filter, pause/resume queue, cancel all queued, export job
  metadata JSON, two-step "clear history".
- Retry / duplicate / cancel / remove respect the active job. Rasters for retry/duplicate come from
  IndexedDB when retention is on; otherwise the UI explains that content was not retained.
- Status semantics: **Completed** = printer acknowledged (`AA` on MXW01); **Transmitted** = all bytes
  sent, no acknowledgement exists for the `51 78` family.

## Devices

- Transport mode: **Emulator (simulated)**, **Web Bluetooth (direct BLE)** or **Local daemon**.
  Local daemon mode uploads the already-rendered 1-bit raster to the daemon's `/v1/print/image`
  endpoint (as a pure black/white PNG with a fixed threshold), so the native daemon handles BLE
  without a browser device chooser. Useful on browsers without Web Bluetooth and for automation.
  The UI polls `/v1/printer/status` so connection state stays current and reconnects automatically
  when the daemon attaches to a printer. The daemon must be running (`openprint serve`); paste its
  bearer token in the Local daemon card, or open the app with
  `?daemon=1&daemonToken=<token>&daemonUrl=http://127.0.0.1:8732#devices` once (the token is saved to
  local settings and the query string is stripped; the app is served on localhost).
- Actions: Connect, Disconnect, Reconnect, Refresh status, Test print, Feed paper (common `51 78`
  only; MXW01 feed is not documented so the action is disabled with an explanation), Cancel queue,
  Stop printing.
- Dashboard shows only reported values. Battery, temperature, paper and flags come from protocol
  replies; unreported fields display "Not exposed". Firmware version is not documented for either
  family in the current profiles and is shown as not exposed.
- Reconstructed virtual paper after emulator jobs (decoded from actual frames) with rows, mode,
  density and completion state. Paper-out simulation makes the emulator reject/pause jobs.
- Optional daemon card: URL + bearer token, health/status probe (`/health`, `/v1/printer/status`).
- Browser capability explanation and last transport log rows; link to Developer tools.

## Developer tools

Raw writes require enabling **Developer mode** (off by default, persisted in `localStorage`).

- GATT service/characteristic explorer populated from the connected Web Bluetooth device.
- Notification monitor: RX bytes parsed into frames with command names, payload hex, CRC validity.
- Packet log (tx/rx/info/error, up to 400 entries) with JSON capture export.
- Hex packet editor for raw control/data writes (dev mode + connected) and a CRC-8 inspector.
- Raster/pipeline inspector for the last rendered output across tabs: dimensions, stride, coverage,
  row browser with hex bytes, preview, encode estimate.
- Profile editor for chunk size and write delay (session-only custom profile) with profile JSON.
- Emulator paper-out toggle and reconstructed output metadata.
- Status query / device-info query shortcuts (protocol-safe documented commands only).

Safety rules in the UI: no automated energy/speed sweeps, no undocumented firmware writes, and a
persistent warning about thermal head/paper limits.

## Settings

- Appearance: light / dark / system.
- Privacy & retention: content retention toggle, clear history & stored content, reset all local data.
- Paper & safety: max paper per job (default 2000 mm) and long-job warning toggle; default profile.
- Daemon URL/token and connection test; explanation of localhost binding and remote being off by default.
- Browser/offline status: Web Bluetooth support, IndexedDB, online state, service worker registration,
  PWA install prompt when available.
- About and disclaimer.

## Accessibility and visual system

- Keyboard-operable controls, labelled fields, `aria-pressed`/`aria-expanded`/`role=switch`, visible
  focus rings, semantic tables/lists, live toast region.
- Neutral monochrome palette with a single orange accent, compact 12–13 px UI text, monospace for
  hex/estimates, subtle borders and 140 ms transitions. Dark and light themes are CSS-variable driven.
  The paper preview always renders warm thermal paper with dark ink, matching physical output.
