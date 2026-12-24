# Printer profiles

Profiles are data describing a printer's protocol family, printable width, GATT UUIDs, chunking and
protocol-specific options. The encoder reads capabilities from the profile, so adding a model means
adding data rather than rewriting the pipeline. See `packages/protocol/src/profiles.ts` for the
TypeScript reference and `crates/printer-protocol/src/profiles.rs` for the Rust implementation.

## Built-in profiles

| id | Name | Protocol | Chunk | Delay | RLE | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `c9-mxw01` | C9 / MXW01 (Fun Print) | `mxw01` | 48 B | 15 ms | — | Default. 22 21 frames; control on AE01, raster on AE03; 90-row minimum padding; 4-bit gray supported (experimental). |
| `gb01` | GB01 | `cat-51-78` | 63 B | 6 ms | yes | Raw A2 rows; 2 feed commands. |
| `gb02` | GB02 | `cat-51-78` | 83 B | 6 ms | yes | 1 feed command; feed/energy may be ignored by some units. |
| `gb03` | GB03 | `cat-51-78` | 83 B | 6 ms | yes | Prefixes the first A3 with `0x12` (model-dependent). |
| `gt01` | GT01 | `cat-51-78` | 120 B | 4 ms | yes | Community-tested capture; 1 leading + 1 trailing blank row; A3/A4/A6/AF/BE/BD/rows/BD/A1×2/A6/A3. |
| `mx10` | MX10 / MX05 family | `cat-51-78` | 63 B | 20 ms | yes | Matches MX05–MX11, YT01, PD01, MXTP; conservative chunking. |
| `generic-cat` | Generic 51 78 thermal printer | `cat-51-78` | 20 B | 20 ms | no | Conservative fallback: ATT default MTU 23 → 20-byte writes, RLE disabled. |

Common values for all profiles: width 384 dots, 203 dpi (~8 dots/mm, 48 mm printable), service UUIDs
`0000ae30-0000-1000-8000-00805f9b34fb` and `0000af30-...`, write `0000ae01-...`, notify
`0000ae02-...`, and MXW01 data channel `0000ae03-...`.

CAT defaults: energy 12000, speed `0x1e`, feed speed `0x19`, feed rows 96, feed commands 2, quality
`0x33`, lattice enabled, setup disabled, leading/trailing blank rows 0. MXW01 defaults: density
`0x5d`, min rows 90, gray4 supported.

## Evidence levels

Profiles carry an `evidence` field: `documented`, `community-tested`, or `hardware-verified`. In this
build none are `hardware-verified`; GT01 is `community-tested` based on captures. Protocol facts and
uncertainties are tracked in [protocol-findings.md](protocol-findings.md). Physical hardware printing
has **not** been verified in this repository.

## Profile resolution

`resolve_profile(name, service_uuids)`:

1. Advertised name matching is case-insensitive prefix matching; the longest matching pattern wins.
   - `MXW01*`, `C9*`, `FUNPRINT*`, `FUN PRINT*` → `c9-mxw01`
   - `GB01` → `gb01`; `GB02` → `gb02`; `GB03` → `gb03`; `GT01` → `gt01`
   - `MX05..MX11`, `YT01`, `PD01`, `MXTP*` → `mx10`
2. Otherwise, devices advertising `AE30` or `AF30` (and unknown devices) fall back to `generic-cat`.
   AE03 presence is a hint for MXW01 but not conclusive; use diagnostics and an explicit profile.

The user can override the profile with `--profile <id>`, `config.default_profile`, the daemon connect
endpoint, or the MCP `connect_printer` tool.

## Protocol summary

### Common `51 78` ("CAT")

Frame: `51 78 | cmd | dir | u16le payload_len | payload | crc8(payload) | FF`, CRC-8 polynomial `0x07`,
init 0x00, MSB-first, no reflection/final XOR. Commands: A0 retract, A1 feed (`u16le` dot rows), A2
raw row (48 bytes, LSB-first leftmost pixel), A3 state/start (GB03 prefixes first with `12`), A4
quality, A6 lattice start/end, A8 device info, A9 update, AE status/flow control, AF energy, BB device
id, BD speed, BE print mode, BF RLE row (bit7 color, bits0–6 run length 1–127; blank row
`7F 7F 7F 03`; used only when ≤ raw row size).

Flow control notifications on AE02: parse and validate the frame, then test flag bits — `0x10` pause,
`0x01` out of paper, `0x02` cover open, `0x04` overheat, `0x08` low power, `0x80` busy. The service
pauses writes on pause and waits for resume (30 s timeout).

Job sequence (CAT): A3, A4 quality, A6 start, AF energy, BE 00, BD speed, blank/rows, BD feed speed,
A1 × feed_commands, (BD), A6 end, A3. CAT has no completion ACK, so jobs finish as `transmitted` with
`physical_confirmation: false`.

### MXW01 `22 21`

Frame: `22 21 | cmd | 00 | u16le payload_len | payload | crc8(payload) | FF`. Incoming replies may
have a nonzero byte 3 and unreliable CRC; replies are parsed on preamble, command, length and
terminator without rejecting CRC.

Job sequence: A2 intensity (default `5d`), A1 status query → wait for A1 reply (error refuses print
except low battery), A9 start `[rowsLo, rowsHi, 0x30, mode]` (mode 0 = 1-bit, 2 = 4-bit gray) → wait
for A9 ACK first byte 0, raster data on AE03 in 48-byte (1-bit) or 192-byte (4-bit) chunks, AD flush,
wait for AA completion. 1-bit rows are 48 bytes, LSB-first (leftmost pixel bit 0), padded to the
90-row minimum (tentative) and the padded count is sent in A9. 4-bit gray uses high nibble = left
pixel, 15 = black (experimental; nibble order is disputed in sources). Jobs end as `completed` with
`physical_confirmation: true` after the AA frame.

Status payload (A1 reply): `[0]` operation state (0 ready, 1 printing, 2 feeding, 3 ejecting), `[3]`
battery percent, `[4]` temperature °C, `[6]` overall flag (0 = OK), `[7]` error code when flag ≠ 0
(1/9 out of paper, 4 overheat, 8 low battery). Only fields actually present are reported; telemetry
is never fabricated (the emulator is explicitly simulated and reports synthetic values).

## Unverified assumptions

- Which protocol the user's C9 unit speaks must be confirmed by diagnostics.
- 200–203 dpi and 384-dot head width are candidate values from community sources.
- MXW01 4-bit nibble order and 90-row minimum row count.
- Incoming MXW01 CRC placement.
- Long-term safety of energy/speed values on unknown firmware; OpenPrint never sweeps these.
- No physical hardware printing has been performed in this checkout.
