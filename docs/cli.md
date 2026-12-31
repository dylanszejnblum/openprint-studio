# `openprint` CLI

The Rust CLI renders documents with the shared OpenPrint pipeline and prints them over
BLE or to the simulated emulator. Every command supports `--json`, which prints a single
JSON object to stdout; diagnostics and errors go to stderr.

## Global flags

| Flag | Description |
| --- | --- |
| `--json` | Print machine-readable JSON to stdout. On errors, an `{ "error", "code" }` object is printed too. |
| `--config <path>` | Config file. Defaults to `$OPENPRINT_CONFIG` or `~/.config/openprint/config.json`. |
| `--profile <id>` | Printer profile id (`c9-mxw01`, `gb01`, `gb02`, `gb03`, `gt01`, `mx10`, `generic-cat`). |
| `--emulator` | Use the simulated virtual printer (explicitly labeled simulated). |
| `--verbose`, `-v` | Verbose logs to stderr. |

Global flags may be passed before or after the subcommand.

## Commands

### Device commands

- `openprint scan [--timeout-ms 6000]` — scan BLE printers and include the emulator pseudo-device (default 6 s; Windows discovery is slower than CoreBluetooth).
- `openprint connect [--device <selector>]` — connect by device id/name. Non-emulator selector is
  persisted to `config.device_name`.
- `openprint disconnect`
- `openprint info` — profile, protocol, firmware/simulation note, capabilities.
- `openprint status` — connection, queue length, bytes sent, paused state, recent jobs summary.
- `openprint diagnostics` — GATT UUIDs for the profile, last error, recent packet log (outgoing writes
  and notifications). Physical hardware has not been verified; diagnostics records traffic so the
  protocol family can be confirmed on a real unit.
- `openprint test` — prints the built-in `OPENPRINT TEST` alignment/checkerboard page.
- `openprint feed --lines <n>` (default `5`) — feeds blank paper. 1 line = 24 dot rows (~3 mm at 203 dpi).
  CAT profiles send an `A1` feed frame. MXW01 has no documented feed command, so the CLI prints a
  blank raster of the equivalent height (documented behavior; on a physical printer this consumes paper).

### Printing commands

- `openprint print [INPUT] [--stdin] [--clipboard] [--format <fmt>] [--pages <range>] [--mode original|reflow|poster|section] [--dither <algo>] [--threshold <n>] [--invert] [--contrast <f>] [--width <px>] [--reader] [--output <png>] [--no-print]`
  - `INPUT` can be a file path, an `http://`/`https://` URL, or literal text. Paths that look like
    files but do not exist fail with exit code 4; literal text without whitespace that has a file-like
    extension is treated as a path.
  - `--stdin` reads all bytes from stdin. `--clipboard` runs `pbpaste` on macOS, or `wl-paste` /
    `xclip` / `xsel` on Linux.
  - `--format` overrides content detection (`text`, `markdown`, `html`, `json`, `csv`, `tsv`, `svg`,
    `pdf`, `image`/`png`/`jpeg`/`gif`/`webp`/`bmp`/`tiff`, `docx`, `xlsx`, `rtf`).
  - `--reader` strips HTML to reader text (URLs are always fetched in reader mode for HTML).
  - `--output` writes the exact rendered bitmap as a PNG in addition to printing.
  - `--no-print` renders only and does not transmit or queue a job.
- `openprint preview <input> ... [--output <png>]` — render to a PNG without printing. Default output
  is `openprint-preview.png` in the current directory. Supports the same input/format/PDF flags.
- `openprint render <input> --output <png> ...` — render the exact print bitmap to PNG. Does not print.
- `openprint estimate <input> ...` — render and estimate rows, paper width/length in mm, wire bytes,
  duration, black coverage, high-density and long-job flags. Does not print.
- `openprint qr <text> [--width <px>] [--invert] [--output <png>] [--no-print]`
- `openprint barcode <text> [--width <px>] [--invert] [--output <png>] [--no-print]`
  - Code 128B only. Printable ASCII (32–126) is supported; non-ASCII is rejected with a clear error.
- `openprint random [--type <kind>] [--seed <n>] [--width <px>] [--height <px>] [--complexity <f>] [--density <f>] [--style <s>] [--count <n>] [--output <png>] [--no-print]`
  - Deterministic for a given `(type, seed)`. Without `--type`, a kind is picked deterministically
    from the seed. Fictional/simulated generators (`receipt`, `headline`, `boarding-pass`,
    `system-log`, `terminal-output`, `qr`) carry explicit `FICTIONAL` / `SIMULATED` / `SPECIMEN`
    labels on the printed page.

### Servers and tooling

- `openprint serve [--port 8732] [--host 127.0.0.1] [--token <t>] [--remote]` — runs the daemon
  in-process. `--remote` requires `daemon.remote_enabled=true` in config; the startup banner prints
  the URL and bearer token (the only place the token is displayed).
- `openprint mcp [--allow-print] [--daemon-url <url>]` — runs the MCP server over stdio.
- `openprint completions <shell>` — prints shell completion script.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | General/unexpected error |
| 2 | Usage or argument error (clap also uses 2) |
| 3 | Not connected / transport or device error |
| 4 | Render/input error (missing file, bad PDF, unsupported content, clipboard unavailable) |
| 5 | Printer rejected / job failed / cancelled |
| 6 | Permission/config required |

## JSON output shapes

- `print`, `random`, `qr`, `barcode`, `test`: the `PrintJob` object (random adds `kind` and `seed`).
- `estimate`: flattened `PaperEstimate` fields plus `job_metadata`, `profile_id`, `protocol`,
  `height_px`, `estimated_ms`, `data_bytes`, `warnings`.
- `render`, `preview`, `print --no-print`: `{ output?, rendered?, width_px, height_px, text_preview?, meta }`.
- `scan`: `{ devices: [DeviceInfo] }`.
- `connect`: `{ connected, device }`. `disconnect`: `{ connected: false }`.
- `info`, `status`, `diagnostics`, `feed`: command-specific JSON objects.
- `--json` errors: `{ "error": "...", "code": 4 }` on stdout plus a human message on stderr.

## Known limitations

- **ASCII text only**: the bitmap font is font8x8 basic Latin. Non-ASCII characters are replaced with
  `?`; symbols such as typographic quotes are not rendered. Markdown bullets use `-` (ASCII).
- **PDF rendering** uses `pdftoppm` (Poppler) when present for original/poster/section modes and
  `lopdf` text extraction for `reflow`. If `pdftoppm` is absent, original mode fails with a clear
  error and suggests `reflow`. Password-protected PDFs return a password-required error.
- **Images** are decoded via the `image` crate (PNG/JPEG/GIF first frame/WebP/BMP/TIFF) and scaled to
  the printable width.
- **SVG** is rendered with resvg; system fonts are loaded, but complex SVG filters/masks may differ.
- **DOCX** extracts paragraph/table text from `word/document.xml`. **XLSX** prints the first sheet.
  **RTF** control words are stripped.
- **Composition** does not support `pdf_excerpt` blocks in the core renderer.
- **QR** uses a 4-module quiet zone and module scale `max(4, width / (modules + 8))` when it fits,
  otherwise the largest integer scale that fits. Very long QR payloads produce a smaller module size
  or a wider bitmap that is rejected if it exceeds the print head width.
- **Barcode** supports Code 128B (ASCII 32–126) only.
- **BLE printing has not been verified on physical hardware** in this build. Emulator results are
  simulated and always labeled as such.
