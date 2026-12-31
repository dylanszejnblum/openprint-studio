# Desktop app (Tauri)

OpenPrint Studio ships as a native desktop app for Windows, macOS and Linux, built with
[Tauri 2](https://tauri.app). The app bundles the web UI and runs the OpenPrint daemon in-process so
users get native Bluetooth LE printing without installing Rust, Node.js or a separate daemon.

## Architecture

```text
OpenPrint Studio (Tauri shell)
├─ Rust process
│  ├─ openprint-daemon (Axum REST + WebSocket/SSE, loopback + bearer token)
│  ├─ printer-transport (btleplug → CoreBluetooth / WinRT / BlueZ)
│  └─ printer-core (rendering, PDF, queue, config)
└─ Webview (static Next.js export from apps/web/out)
   └─ window.__OPENPRINT_DAEMON__ = { url, token }  ← injected before page load
      → Devices uses Local daemon transport automatically
```

- **Startup.** `apps/desktop/src-tauri/src/lib.rs` loads the shared config, ensures a token exists,
  starts `openprint_daemon::run` on `127.0.0.1` (configured port `8732`, or a free port when busy; a
  compatible daemon on the port is reused), waits for the listener, then creates the main window and
  injects `window.__OPENPRINT_DAEMON__`.
- **Frontend.** `apps/web` is built with `OPENPRINT_STATIC_EXPORT=1` (`output: "export"`) into
  `apps/web/out`. `SettingsContext` detects the injected daemon and forces the `daemon` transport
  with that URL/token. The service worker is skipped inside the desktop shell.
- **Pairing.** The **Devices → Pairing walkthrough** panel scans via `GET /v1/devices`, lists nearby
  printers, connects with `POST /v1/printer/connect` using the selected device and prints a test page.
- **CORS / permissions.** The daemon allows `tauri://localhost` and `http(s)://tauri.localhost` in
  addition to localhost origins. macOS `Info.plist` adds `NSBluetoothAlwaysUsageDescription` and
  local networking permission. Linux requires BlueZ; Windows uses WinRT Bluetooth LE and may need
  the printer paired in **Settings → Bluetooth & devices** before notifications work reliably.

## Local development

```bash
pnpm install
pnpm desktop                 # tauri dev: Next dev server + native window
pnpm desktop:build           # static export + tauri build installers
```

Requirements: Node.js ≥ 20, pnpm ≥ 9, Rust ≥ 1.80, and the platform WebView toolchain:

- **macOS:** Xcode command line tools.
- **Windows:** Visual Studio Build Tools (C++ workload) and WebView2 runtime (preinstalled on
  Windows 11).
- **Linux (Debian/Ubuntu):**
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
    libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libbluetooth-dev \
    libdbus-1-dev pkg-config patchelf
  ```

The Tauri CLI lives in `apps/desktop/node_modules` and is run through pnpm scripts.

## Build outputs

`pnpm desktop:build` produces platform bundles under `apps/desktop/src-tauri/target/release/bundle/`:

| Platform | Bundles |
| --- | --- |
| Windows | NSIS installer `.exe` (and MSI when built with `--bundles msi`) |
| macOS | `.app` and `.dmg` |
| Linux | `.deb`, `.AppImage` |

## Releases (GitHub Actions)

`.github/workflows/release.yml` builds and publishes installers when a version tag is pushed:

```bash
git tag v0.1.0
git push origin v0.1.0
```

Matrix targets:

- `macos-15` (arm64) → `aarch64-apple-darwin` DMG
- `macos-15-intel` (x64) → `x86_64-apple-darwin` DMG
- `ubuntu-22.04` → `.deb` and `.AppImage`
- `windows-latest` → NSIS `.exe`

> GitHub-hosted macOS runners can occasionally stay queued and cancel before acquisition during
> capacity incidents. If only the macOS jobs fail with zero executed steps and an empty
> `runner_name`, re-run the failed jobs. The Windows and Linux assets are unaffected.

`tauri-apps/tauri-action` publishes every bundle to the GitHub Release for the tag. The workflow
uses the default `GITHUB_TOKEN` and requires no secrets. Signed/notarized macOS and Windows builds
are not configured: see the notes in the README for first-launch prompts. To add signing later,
provide the standard Tauri signing environment variables as GitHub repository secrets; do not commit
certificates or keys.

## Config and data

The desktop app shares `~/.config/openprint/config.json` (macOS/Linux) or
`%APPDATA%\openprint\config.json` (Windows), overridable with `OPENPRINT_CONFIG`. The token is
generated on first run. `jobs.json` stores job history next to the config file.

Environment variables are passed through unchanged to the embedded daemon and CLI binaries:
`OPENPRINT_CONFIG`, `OPENPRINT_TOKEN`, `OPENPRINT_DAEMON_URL`, `OPENPRINT_MCP_ALLOW_PRINT`.
