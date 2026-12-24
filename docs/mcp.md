# OpenPrint MCP server

`openprint-mcp` (or `openprint mcp`) exposes OpenPrint as a Model Context Protocol server with
JSON-RPC 2.0. It runs over **stdio** by default (newline-delimited JSON) and optionally over
**HTTP** (`--http <port>`).

## Starting

```sh
# stdio (default)
openprint-mcp --config ~/.config/openprint/config.json --emulator --allow-print

# via the CLI
openprint mcp --emulator --allow-print

# HTTP transport on 127.0.0.1:8790
openprint-mcp --emulator --allow-print --http 8790

# proxy to a running daemon instead of using the in-process service
openprint-mcp --daemon-url http://127.0.0.1:8732 --token <token> --allow-print
```

## Protocol

Supported JSON-RPC methods:

- `initialize` → `{ protocolVersion: "2024-11-05", serverInfo: { name: "openprint", version }, capabilities: { tools: {} }, instructions }`
- `notifications/initialized` → no response
- `ping` → `{}`
- `tools/list` → `{ tools: [{ name, description, inputSchema }] }`
- `tools/call` with `params: { name, arguments }` → `{ content: [{ type: "text", text }], isError? }`

Results from tools are JSON serialized inside `content[0].text` (pretty-printed). Errors set
`isError: true` and put an explanatory message in the text content. Unknown methods return JSON-RPC
error `-32601`; parse errors return `-32700` with `id: null`. Notifications (no `id` or
`notifications/*`) never receive a response.

## Tools (20)

| Tool | Args | Notes |
| --- | --- | --- |
| `discover_printers` | — | BLE scan + emulator pseudo-device |
| `connect_printer` | `device?`, `profile?` | Connects and persists device/profile when non-simulated |
| `printer_status` | — | Connection, status, queue and recent jobs |
| `printer_info` | — | Profile, protocol, capabilities, simulation note |
| `print_text` | `text`, `options?` | Print tool |
| `print_image` | `data_base64` or `path`, `filename?`, `options?` | Print tool |
| `print_pdf` | `data_base64` or `path`, `pages?`, `mode?`, `rotate_deg?`, `zoom?`, `whitespace_removal?`, `page_numbers?`, `separators?`, `options?` | Print tool; modes original/reflow/poster/section |
| `print_file` | `data_base64` or `path`, `filename?`, `format?`, `options?` | Print tool; detects type |
| `print_markdown` | `markdown` or `text`, `options?` | Print tool |
| `print_html` | `html`, `options?` | Print tool (reader mode) |
| `print_svg` | `svg`, `options?` | Print tool (resvg) |
| `print_url` | `url`, `mode?`, `options?` | Print tool (SSRF-protected, reader mode for HTML) |
| `print_qr` | `text`, `options?` | Print tool |
| `print_barcode` | `text`, `options?` | Print tool (Code 128B ASCII only) |
| `print_random` | `type?`, `seed?`, `width?`, `height?`, `complexity?`, `density?`, `style?`, `count?`, `options?` | Print tool; deterministic for seed |
| `print_composition` | `blocks`, `options?` | Print tool |
| `render_preview` | content fields (`text`, `markdown`, `html`, `svg`, `url`, `qr`, `barcode`, `blocks`, `template_id`+`params`, `path`, `data_base64`+`filename`, `content_type`+`data`), `options?` | Returns `{ png_base64, width_px, height_px, text_preview, meta }` |
| `estimate_paper` | same content fields as `render_preview` | Returns paper estimate JSON |
| `list_print_jobs` | — | `{ jobs: [...] }` |
| `cancel_print_job` | `job_id` | Cancels a queued/active job |

`options` is the `RenderOptions` object (`width_px`, `dither`, `threshold`, `invert`, `contrast`,
`brightness`, `gamma`, `exposure`, `sharpness`, `auto_contrast`, `trim`, `max_rows`).

## Permission gating (allow-print)

Print tools (`print_*`) are disabled unless at least one of these is true:

- `--allow-print` CLI flag
- `mcp.allow_print: true` in config
- `OPENPRINT_MCP_ALLOW_PRINT=1` (or `true`) environment variable

When disabled, print tool calls return `isError: true` with an explanation of how to enable them.
Non-printing tools — `render_preview`, `estimate_paper`, `list_print_jobs`, `cancel_print_job`,
`printer_status`, `printer_info`, `discover_printers`, `connect_printer` — remain available.

## Backend modes

- **In-process (default)**: uses `PrinterService` with the config file. `--emulator` or
  `config.emulator=true` connects the simulated emulator; otherwise BLE is used (not hardware-verified).
- **Daemon proxy** (`--daemon-url` or `OPENPRINT_DAEMON_URL`): delegates tool calls to the daemon REST
  API using bearer auth from `--token`, `OPENPRINT_TOKEN`, or config `daemon.token`.

## HTTP transport

`--http <port>` binds `127.0.0.1:<port>` and accepts `POST /mcp` with a JSON-RPC body. It requires
bearer auth (`Authorization: Bearer <token>` or `X-OpenPrint-Token`, token from `--token`,
`OPENPRINT_TOKEN`, or config). Notifications return `202 Accepted`; requests return `200` with the
JSON-RPC response. Print tools remain subject to the allow-print gating above.

## Test coverage

Integration tests verify `initialize`, `notifications/initialized`, `ping`, `tools/list` containing
all 20 tools, `render_preview` returning a base64 PNG, `estimate_paper`, allow-print gating, and
`print_text` with `--allow-print` + emulator creating and completing a job. A stdio test spawns the
binary and checks newline-delimited JSON framing.

## Limitations

- Text rendering is ASCII-only (font8x8); non-ASCII is replaced with `?`.
- Print tools do not wait for physical completion; they return a job (or `{ job }` proxy response).
- Daemon proxy mode for binary inputs reads `path` locally and sends `data_base64` to the daemon.
- Physical BLE hardware is not verified; emulator results are simulated.
