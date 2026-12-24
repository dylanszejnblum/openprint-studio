# Architecture

OpenPrint keeps a strict boundary between ingestion, rendering, rasterization, protocol encoding,
transport and UI. The same contracts exist in TypeScript (browser) and Rust (native/CLI/daemon/MCP).

```text
┌───────────────────────── inputs ──────────────────────────┐
│ files · clipboard · camera · URL · PDF · templates ·      │
│ generators · composition blocks · custom generator JS      │
└────────────────────────────┬──────────────────────────────┘
                             ▼
                 content detection + parsing
        (PDF.js in browser; pdftoppm/lopdf/zip/calamine in Rust)
                             ▼
                layout & composition (width 384 px)
        browser: Canvas typography      rust: font8x8 bitmap font
                             ▼
                 grayscale image (0 black .. 255 white)
                             ▼
     enhancement → threshold / dithering → 1-bit PackedBitmap
        (MSB-first rows in memory; bit set = black = ink)
                             ▼
               protocol encoding → EncodedJob
   ┌─────────────────────────┴──────────────────────────┐
   │ MXW01 (c9-mxw01)               common 51 78         │
   │ 22 21 frames                  51 78 frames          │
   │ control AE01 / raster AE03    A2 raw / BF RLE rows  │
   │ intensity → status → A9 →     A3/A4/A6/AF/BE/BD →   │
   │ chunks → AD → wait AA         rows → feed → A6/A3   │
   └─────────────────────────┬──────────────────────────┘
                             ▼
             transport: Web Bluetooth · btleplug · emulator
       chunking (≤ ATT_MTU−3) · pacing · AE pause/resume flow control
                             ▼
                 thermal print head (or virtual paper)
```

## Shared data model

### PackedBitmap

- `width` (384 for all known profiles), `height`, `data: Uint8Array`/`Vec<u8>`.
- Row-major, each row padded to `ceil(width/8)` bytes, **MSB-first inside each byte**, bit set = black.
- This is the only raster type passed between renderers, editors, protocol encoders, previews and the
  emulator. Previews are rendered from this bitmap, not from an intermediate canvas.

On the wire:

- Common `51 78` raw rows (`A2`) and MXW01 raster rows both expect the leftmost pixel in **bit 0**;
  encoders bit-reverse each packed byte.
- Common `51 78` RLE rows (`BF`) carry runs: bit 7 = colour (1 black), bits 0–6 = length 1–127.
  The encoder chooses RLE when its payload is not larger than the 48-byte raw row.

### PrinterProfile

A serializable record that drives both encoders and the UI: protocol id, 384 px head, 203 dpi, GATT
UUIDs, nominal chunk size and delay, flow control, model name patterns, evidence level, protocol
options (energy/speed/feed/quality/RLE for `51 78`; density/min-rows/gray for MXW01) and notes.
Profiles live in `packages/protocol/src/profiles.ts` and `crates/printer-protocol`; the web app shows
the evidence level and notes on the Devices page. See `docs/printer-profiles.md`.

### EncodedJob

`encodeJob(bitmap, profile, options)` produces an ordered list of `TransmissionStep`s:

```ts
interface TransmissionStep {
  channel: "control" | "data";
  data: Uint8Array;       // empty = wait-only step
  delayAfterMs: number;
  waitFor?: { command: number; timeoutMs: number; validate?(payload): boolean };
  label: string;
  progress?: number;      // 0..1
}
```

- Common family: every command and raster row is its own step, with pacing between writes.
- MXW01: intensity → status (wait `A1`) → start (wait `A9` ack) → raster chunks on `data`/`AE03`
  → flush `AD` → wait-only step for `AA`.
- The client (`PrinterClient`) owns transport, chunk splitting, pacing, flow control, waiters,
  early-notification buffering, progress and cancellation. Encoders are pure and unit-testable.

### Queue/history

A job records id, timestamp, content type, source, printer id, profile, statuses
(`pending → rendering → ready → transmitting → transmitted|completed|failed|cancelled`), progress,
bytes, raster dimensions, paper estimate, coverage, error and optional thumbnail.

- **Completed** means the printer acknowledged completion (`AA` on MXW01).
- **Transmitted** means every byte was sent and paced; the common `51 78` family has no completion
  acknowledgement, so OpenPrint never claims physical success for it.
- Content retention is configurable; cancelling/deleting jobs removes stored rasters when retained.

## TypeScript packages

| Package | Responsibility |
|---|---|
| `@openprint/protocol` | CRC-8, frame encode/parse, profiles, job encoders, status parsers, paper estimates |
| `@openprint/raster` | GrayImage conversions, geometry/enhancement ops, 7 dithering algorithms, 1-bit packing, 4-bit gray |
| `@openprint/bluetooth` | transport interface, Web Bluetooth transport, emulator transport, printer client, queue, test pattern |
| `@openprint/documents` | content detection, Markdown/HTML parsing, embedded font composition renderer, QR, Code 128B, page ranges |
| `@openprint/generators` | deterministic seeded generators (28) + surprise |
| `@openprint/templates` | 40 templates, strict schema validation, import/export, search, plain-text renderer |
| `@openprint/ui` | shared React primitives and design tokens |

## Web application

- Next.js App Router, single client-rendered workspace route with hash navigation (`#studio`, …).
- Providers: settings (`localStorage`), workspace (composition + undo/redo + active output + nav),
  printer (transport, client, queue persistence via IndexedDB, job runner), toasts.
- Each content page keeps its own editor state and renders to the same `PackedBitmap`; the shared
  `PrintPanel` handles connection, estimates, encode settings, printing and the compact queue.
- Studio/Images/Documents use Canvas 2D for typography and image work (fonts, colour images);
  PDF.js runs its worker from `/pdf.worker.min.mjs` and never uploads bytes.
- `packages/documents` has a pure-JS bitmap-font renderer used for tests, QR/barcodes inside
  compositions, and environments without Canvas; it is not used for the rich Studio preview.
- Service worker cached app shell; IndexedDB stores `history`, `bitmaps`, `templates`, `kv`.

### Browser job runner

`PrinterProvider` adds jobs to the queue with an estimate and (if retention is on) stores the bitmap
in IndexedDB. A pump effect starts the next ready job whenever the active client is connected, idle
and the queue is not paused. Progress is written into the queue; completion marks `completed` (MXW01)
or `transmitted` (51 78). Retry/duplicate load the stored raster; missing content fails with an
explicit message. On profile changes the job is re-encoded with the current profile and controls.

## Native stack

- `printer-protocol`, `printer-raster`, `printer-transport`, `printer-core` mirror the TS layers.
- Rendering in Rust uses `font8x8` for text (ASCII; non-ASCII prints `?` in the native renderer),
  `resvg` for SVG, `image` for raster formats, `pdftoppm` for original PDF pages and `lopdf` text
  extraction for reflow, `zip`+`quick-xml` for DOCX, `calamine` for XLSX, `qrcode` for QR and a
  built-in Code 128B encoder.
- `printer-transport` exposes one async `Transport` trait with `BleTransport` (`btleplug`),
  `EmulatorTransport` and `MockTransport`.
- `printer-core` owns config persistence, the job queue, rendering, generators, templates,
  `PrinterService` (shared by CLI/daemon/MCP) and the automation engine.
- `openprint-daemon` exposes Axum routes; `openprint-cli serve` reuses the daemon library.
- `openprint-mcp` exposes the 20 tools over stdio JSON-RPC, with print permission gating; optional
  HTTP transport is authenticated.

## Design decisions

1. **Two protocol adapters, one pipeline.** The C9 name maps to incompatible protocols; profiles keep
   the choice data-driven and allow new models without touching rendering or UI.
2. **Text is rendered in the client.** The printer has no font or barcode engine; all layout is raster.
3. **Conservative defaults on unknown hardware.** 20-byte writes when the MTU is unknown, RLE disabled
   for `generic-cat`, documented energy/speed defaults, no automated sweeps, hard paper limits.
4. **Honest completion states.** Never report "completed" without an acknowledgement.
5. **Emulator is first-class and clearly simulated.** It decodes real frames and reconstructs dots, so
   the transmission layer is tested without paper; it is always labeled simulated in UI and API.
6. **No server for local web use.** Web Bluetooth connects directly; the daemon is optional for
   browsers/mobile that lack Web Bluetooth and for CLI/agents/automation.
