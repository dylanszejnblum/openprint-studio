# OpenPrint daemon API

The daemon (`openprint-daemon`, or `openprint serve`) exposes a local HTTP API built with Axum 0.8.
It binds **127.0.0.1:8732** by default. Results printed through the emulator are simulated.

## Starting

```sh
openprint-daemon --port 8732 --config ~/.config/openprint/config.json
openprint-daemon --emulator          # simulated virtual printer, auto-connected
openprint serve --port 8732 --emulator
```

Provide a bearer token at startup (`--token`), in `config.json` (`daemon.token`), or let the daemon
generate a 32-hex-character token and save it to the config file with mode `0600`. The startup banner
prints the URL and token for the local user.

Remote binding: the daemon binds loopback unless **both** `--remote` and `daemon.remote_enabled=true`
in config are set; then it binds `daemon.remote_bind` (default `0.0.0.0`). Use HTTPS/a trusted
tunnel when exposing it.

## Authentication

Every route except `GET /health` and `GET /openapi.json` requires one of:

- `Authorization: Bearer <token>`
- `X-OpenPrint-Token: <token>`
- `X-OpenPrint-Webhook-Secret: <token>` (intended for `/v1/webhooks/{id}`)

Comparison is constant-time. Missing/invalid credentials return `401` with
`{"error":"unauthorized","message":"..."}`.

## Limits, rate limiting, CORS

- **Body size**: requests are capped by `limits.max_body_bytes` (default 20 MB). Oversized requests get `413`.
- **Page/raster/paper limits**: `limits.max_pages` (50), `limits.max_rows` (4000), `limits.max_paper_mm`
  (3000). Exceeding them returns `413` with `error: "limit_exceeded"`.
- **Rate limit**: `limits.rate_limit_per_min` (default 120) requests per minute per daemon process;
  excess returns `429` with `error: "rate_limited"`.
- **CORS**: allowed origins are `http://localhost[:port]`, `http://127.0.0.1[:port]`,
  `https://localhost[:port]`, plus `https://*` origins when `daemon.remote_enabled=true`. Methods
  `GET, POST, DELETE, OPTIONS`; allowed headers `Authorization`, `Content-Type`,
  `X-OpenPrint-Token`, `X-OpenPrint-Webhook-Secret`. Other origins receive no CORS allow header.
- **Content retention**: when `retain_content=false` (default), `PrintJob.content` is dropped.

## Error format

```json
{ "error": "ssrf_blocked", "message": "Refusing to fetch private or local address 127.0.0.1" }
```

Common status codes: `400` validation/SSRF/bad input, `401` unauthorized, `404` not found,
`409` printer not connected / transport conflict / cannot cancel, `413` payload or limit exceeded,
`429` rate limited, `500` internal, `502` upstream network error.

## Routes

Auth is required for all `/v1/*` routes.

### Health and docs

| Method | Path | Response |
| --- | --- | --- |
| GET | `/health` | `{ status: "ok", service: "openprint-daemon", version, emulator }` (no auth) |
| GET | `/openapi.json` | OpenAPI 3.0.3 document covering all routes, auth schemes and schemas (no auth) |

### Devices and printer

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/v1/devices?timeout_ms=6000` | — | `{ devices: [DeviceInfo] }` (BLE scan + emulator pseudo-device; `timeout_ms` optional, 500–15000, default 6000) |
| GET | `/v1/printer/status` | — | `{ connected, simulated, device_name, profile_id, protocol, status, queue_length, active_job, bytes_transmitted, recent_jobs, paused, transport }` |
| GET | `/v1/printer/info` | — | `{ device_name, profile, protocol, firmware, capabilities, simulated, connected, notes }` |
| POST | `/v1/printer/connect` | `{ device?, profile?, emulator? }` | `{ connected: true, device }` |
| POST | `/v1/printer/disconnect` | — | `{ connected: false }` |
| POST | `/v1/printer/feed` | `{ lines?: 5 }` | Feed result JSON |
| POST | `/v1/printer/test` | — | `202 { job }` |

`emulator: true` is only accepted when the daemon was started with `--emulator` or
`config.emulator=true`. Setting `profile` validates and persists the profile id.

### Print submissions (202 Accepted with `{ job }`)

All print endpoints take an optional `options` object matching `RenderOptions`:

```json
{
  "width_px": 384,
  "dither": { "algorithm": "atkinson", "threshold": 128, "intensity": 1.0, "serpentine": true },
  "threshold": null, "invert": false, "contrast": 1.0, "brightness": 0.0,
  "gamma": 1.0, "exposure": 0.0, "sharpness": 0.0, "auto_contrast": false, "trim": false,
  "max_rows": null, "paper_budget_mm": null
}
```

Dither algorithms: `threshold`, `adaptive`, `bayer`, `floyd-steinberg`, `atkinson`,
`jarvis-judice-ninke`, `stucki`.

| Method | Path | Body |
| --- | --- | --- |
| POST | `/v1/print/text` | `{ text, options? }` |
| POST | `/v1/print/markdown` | `{ markdown }` or `{ text }`, `options?` |
| POST | `/v1/print/html` | `{ html }` (reader mode), `options?` |
| POST | `/v1/print/svg` | `{ svg }`, `options?` |
| POST | `/v1/print/image` | multipart `file` + option fields, or JSON `{ filename, data_base64, options? }` |
| POST | `/v1/print/pdf` | multipart `file` (+ `pages`, `mode`, `rotate`, `rotate_deg`, `zoom`, `whitespace_removal`, `page_numbers`, `separators`, option fields) or JSON `{ filename, data_base64, pages?, mode?, ... }` |
| POST | `/v1/print/file` | multipart `file` (+ `format`) or JSON `{ filename, data_base64, format?, options? }`; type detected from name and magic bytes |
| POST | `/v1/print/url` | `{ url, mode?: "reader", options? }` (SSRF-protected) |
| POST | `/v1/print/qr` | `{ text, options? }` |
| POST | `/v1/print/barcode` | `{ text, options? }` (Code 128B ASCII) |
| POST | `/v1/print/random` | `{ type?, seed?, width?, height?, complexity?, density?, style?, count?, options? }` |
| POST | `/v1/print/composition` | `{ blocks, options? }` |

Multipart option fields: `dither`/`algorithm`, `threshold`, `intensity`, `invert`, `contrast`,
`brightness`, `gamma`, `exposure`, `sharpness`, `auto_contrast`, `trim`, `width`, `pages`, `mode`,
`rotate`/`rotate_deg`, `zoom`, `whitespace_removal`, `page_numbers`, `separators`, `format`.

PDF modes: `original` (renders pages via `pdftoppm -r 150 -gray -png`, scaled to width), `reflow`
(`lopdf` text extraction rendered as text), `poster` (splits rendered pages into 512-row tiles),
`section` (selected pages). Page selection syntax: `1-3,5`, `all`, or omitted. Password-protected
PDFs return `400` with `error: "password_required"`. Missing `pdftoppm` in original mode returns
`500` with `error: "pdftoppm_missing"`.

### Render, preview and estimate

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/v1/render` | `{ content_type?, data?, data_base64?, filename?, text?, markdown?, html?, svg?, url?, qr?, barcode?, blocks?, template_id?, params?, pages?, mode?, options? }` | `{ job_id, png_base64, width_px, height_px, text_preview, metadata, meta }` (render only, no transmission) |
| POST | `/v1/preview` | same JSON shape | `image/png` bytes by default; JSON `{ png_base64, width_px, height_px, text_preview, meta }` when `Accept: application/json` or `?format=json` |
| POST | `/v1/estimate` | same JSON shape | Flattened `PaperEstimate` + `job_metadata`, `profile_id`, `protocol`, `height_px`, `estimated_ms`, `data_bytes`, `warnings` |

`content_type` with `data` (plain) supports `text`, `markdown`, `html`, `svg`, `qr`, `barcode`; binary
types use `data_base64`.

### Jobs

| Method | Path | Response |
| --- | --- | --- |
| GET | `/v1/jobs` | `{ jobs: [PrintJob] }` |
| GET | `/v1/jobs/{id}` | `{ job }` |
| DELETE | `/v1/jobs/{id}` | `{ job }` cancelled (409 if already terminal) |
| POST | `/v1/jobs/{id}/retry` | `{ job }` reset to pending and re-transmitted |
| POST | `/v1/jobs/{id}/duplicate` | `{ job }` new pending copy |
| POST | `/v1/jobs/cancel-all` | `{ cancelled: <count> }` |
| POST | `/v1/queue/pause` | `{ paused: true }` |
| POST | `/v1/queue/resume` | `{ paused: false }` |

`PrintJob`:

```json
{
  "id": "uuid", "created_at": "RFC3339", "content_type": "text", "source": "...",
  "printer_id": "c9-mxw01", "status": "completed", "progress": 1.0,
  "bytes_transmitted": 8487, "total_bytes": 8487, "error": null,
  "metadata": { "raster_width": 384, "raster_height": 176, "padded_rows": 176, "feed_rows": 0,
                "paper_width_mm": 48.05, "paper_length_mm": 22.02, "black_pixels": 9060,
                "black_percent": 13.41, "warnings": [] },
  "content": null,
  "result": { "physical_confirmation": true, "profile_id": "c9-mxw01", "protocol": "mxw01",
              "total_bytes": 8487, "data_bytes": 8448, "estimated_ms": 7302,
              "simulated": true, "warnings": [] }
}
```

Job statuses: `pending`, `rendering`, `ready`, `transmitting`, `transmitted`, `completed`, `failed`,
`cancelled`. `transmitted` is used for CAT printers (no completion ACK → `physical_confirmation: false`);
`completed` is used for MXW01 after the `AA` completion frame (`physical_confirmation: true`).

Notes:
- `retry` works for jobs whose rendered raster is retained in the running process. After a daemon
  restart, re-submit the job.
- Queue persistence: the daemon stores jobs in `jobs.json` next to the config file. Persisted jobs do
  not retain rasters, so retrying a pre-restart job returns a clear error.
- `content` is only populated when `retain_content=true`.

### Events: SSE and WebSocket

- `GET /v1/events` — `text/event-stream` of `ServiceEvent` JSON (`event: service`). Events:
  `job_update` (`{ job }`), `printer_status` (`{ status }`), `log` (`{ level, message }`),
  `automation` (`{ rule_id, action, detail }`).
- `GET /v1/ws` — WebSocket that forwards the same events as text frames. Send `ping` to receive
  `{"type":"pong"}`; WebSocket pings are answered with pong frames.

### Automations and webhooks

| Method | Path | Response |
| --- | --- | --- |
| GET | `/v1/automations` | `{ enabled, rules: [{...rule, runs, paper_used_mm}], history_count, approval_note }` |
| POST | `/v1/automations/{id}/trigger` | Run record JSON (manual trigger; bypasses quiet hours) |
| POST | `/v1/webhooks/{id}` | Run record JSON (`id` matches `trigger.id` or rule id) |
| GET | `/v1/automations/history` | `{ history: [RunRecord] }` |

When `automation.enabled=true`, the daemon polls schedule/interval rules and watched files once per
second in a background task. Automation is disabled by default. See [automation.md](automation.md).

## `DeviceInfo`

```json
{ "id": "emulator", "name": "OpenPrint Emulator (simulated)", "rssi": null,
  "service_uuids": ["0000ae30-0000-1000-8000-00805f9b34fb", "..."], "simulated": true }
```

## Limitations

- Remote approval is not implemented as a print gate; `request_approval` automation actions are
  recorded only.
- Physical BLE hardware is not verified in this build.
