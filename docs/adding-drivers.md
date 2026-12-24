# Adding drivers and printer profiles

OpenPrint is layered so new models and protocol families can be added without touching the CLI,
daemon or MCP surface.

```
printer-protocol   frames, CRC, profiles, job encoding, status parsing
printer-raster     grayscale conversions, image ops, dithering, shared pipeline
printer-transport  Transport trait, EmulatorTransport, MockTransport, BleTransport
printer-core       text/markdown/HTML/SVG/image/PDF/QR/barcode/composition render,
                   generators, templates, queue, config, service, automation
apps/*             CLI, Axum daemon + OpenAPI/SSE/WS, MCP stdio/HTTP
```

## Adding a printer profile (same protocol family)

1. Add an entry in `crates/printer-protocol/src/profiles.rs` (`profiles()`) and the matching entry in
   `packages/protocol/src/profiles.ts` so JS and Rust stay aligned.
2. Fill every field:
   - `id`, `name`, `protocol` (`cat-51-78` or `mxw01`), `width_px` (384), `dpi` (203)
   - `service_uuids`, `write_uuid`, `notify_uuid`, optional `data_uuid`
   - `chunk_size` (must not exceed ATT MTU − 3; 20 is the safe default), `write_delay_ms`
   - `flow_control`, `name_patterns` (prefixes, case-insensitive, longest match wins)
   - `evidence` (`documented` / `community-tested` / `hardware-verified`) and `notes`
   - protocol options (`energy`, `speed`, `feed_speed`, `feed_rows`, `feed_commands`, `quality`,
     `supports_rle`, `prefix_a3`, `include_setup`, `include_lattice`, `leading_blank_rows`,
     `trailing_blank_rows` for CAT; `density`, `min_rows`, `supports_gray4` for MXW01)
3. Add resolution assertions to `crates/printer-protocol/tests/protocol_tests.rs`.
4. No encoder changes are needed when the wire behavior fits existing options.

## Adding a new protocol family

1. **Frames**: add preamble, frame builder/parser, command constants and CRC behavior in
   `crates/printer-protocol/src/frames.rs`. Keep CRC-8 reusable. Its `parse_frames` must validate
   terminator and (per protocol) CRC, report `rest` for split frames, and resynchronize after corrupt
   frames. Incoming frames whose CRC is unreliable can be parsed without CRC validation.
2. **Protocol enum**: add a variant to `Protocol` (serde rename to the wire-family id) and update
   `describe_command`, `protocol_str` in `printer-core/src/service.rs`, and profile construction.
3. **Job encoder**: implement `encode_<family>_job` in `crates/printer-protocol/src/jobs.rs` and
   dispatch from `encode_job`. Produce `EncodedJob` with ordered `TransmissionStep`s:
   - `channel` (`Control` or `Data`), `data`, `delay_after_ms`,
   - optional `wait_for` (`command`, `timeout_ms`, optional validation, description),
   - `label`, optional progress 0..1.
   Fill `metadata` (raster/padded rows, feed rows, paper width/length mm, black pixels/percent) and
   `estimate_transmission_ms`. Keep the encoder pure and deterministic; no I/O.
4. **Status**: add parsers in `crates/printer-protocol/src/status.rs` (or new helpers module) that only
   report fields the device actually sent. Never fabricate telemetry.
5. **Emulator**: extend `EmulatorTransport` in `crates/printer-transport/src/emulator.rs` to decode
   your frames, acknowledge handshakes, reconstruct the raster, track paper rows, and emit
   notifications. Respect `simulate_paper_out`, `set_fail_every`, and `simulate_disconnect_after`.
   Add `reconstructed_bitmap`/`reconstructed_gray` support for the family.
6. **Flow control / waits**: implement behavior in `PrinterService` (`crates/printer-core/src/service.rs`)
   using the `wait_for` steps and notifications. Add flow-control handling if the protocol has
   pause/resume or buffer-full signals; prefer timeouts with clear errors.
7. **Completion semantics**: if the protocol has a completion frame/ACK, wait for it and finish jobs
   as `Completed` with `physical_confirmation: true`. Otherwise finish as `Transmitted` with
   `physical_confirmation: false`.
8. **BLE**: profiles identify UUIDs; `BleTransport` uses `service UUIDs`, `write_uuid`, `notify_uuid`
   and optional `data_uuid`. If a family has a different GATT layout, extend `BleTransport` with a
   small adapter keyed on profile fields rather than branching in the transport core.
9. **Tests**:
   - CRC vectors and exact documented frames (`crates/printer-protocol/tests/protocol_tests.rs`)
   - job encoding frames, row bit order, RLE/gray packing, padding, waits
   - emulator roundtrip reconstructing the bitmap/gray plus simulated failure tests
   - service end-to-end with emulator verifying status (`Completed` vs `Transmitted`)
10. **Docs**: update `docs/printer-profiles.md`, `docs/protocol-findings.md` (facts vs assumptions),
    and any limitations in `docs/troubleshooting.md`.

## Adding a transport

Implement `printer_transport::Transport` (async_trait, Send + Sync):

```rust
#[async_trait]
pub trait Transport: Send + Sync {
    fn kind(&self) -> &'static str;
    fn is_connected(&self) -> bool;
    async fn scan(&self, timeout_ms: u64) -> TransportResult<Vec<DeviceInfo>>;
    async fn connect(&mut self, selector: Option<&str>, profile: &PrinterProfile) -> TransportResult<DeviceInfo>;
    async fn disconnect(&mut self) -> TransportResult<()>;
    async fn write(&mut self, channel: Channel, data: &[u8]) -> TransportResult<()>;
    fn subscribe(&self) -> broadcast::Receiver<Notification>;
    fn supports_notifications(&self) -> bool;
    fn device_info(&self) -> Option<DeviceInfo>;
}
```

Notes:

- `DeviceInfo.simulated` must be `false` for physical transports and `true` for simulators.
- Emit incoming notifications on the broadcast channel with the correct channel tag.
- BLE writes are chunked by `profile.chunk_size` with `profile.write_delay_ms` pacing; failures should
  return actionable error text (adapter missing, permission, characteristic missing).
- Return clear errors when not connected; never silently drop writes.
- Add tests with `MockTransport`/`EmulatorTransport`; physical transports need hardware verification
  before claiming support.

## Rendering additions

- New document formats belong in `crates/printer-core/src/render.rs` with a `ContentType` entry and
  `detect_content_type` magic/extension handling, plus dispatch in `render_for_type`.
- New raster operations belong in `crates/printer-raster/src/ops.rs` and should preserve the TS
  reference semantics/bit-exactness where applicable.
- New generators go in `crates/printer-core/src/generators.rs` (add to `GENERATORS`; deterministic for
  seed; fictional content must carry explicit `FICTIONAL`/`SIMULATED`/`SPECIMEN` labels).
- New templates go in `crates/printer-core/src/templates.rs` using the composition block schemas.

## Checklist

- [ ] `cargo test --workspace` and `cargo build --workspace` pass
- [ ] Frame/CRC/row-encoding vectors match the TypeScript reference
- [ ] Emulator roundtrip reconstructs the bitmap/gray
- [ ] Status/telemetry only reports observed fields
- [ ] Jobs end with correct `physical_confirmation` semantics
- [ ] Docs updated with evidence level and unverified assumptions
- [ ] No claim of hardware verification unless actually performed
