# Changelog

All notable changes to OpenPrint Studio are documented in this file.

## [0.2.0] - 2026-12-31

### Fixed

- **Printer profile auto-detection** — connecting to a BLE printer now resolves its profile from the
  advertised device name/services (falling back to `generic-cat` for unknown `51 78` units) instead
  of keeping the configured default. Explicit UI/API profiles and CLI `--profile` still take
  precedence. Fixes wrong-protocol jobs on fresh installs, including Windows.
- **Windows Bluetooth LE connections**:
  - `connect()` scans continuously for up to 8 seconds for the selected device (name, id or
    Bluetooth address) or a supported printer instead of one 2-second snapshot.
  - Retries the BLE connection, GATT service discovery and notification subscription — Windows
    often fails the first GATT connection after a scan.
  - Picks write-without-response vs write-with-response from the characteristic properties instead
    of always using write-without-response.
  - Opens the notification stream before subscribing so early status frames are not dropped, and
    disconnects the peripheral cleanly when an attempt fails.
  - Error messages and the pairing walkthrough include Windows pairing and Bluetooth permission
    guidance.
- **BLE scans** — daemon `GET /v1/devices` accepts `timeout_ms` (500–15000, default 6000); the UI
  scan button uses 8 seconds; the CLI `scan` default is 6 seconds.
- **Web Bluetooth** — writes select the mode from characteristic properties (Chrome exposes both
  methods and rejects the unsupported one); the device-name suggested profile (including
  `generic-cat`) is applied automatically unless the profile was chosen manually.

### Changed

- CI runs on `main`, `develop` and every PR, including a Windows job that compiles and tests the
  WinRT BLE transport and desktop shell, plus a Tauri desktop crate check on Linux.
- The release workflow verifies synchronized version fields and that the pushed tag matches the app
  version before building installers.
- Added [CONTRIBUTING.md](CONTRIBUTING.md) documenting the `develop` → release PR → `main` → tag
  workflow.

## [0.1.0] - 2026-12-24

- Initial release: OpenPrint Studio desktop app, web UI, CLI, local daemon, MCP server, emulator,
  and Windows/macOS/Linux installers.
