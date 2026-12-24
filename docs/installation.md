# Installation and local development

## Desktop app (recommended for end users)

Download the installer for your platform from
[GitHub Releases](https://github.com/dylanszejnblum/openprint-studio/releases/latest):

| Platform | Installer |
| --- | --- |
| Windows 10/11 (x64) | `*-setup.exe` |
| macOS (Apple Silicon / Intel) | `*_aarch64.dmg` / `*_x64.dmg` |
| Linux (x64) | `.AppImage` or `.deb` |

The desktop app bundles the web UI and the local daemon. Pair your printer from **Devices → Local
daemon → Pairing walkthrough** (see [pairing-walkthrough.md](pairing-walkthrough.md)). Build
instructions and architecture are in [desktop-app.md](desktop-app.md).

## Requirements

| Component | Requirement |
|---|---|
| Web app | Node.js ≥ 20, pnpm ≥ 9, Chrome or Edge on desktop for Web Bluetooth |
| Native CLI / daemon / MCP | Rust ≥ 1.80 (edition 2021), Cargo |
| PDF in Rust | `pdftoppm` (poppler) for original-layout rasterization; `lopdf` text extraction is built in |
| Physical printing | Bluetooth LE adapter; printer powered on and not connected to a phone app |

macOS Apple Silicon is the primary development environment. Linux uses BlueZ through `btleplug`.

## Install dependencies

```bash
git clone <your-fork> openprint && cd openprint
pnpm install
```

The pnpm workspace contains `apps/web`, `packages/*` and `tests/e2e`. If pnpm reports an outdated
lockfile in CI mode, run `pnpm install --no-frozen-lockfile`.

## Run the web app (development)

```bash
pnpm dev            # http://localhost:3000
```

- `http://localhost` is a secure context, so Web Bluetooth works without HTTPS.
- The virtual printer emulator connects automatically on load. It is always labeled **Simulated**.
- A local storage draft of the Studio composition is saved automatically; reset it from Settings or
  DevTools if you need a clean start.

### Production build + PWA

```bash
pnpm --filter @openprint/web build
pnpm --filter @openprint/web start       # http://localhost:3000
```

The service worker (`apps/web/public/sw.js`) registers only in production builds. It pre-caches the
app shell and runtime-caches same-origin GET requests so the app reopens offline. Web Bluetooth still
needs a live browser Bluetooth stack; the emulator, editor, PDF/image processing and generators work
offline.

## Run the Rust workspace

```bash
cargo build --workspace
cargo test --workspace
```

Binaries (debug build):

```bash
cargo run -p openprint-cli -- --help
cargo run -p openprint-daemon --
cargo run -p openprint-mcp
```

Release binary for shell use:

```bash
cargo build --release -p openprint-cli
install -m 755 target/release/openprint /usr/local/bin/openprint
openprint --help
```

The CLI stores persistent configuration at `~/.config/openprint/config.json` on macOS/Linux
(`%APPDATA%\openprint\config.json` on Windows). Override with `OPENPRINT_CONFIG` or `--config`. The
daemon and desktop app use the same file, including the generated Bearer token.

## macOS Bluetooth permissions

The first time a native process (`openprint`, `openprint-daemon`, `openprint-mcp`) scans or connects:

1. macOS shows a Bluetooth permission prompt for Terminal / iTerm / the binary. Allow it.
2. If no prompt appears, open **System Settings → Privacy & Security → Bluetooth** and enable the
   terminal application used to launch the command.
3. For the browser, Chrome/Edge asks for Bluetooth permission per site. Allow it for `localhost` or
   the site origin. Web Bluetooth requires the tab to be focused for the device chooser.

Chrome flags are not needed on current desktop Chrome/Edge. Safari does not support Web Bluetooth.

## Printer pairing

For the desktop app / daemon walkthrough with device scanning and a first test print, see
[pairing-walkthrough.md](pairing-walkthrough.md). Quick steps:

1. Charge the printer, power it on (long-press power).
2. **Disconnect it from the phone app** (iPrint / Fun Print / Tiny Print). Most units advertise and
   accept only one connection at a time.
3. Keep the printer within ~1 m while identifying the protocol.
4. Browser: **Devices → Web Bluetooth → Connect printer** → choose the device in the browser chooser.
5. CLI: `openprint scan`, then `openprint connect --device <name-or-id>`.
6. Pairing/bonding is not required by the documented protocols. If macOS has an old stale pairing
   with the same MAC, remove it in System Settings → Bluetooth and reconnect.
7. Run a **Test print** only after confirming the profile. The test pattern includes alignment bars,
   a checkerboard, 1 px lines and solid fills so smearing, mirroring or wrong bit order are visible.

## Browser compatibility

| Browser | Web Bluetooth | Web app otherwise |
|---|---|---|
| Chrome / Edge desktop (macOS, Windows, Linux) | Yes (https or localhost) | Full |
| Chromium-based desktop | Usually | Full |
| Safari (macOS / iOS) | No | Editor, preview, emulator; use print-to-PDF or the local daemon/CLI for hardware |
| Firefox | No | Editor, preview, emulator |
| Mobile Chrome (Android) | Limited/device-dependent | Editor, preview, emulator; local daemon preferred |

When Web Bluetooth is unavailable the app explains why and keeps every non-Bluetooth feature working.
The optional local daemon (`docs/api.md`) provides hardware access for browsers that cannot use Web
Bluetooth.

## Offline behavior

After one successful production load, the service worker caches `/`, hashed JS/CSS chunks, icons,
the manifest and the PDF.js worker. Subsequent navigations fall back to the cached shell. Everything
except external URL fetching and live Bluetooth hardware works offline. Print history and custom
templates live in IndexedDB; settings and the Studio draft live in `localStorage`.

## Resetting local data

- **In-app:** Settings → Privacy & local data → clear history & stored content, or reset all local
  data.
- **Manual:** DevTools → Application → Storage → Clear site data (web), or delete
  `~/.config/openprint` (native).
