# Troubleshooting

## "No printer connected" (exit code 3 / HTTP 409)

- Use `--emulator` to print to the simulated virtual printer, or run `openprint scan` and
  `openprint connect --device <name-or-id>` first.
- `connect --device` saves `device_name` in config for non-emulator printers. Verify the config file
  in use with `--config` or `OPENPRINT_CONFIG`.
- The daemon can only use the emulator if started with `--emulator` or `config.emulator=true`.

## Bluetooth / BLE problems

- `Bluetooth is unavailable` / `No Bluetooth adapter found`: turn Bluetooth on and grant the terminal
  (or app) Bluetooth permission in macOS System Settings → Privacy & Security → Bluetooth.
- `No BLE devices found`: ensure the printer is powered on, awake (some units sleep after idle), and
  nearby. Run `openprint scan` and check advertised names.
- `Notify characteristic ... not found` / `Write characteristic ... not found`: the device may not
  speak the selected profile. Run `openprint diagnostics` and try `--profile generic-cat` (51 78
  family) or `--profile c9-mxw01` (22 21 MXW01 family). Physical hardware support is unverified in
  this build; diagnostics records recent packets to help confirm the family.
- Expect disconnects between jobs on units that sleep after idle.
- Scans wait up to 8 seconds for the selected printer when connecting (Windows BLE discovery is
  slower than CoreBluetooth). Keep the printer awake during the scan.
- **Windows Bluetooth**: open **Settings → Bluetooth & devices**, make sure Bluetooth is on, and
  pair the printer (**Add device → Bluetooth**) if it does not appear or connect. Windows can fail
  the first GATT connection after a scan; OpenPrint retries automatically. Make sure the printer is
  not connected to a phone app and is awake (most units sleep after idle). If the printer still
  fails, check **Settings → Privacy & security → Bluetooth** and allow desktop apps to use
  Bluetooth, then retry.
- **Windows** writes use write-with-response when the characteristic does not advertise
  write-without-response, and OpenPrint retries GATT service discovery before reporting a missing
  characteristic.

## PDF errors

- `pdftoppm is required to rasterize PDF pages but was not found`: install Poppler
  (`brew install poppler` on macOS, `apt install poppler-utils` on Debian/Ubuntu) or use
  `--mode reflow`, which extracts text with `lopdf` and does not need `pdftoppm`.
- `PDF is password-protected or encrypted`: remove the password before printing. OpenPrint does not
  prompt for or guess passwords.
- `Page range ... is out of bounds`: use 1-based page numbers/ranges like `1-3,5`, check the document
  page count, and note the 50-page default cap.
- `Rendered PDF is ... rows, exceeding the ... row limit`: select fewer pages or reduce zoom/width.
- `poster` splits rendered pages into 512-row horizontal tiles separated by a gap.
- `reflow` output quality depends on the PDF's text layer; scanned PDFs without text use original
  mode.

## Text looks garbled / missing characters

The bitmap font is font8x8 basic Latin (ASCII). Non-ASCII characters (accents, emoji, curly quotes,
CJK) are replaced with `?`. Control characters are stripped and tabs expand to four spaces. Markdown
bullets render as `-`. Use `--format text` for plain text or convert rich content to ASCII.

## Rendered content is cut off

- `max_rows` / `limits.max_rows` (default 4000) truncates text/Markdown renderings and rejects
  oversized images/PDFs/compositions. Increase the config limit if appropriate.
- `limits.max_paper_mm` (default 3000 mm) rejects jobs whose estimated paper length exceeds the limit.
- Text renderer margins are 8 px each side; body glyphs are 8×8 scaled 2× (16 px advance, 20 px line
  height), headings use scale 3. Wrapping respects the printable width.

## QR or barcode problems

- QR content must not be empty. Very long payloads reduce module scale; if the resulting bitmap would
  be wider than the print head it is rejected. Shorten the content (e.g. a short URL).
- Barcodes are Code 128B only and support printable ASCII 32–126. Non-ASCII characters return a clear
  error. The scanner needs adequate contrast and quiet space; the CLI prints human-readable text
  below the bars.

## Image/office format problems

- Images: PNG, JPEG, GIF (first frame), WebP, BMP, TIFF are decoded via the `image` crate. Transparent
  pixels composite over white paper.
- SVG: rendered with resvg at the target width on a white background. Complex filters/external
  resources are not fetched. System fonts are loaded for SVG text.
- DOCX: text is extracted from `word/document.xml`. Formatting, images and headers/footers are not
  rendered. XLSX: only the first sheet is printed as a table. RTF: control words are stripped.
- `pdf_excerpt` is not supported in composition blocks; print the PDF directly or use a text block.
- Clipboard: on macOS the CLI calls `pbpaste`; on Linux it tries `wl-paste`, `xclip`, `xsel`. If none
  are installed you get a clear `Clipboard unavailable` error.

## Daemon issues

- **401 unauthorized**: send `Authorization: Bearer <token>` or `X-OpenPrint-Token`. The token is
  printed in the daemon startup banner and stored in config (`daemon.token`). Check you are using the
  same config path (`--config` / `OPENPRINT_CONFIG`).
- **429 rate_limited**: exceeded `limits.rate_limit_per_min` (default 120/min per process). Wait for
  the window to reset or raise the limit in config.
- **413**: body exceeds `limits.max_body_bytes` (default 20 MB) or a render/paper limit was exceeded.
- **Port already in use**: another daemon is running or the port is taken; choose `--port` or stop the
  other process.
- **CORS blocked in browser**: only localhost origins (and `https://` origins when
  `daemon.remote_enabled=true`) are allowed. Use `http://localhost:<port>` / `http://127.0.0.1:<port>`.
- **Webhook 401**: include the bearer token or `X-OpenPrint-Webhook-Secret`.
- **SSRF rejection**: `http://127.0.0.1`, `localhost`, private/link-local/metadata IPs, `file://`,
  credentials in URLs and non-http(s) schemes are intentionally blocked, including after redirects.
- **Retry fails after restart**: persisted jobs do not retain rendered rasters; re-submit the job.
- **Automation not firing**: check `automation.enabled=true` in config, rule `enabled`, quiet hours,
  `max_runs`, `paper_budget_mm`, and hourly rate limit. Invalid rules are skipped on load. Inspect
  `GET /v1/automations` and `/v1/automations/history`.

## MCP issues

- **Print tool returns isError with allow-print message**: enable with `--allow-print`,
  `mcp.allow_print: true`, or `OPENPRINT_MCP_ALLOW_PRINT=1`.
- **stdio server exits immediately**: check stderr; the config path or JSON-RPC line must be valid.
  Each request is one newline-delimited JSON object on stdin.
- **HTTP MCP 401**: supply `Authorization: Bearer <token>` with the token from `--token`,
  `OPENPRINT_TOKEN`, or config.
- **Daemon proxy mode fails**: verify `--daemon-url` points at a running daemon and `--token` matches.

## Exit codes (CLI)

`0` success, `1` general, `2` usage, `3` not connected/device, `4` render/input, `5` printer/job
failed, `6` permission/config required. With `--json`, errors also print
`{ "error": "...", "code": <n> }` to stdout.

## Hardware verification

No physical printer has been verified in this repository build. Emulator output is simulated and
labeled as such. Before relying on a physical unit, run diagnostics, confirm the protocol family from
a real status reply, and start with short, low-density jobs.
