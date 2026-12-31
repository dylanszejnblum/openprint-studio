<p align="center">
  <img src="docs/openprint-banner.png" alt="OpenPrint Studio — local-first Bluetooth thermal printing" width="100%">
</p>

# OpenPrint Studio

**Local-first Bluetooth thermal printing.** Turn an inexpensive pocket thermal printer (C9, MXW01,
GT01, GB0x, MX10 and other Cat `51 78` units) into a programmable physical output device. Compose
receipts, images, PDFs, SVG, Markdown and generative art in a desktop app or browser, print from a
terminal, call a local REST API, or let an AI agent submit jobs over MCP.

No cloud service, account, telemetry or vendor app required. Everything — rendering, dithering,
protocol encoding and Bluetooth I/O — happens on your machine.

> **Hardware status.** Protocol implementations are based on community reverse-engineering. New
> firmware variants appear constantly: run **Test print**, confirm the output is upright and crisp,
> and report findings in [docs/hardware-testing.md](docs/hardware-testing.md). If a print looks
> wrong, stop before sending large jobs.

---

## Download the desktop app

Windows, macOS and Linux installers are published on the
[**Releases page**](https://github.com/dylanszejnblum/openprint-studio/releases/latest).

| Platform | Download | Notes |
| --- | --- | --- |
| **Windows 10/11 (x64)** | `*-setup.exe` | NSIS installer. WebView2 is installed automatically if missing. |
| **macOS Apple Silicon** | `*_aarch64.dmg` | Drag to Applications. Builds are unsigned — see first-launch note. |
| **macOS Intel** | `*_x64.dmg` | Same as above. |
| **Linux (x64)** | `.AppImage` or `.deb` | `chmod +x` the AppImage, or `sudo dpkg -i` the `.deb`. BlueZ required. |

**First launch on unsigned builds**

- **macOS:** right-click **OpenPrint Studio** → **Open**, or run
  `xattr -cr "/Applications/OpenPrint Studio.app"`. Allow Bluetooth when prompted.
- **Windows:** if SmartScreen appears, **More info → Run anyway**.
- **Linux:** make sure Bluetooth/BlueZ is enabled and the user can access it.

The desktop app bundles the web UI and an embedded local daemon, so it needs no separate install of
Rust, Node.js or `openprint serve`. It manages Bluetooth LE natively on all three platforms.

---

## Pair your printer in four steps

The desktop app opens on **Devices → Local daemon**, with a built-in walkthrough:

1. **Prepare** — charge the printer, load 57–58 mm paper, power it on, and **disconnect it from the
   phone app**. Most units accept only one BLE connection at a time.
2. **Scan** — click **Scan nearby** in the Pairing walkthrough. Results show name, signal strength
   and a suggested profile.
3. **Connect** — select your printer (e.g. `SC03h-0FCE`, `GT01`, `MXW01…`) and click **Connect
   selected printer**. Allow the Bluetooth permission prompt the first time.
4. **Test print** — click **Test print**. Confirm the pattern is crisp and not mirrored. If it is
   wrong, pick another model in **Printer profile** and reconnect.

Full step-by-step (desktop, web + manual daemon, and CLI):
[**docs/pairing-walkthrough.md**](docs/pairing-walkthrough.md).

### Which protocol does my printer speak?

| Clue | Profile |
| --- | --- |
| Self-test says Fun Print; name `MXW01…` / `C9…`; preamble `22 21` | `c9-mxw01` |
| Self-test says iPrint / Tiny Print; `GT01` / `GB01/02/03` / `MX05–MX11` / `MXTP…`; preamble `51 78` | `gt01`, `gb0x`, `mx10` |
| Unknown `51 78` device | `generic-cat` (conservative 20-byte writes, no RLE) |

Profiles are data, not code paths. Details: [docs/printer-profiles.md](docs/printer-profiles.md).

---

## What you can print

| Category | Web / Desktop | CLI, daemon, MCP |
| --- | --- | --- |
| Images | PNG, JPEG, WebP, BMP, TIFF, GIF (frame picker), SVG | PNG, JPEG, WebP, BMP, TIFF, GIF, SVG |
| Documents | PDF (Original, Reflow, Section, Poster), TXT, Markdown, HTML; DOCX/XLSX native only | PDF (`pdftoppm` + `lopdf`), TXT, Markdown, HTML, DOCX, RTF, XLSX |
| Spreadsheets | CSV, TSV | CSV, TSV, XLSX |
| Developer | JSON, XML/YAML/code/logs as text, terminal output | JSON, CSV, source/log text, HTML |
| Web | URL import in the image editor (browser fetch) | URL import with SSRF protection |
| Codes | QR, Code 128B | QR, Code 128B |
| Generated | 28 seeded generators, templates, sandboxed custom JS | 27 generators, seeded |
| Composer | 20 block types, drag-and-drop, undo/redo, templates | Composition JSON |

Everything goes through the same pipeline: parse → layout → render → grayscale → enhance → dither →
1-bit bitmap (384 px) → protocol frames → BLE. The emulator decodes the actual transmitted bytes, so
encoding bugs are visible without paper.

### Features

- **Desktop app (Tauri 2)** — Windows `.exe`, macOS `.dmg`, Linux `.AppImage`/`.deb`; embedded
  daemon; no browser Bluetooth chooser needed.
- **Browser app** — Next.js 15 PWA with Web Bluetooth (Chrome/Edge), offline shell, IndexedDB
  history, PDF.js, Canvas rasterizer, 7 dithering algorithms.
- **Native CLI** — `openprint` with `scan`, `connect`, `test`, `print`, `render`, `estimate`,
  `qr`, `barcode`, `random`, `serve`, `mcp`.
- **Local REST API + daemon** — Axum, bearer auth, SSE/WebSocket, OpenAPI, rate/body/paper limits,
  SSRF protection.
- **MCP server** — 20 tools so AI agents can compose and (optionally) print.
- **Automation** — schedules, intervals, file watches, webhooks, budgets, quiet hours.
- **Emulator** — byte-exact virtual printer with fault injection for development and demos.

---

## Other ways to run

### Browser (development or PWA)

Requires Node.js ≥ 20, pnpm ≥ 9, and Chrome/Edge on desktop for Web Bluetooth.

```bash
pnpm install
pnpm dev            # http://localhost:3000
```

The app starts with the **simulated emulator** connected. Switch to **Devices → Web Bluetooth**
to pair from the browser, or use **Local daemon** if you run the native daemon.

### CLI

Requires Rust ≥ 1.80.

```bash
cargo build --release -p openprint-cli
target/release/openprint --help

# No hardware needed
cargo run -q -p openprint-cli -- --emulator print "Hello, world!"
cargo run -q -p openprint-cli -- --emulator print fixtures/sample.pdf --mode reflow

# Real printer
openprint scan
openprint connect --device SC03h-0FCE     # name, id or address
openprint test
openprint print fixtures/sample.pdf --pages 1-2 --mode reflow
echo "Hello from stdin" | openprint print --stdin
```

### Daemon, REST API and MCP

```bash
cargo run -p openprint-cli -- serve --port 8732     # http://127.0.0.1:8732
cargo run -p openprint-mcp                          # MCP over stdio (--allow-print to print)
```

The daemon prints its Bearer token once at startup and saves it to the local config. Rest API:
[docs/api.md](docs/api.md). MCP: [docs/mcp.md](docs/mcp.md). OpenAPI is served at
`http://127.0.0.1:8732/openapi.json`.

### Hand the printer to the web UI from a script

```text
http://localhost:3000/?daemon=1&daemonToken=<token>&daemonUrl=http://127.0.0.1:8732#devices
```

The token is stored locally and stripped from the URL. The desktop app does this automatically.

---

## Build the desktop app from source

Requirements: Node.js ≥ 20, pnpm ≥ 9, Rust ≥ 1.80, plus platform toolchains:

- **macOS:** Xcode Command Line Tools.
- **Windows:** Visual Studio Build Tools (C++ workload); WebView2 runtime (preinstalled on Windows 11).
- **Linux (Debian/Ubuntu):**
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev \
    libbluetooth-dev libdbus-1-dev pkg-config patchelf
  ```

```bash
pnpm install
pnpm desktop            # dev: Next dev server + native Tauri window
pnpm desktop:build      # static web export + Tauri installers
```

Outputs land in `apps/desktop/src-tauri/target/release/bundle/` (`nsis` `.exe` on Windows, `.dmg` on
macOS, `.deb`/`.AppImage` on Linux). CI release builds are defined in
[`.github/workflows/release.yml`](.github/workflows/release.yml); pushing a `v*` tag publishes
installers to GitHub Releases. See [docs/desktop-app.md](docs/desktop-app.md) for the architecture.

---

## Configuration and environment variables

Config lives at `~/.config/openprint/config.json` on macOS/Linux and
`%APPDATA%\openprint\config.json` on Windows. The first run generates a daemon bearer token and
writes it with `0600` permissions on Unix. The desktop app, CLI and daemon share the same file.

All environment variables are passed through to the embedded daemon unchanged:

| Variable | Effect |
| --- | --- |
| `OPENPRINT_CONFIG` | Path to an alternative config file. |
| `OPENPRINT_TOKEN` | Daemon/MCP bearer token (daemon `--token`, MCP HTTP). |
| `OPENPRINT_DAEMON_URL` | Daemon URL for the MCP proxy mode. |
| `OPENPRINT_MCP_ALLOW_PRINT` | Set to `1` to let MCP tools submit print jobs. |

**Never commit secrets.** `.env*`, `.daemon-token`, tokens, certificates and keys are git-ignored.
GitHub Actions needs no tokens beyond the default `GITHUB_TOKEN`; add signing credentials later as
repository secrets, not files. See [SECURITY.md](SECURITY.md).

---

## Privacy and security

- **Local-first:** rendering, image processing, Bluetooth I/O, history, templates and settings stay
  on your machine. No accounts, telemetry or external uploads.
- **Daemon:** binds `127.0.0.1`; bearer token required on every `/v1/*` route; CORS limited to
  localhost and the desktop webview origins; request, page, raster, paper and rate limits; SSRF
  protection for URL imports; remote binding disabled by default.
- **Content retention:** off by default on the daemon; can be disabled in the UI to suppress stored
  rasters/thumbnails.
- **Untrusted content:** HTML is reduced to text, SVG scripts/foreignObject are stripped, custom
  generators run in a worker with network APIs disabled and a timeout.
- **Desktop:** daemon token is injected into its own webview only; no remote content is loaded.

Details: [docs/security.md](docs/security.md).

---

## Repository layout

```text
apps/
  web/                 OpenPrint Studio (Next.js 15, PWA; static export for desktop)
  desktop/             Tauri 2 shell + embedded daemon (Rust + platform bundles)
  cli/                 openprint CLI (Rust)
  daemon/              local Axum daemon + REST API
  mcp/                 MCP server (stdio + HTTP)
packages/
  protocol/            CRC-8, frames, profiles, job encoders, estimates
  raster/              grayscale, enhancement, 7 dithering algorithms, 4-bit gray
  bluetooth/           transports (Web Bluetooth, emulator), client, queue
  documents/           detection, text/markdown/HTML, QR, Code128, composition
  generators/          28 deterministic procedural generators
  templates/           40 templates, strict import validation
  ui/                  shared React primitives and design tokens
crates/
  printer-protocol/    Rust protocol + profiles + job encoding
  printer-raster/      Rust raster/dithering pipeline
  printer-transport/   BLE (btleplug), emulator, mock transports
  printer-core/        rendering, PDF, generators, templates, queue, config, service, automation
fixtures/              sample PDF, image, SVG, Markdown, HTML, JSON, CSV, text
tests/e2e/             Playwright browser tests
docs/                  guides, protocol research, API/MCP/security reference
```

---

## Development and tests

```bash
pnpm install
pnpm typecheck                              # TS packages + web
pnpm test                                   # Vitest package tests
pnpm --filter @openprint/web build          # production web build
pnpm --filter @openprint/web build:desktop  # static export embedded in Tauri
pnpm desktop:build                          # desktop installers
cargo test --workspace                      # Rust crates + CLI/daemon/MCP tests
cargo check -p openprint-desktop            # Tauri crate check
cargo build --release -p openprint-cli
```

Hardware verification is documented in [docs/hardware-testing.md](docs/hardware-testing.md). Never
mark a unit verified without printing and inspecting paper.

## Contributing and releases

Work happens on short-lived branches (`feature/*`, `fix/*`, `chore/*`) cut from `develop`; each
branch opens a PR back into `develop`. `main` only receives release PRs from `develop`, and pushing
a `vX.Y.Z` tag on `main` runs `.github/workflows/release.yml` to publish installers for macOS,
Linux and Windows. CI runs on `main`, `develop` and every PR, including a Windows job that compiles
and tests the WinRT BLE transport and desktop shell. See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Documentation

- [Desktop app (Tauri)](docs/desktop-app.md)
- [Pairing walkthrough](docs/pairing-walkthrough.md)
- [Installation & local development](docs/installation.md)
- [Architecture](docs/architecture.md)
- [Web application guide](docs/web-app.md)
- [Protocol findings & hardware research](docs/protocol-findings.md)
- [Hardware identification and testing](docs/hardware-testing.md)
- [Printer profiles](docs/printer-profiles.md)
- [CLI reference](docs/cli.md)
- [REST API](docs/api.md)
- [MCP server](docs/mcp.md)
- [Remote printing](docs/remote-printing.md)
- [Automation](docs/automation.md)
- [Custom generators](docs/custom-generators.md)
- [Template development](docs/template-development.md)
- [Adding printer drivers](docs/adding-drivers.md)
- [Security considerations](docs/security.md)
- [Troubleshooting](docs/troubleshooting.md)

---

## Credits and license

MIT licensed — see [LICENSE](LICENSE). Protocol knowledge builds on community work:

- NaitLee/Cat-Printer (GPL-3.0) — commands, models, framing facts (no code copied).
- thiagokokada/MeowPrinter and at-point-of-sale/MeowPrinterEncoder (MIT) — protocol summary, RLE.
- rbaron's cat printer write-up — CRC-8 and framing.
- clementvp/mxw01-thermal-printer, veli-ozturk/mxw01-sticker-printer, MaikelChan/CatPrinterBLE —
  MXW01 command sequence and status fields.
- lisp3r/bluetooth-thermal-printer and parzivail's X6h documentation — GATT layout and captures.

Bundled/embedded assets: `font8x8` (Public Domain), `qrcode-generator` (MIT), `pdfjs-dist`
(Apache-2.0), Code 128 symbol table from JsBarcode (MIT), Lucide icons (ISC). No vendor artwork or
firmware is bundled.

OpenPrint is not affiliated with, endorsed by, or supported by any printer manufacturer or by the
iPrint / Fun Print / Tiny Print applications.
