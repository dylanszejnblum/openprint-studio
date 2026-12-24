# Security policy

## Reporting a vulnerability

Please open a private security advisory on GitHub
(`Security → Report a vulnerability`) rather than a public issue. Include the affected version,
platform, reproduction steps and impact.

## Security model

- **Local only by default.** The daemon binds `127.0.0.1` and requires a bearer token on every
  `/v1/*` route. Remote binding requires both `--remote` and `daemon.remote_enabled=true`, and is
  off by default.
- **Tokens are generated at runtime.** The daemon token lives in the local config file
  (`~/.config/openprint/config.json` on macOS/Linux, `%APPDATA%\openprint\config.json` on Windows,
  or `OPENPRINT_CONFIG`). It is never baked into the repository or release artifacts.
- **Desktop app.** OpenPrint Studio starts the embedded daemon on loopback with the local token and
  injects it into its own webview only. CORS permits `localhost`, `127.0.0.1` and the Tauri webview
  origins; other origins get no allow header.
- **No secrets in git.** `.env*`, `.daemon-token`, keys and certificates are ignored. Do not commit
  bearer tokens, signing keys or notarization credentials. Use GitHub repository secrets for CI
  signing configuration.
- **Untrusted input.** URL imports are SSRF-filtered, HTML is reduced to text, SVG scripts and
  foreign objects are stripped, and custom generators run in a sandboxed worker with a timeout.

See [docs/security.md](docs/security.md) for details.
