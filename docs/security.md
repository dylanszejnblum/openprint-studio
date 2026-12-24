# Security

OpenPrint is local-first: the daemon binds loopback by default, requires bearer auth for API access,
and never sends content to a remote service on its own. URL fetching is user-initiated and protected
against SSRF.

## Local-first defaults

- Daemon listen address: `127.0.0.1:8732`. Binding to `0.0.0.0`/`::` or using `--remote` requires
  both the flag and `daemon.remote_enabled=true` in config.
- Config and generated token: `~/.config/openprint/config.json` (override with `OPENPRINT_CONFIG` or
  `--config`). On Unix the file is written with mode `0600` using atomic temp-file + rename.
- The bearer token is generated as 32 hex characters (16 random bytes) if empty. It is never logged
  except in the explicit daemon `serve` startup banner for the local user. CLI/daemon JSON output and
  job records do not include the token.
- Content is **not retained** by default: `retain_content=false` drops `PrintJob.content`. Job
  metadata (dimensions, byte counts, paper usage) is retained for queue history.
- Telemetry is never sent anywhere. The daemon has no analytics/update calls.

## Authentication and CORS

- API auth: `Authorization: Bearer <token>`, `X-OpenPrint-Token`, or (for webhooks)
  `X-OpenPrint-Webhook-Secret`. Token comparison uses constant-time equality (`subtle`).
- `/health` and `/openapi.json` are intentionally public and contain no secrets.
- CORS allows only `http://localhost[:port]`, `http://127.0.0.1[:port]`, `https://localhost[:port]`,
  the desktop webview origins (`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`),
  and (only when `daemon.remote_enabled=true`) `https://` origins. Preflight requests are handled by
  CorsLayer; disallowed origins receive no allow headers.
- Remote binding warning: run behind HTTPS (reverse proxy or trusted tunnel) and treat the token as a
  credential. There is no user account system.

## Rate limiting and resource limits

- Per-process fixed-window rate limiter (`limits.rate_limit_per_min`, default 120/min) returns
  `429 rate_limited`.
- Request body cap: `limits.max_body_bytes` (default 20 MB) → `413`.
- Raster row cap: `limits.max_rows` (default 4000). PDF page cap: `limits.max_pages` (default 50).
  Paper cap: `limits.max_paper_mm` (default 3000 mm). Exceeding limits returns `413 limit_exceeded`
  before transmission.
- PDF original/poster/section rendering limits page count and combined raster height; reflow text is
  rendered through the same row cap.
- Composition blocks are capped (500 blocks in core; imports 200 blocks / 1 MB template JSON).
- QR codes check the row limit; barcodes restrict content to printable ASCII.

## SSRF protection for URL printing

`POST /v1/print/url`, `openprint print https://...`, `render_url` and the MCP `print_url` tool all go
through `validate_url_for_fetch` / `fetch_url_bytes`:

- Only `http` and `https` schemes are allowed (`file://`, `ftp://`, etc. rejected with
  `ssrf_blocked`).
- URLs with embedded credentials (`user:pass@host`) are rejected.
- `localhost`, `*.localhost` and any hostname resolving to a blocked IP are rejected.
- Blocked IP ranges: IPv4 private (10/8, 172.16/12, 192.168/16), loopback, link-local (including
  cloud metadata `169.254.169.254`), broadcast, documentation, unspecified, multicast, CGNAT
  (100.64/10), 0/8, 192.0.0/24, 198.18/15, 240/4; IPv6 loopback, unspecified, unique-local
  (fc00::/7), link-local (fe80::/10), multicast, documentation (2001:db8::/32), and IPv4-mapped
  addresses are checked against the IPv4 rules.
- Redirects are disabled in reqwest and followed manually: at most 3 redirects, each `Location`
  resolved and re-validated through the same checks.
- Timeout: 10 seconds; response body capped at 5 MB.
- HTML is stripped to reader text (scripts/styles dropped) before rendering; non-HTML content is
  type-detected with the same limits as local files.

Residual risk: DNS resolution is validated before the request, and reqwest resolves again when
connecting (DNS rebinding is theoretically possible on an attacker-controlled DNS server). The
daemon should not be exposed to untrusted networks without an additional egress policy.

## Renderer input handling

- Images/PDF/DOCX/XLSX/SVG are parsed by Rust crates (`image`, `lopdf`, `zip`/`quick-xml`,
  `calamine`, `resvg`/`usvg`). SVG system fonts are loaded for text; no remote resources are fetched.
- DOCX/XLSX use in-memory archives with caps (sheet rows limited to 1000 in output).
- Password-protected PDFs return a clear `password_required` error; no password guessing.
- Text is rendered with font8x8: control characters are stripped, non-ASCII replaced with `?`.
- Temp files for `pdftoppm` are created in a private temp directory and removed when done.

## Transport and device safety

- BLE writes use the profile's conservative chunk size (default 20 bytes = ATT MTU 23 minus 3) and
  delay. The profile's energy/speed values are documented reference values; OpenPrint never sweeps
  energy/speed on unknown hardware.
- The emulator is always labeled simulated (`simulated: true`, `[SIMULATED]` in CLI output, status
  and result JSON). Emulator output is never presented as a physical print.
- CAT printers have no completion ACK; jobs end as `transmitted` with
  `physical_confirmation: false`. MXW01 completion is inferred from the `AA` frame
  (`physical_confirmation: true`). Hardware behavior has not been verified on a real unit in this
  build.

## Automation safety

- Automation is disabled unless `automation.enabled=true`.
- `request_approval` is record-only; no remote approval gate is implemented in this build.
- File/path actions are configured locally; the HTTP API cannot create or modify rules.
- Webhooks require bearer auth or `X-OpenPrint-Webhook-Secret`.
- Quiet hours, paper budgets, hourly rate limits and max runs are enforced before execution and
  recorded in history.

## MCP permissions

- Print tools are blocked unless `--allow-print`, `mcp.allow_print=true`, or
  `OPENPRINT_MCP_ALLOW_PRINT=1` is set.
- HTTP MCP (`--http`) requires bearer auth and still enforces allow-print gating.
- Render/estimate/status/list/cancel tools remain available without allow-print.
