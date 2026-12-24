# Hardware research and protocol findings

Research date: 2026-12-15. Sources are cited at the end. This file separates **confirmed protocol
facts** (documented by at least one working implementation or packet capture) from **unverified
assumptions**.

## 1. The "C9" hardware question

A white mini thermal printer with pink cat ears, a brown cartoon cat face, a horizontal 57 mm paper
outlet and an `iPrint` self-test is **not one hardware model**. Two incompatible protocol families
are sold in this enclosure:

| Family | Apps | Preamble | Main examples |
|---|---|---|---|
| Common `51 78` ("Cat") | iPrint / Tiny Print era apps, Cat-Printer, MeowPrinter | `51 78` | GB01, GB02, GB03, GT01, MX05–MX11, PD01, YT01 |
| MXW01 `22 21` ("V5X") | Fun Print | `22 21` | MXW01, C9 white/pink cat-ear units |

Community documentation for the **C9 / Fun Print** case explicitly identifies it as the
**MXW01** family and warns that MXW01 is wire-incompatible with the common `51 78` family
(`veli-ozturk/mxw01-sticker-printer` README, protocol section). A C9 unit carrying an **iPrint**
self-test may instead be a GT01/common-family clone (the `lisp3r` teardown shows a GT01 with the
AE30/AE01/AE02/AE03/AE04/AE05/AE10 GATT layout and iPrint pre-print handshake).

**Decision:** OpenPrint ships protocol adapters for **both** families, plus a diagnostics
workflow that identifies which one a unit speaks before printing. We do **not** claim a specific
unit is verified. The default profile is `c9-mxw01` because the C9 name is most strongly
associated with MXW01, and the profile can be switched in Settings/Devices or by advertised name.

## 2. Bluetooth transport (both families)

- **BLE GATT**, not Bluetooth Classic SPP. The printer is the peripheral; the browser or host is
  the central.
- Print service: `0000ae30-0000-1000-8000-00805f9b34fb`. Some units advertise `AF30`
  (`0000af30-...`) and expose `AE30` after connection.
- Characteristic `0000ae01-...`: Write Without Response — host commands and (common family) raster.
- Characteristic `0000ae02-...`: Notify — replies, status, flow control. Subscribe before sending.
- Characteristic `0000ae03-...`: Write Without Response — MXW01 raw raster data channel.
- Auxiliary service `AE3A` (characteristics `AE3B` write, `AE3C` notify): purpose unknown; do not
  write to it automatically.
- Web Bluetooth requires a **secure context** (`https://` or `http://localhost`) and a user
  gesture for `requestDevice()`.
- Pairing/bonding is not a documented protocol requirement. Some units sleep after idle; expect
  disconnects between jobs.

## 3. Common `51 78` frame

```text
offset  size  field
0       2     51 78
2       1     command
3       1     direction: 00 host->printer, 01 printer->host
4       2     payload length, u16 little-endian
6       N     payload
6+N     1     CRC-8 of payload only
7+N     1     FF terminator
```

CRC-8: polynomial `0x07`, init `0x00`, MSB-first, no reflection, no final XOR.
Test vectors: `00 -> 00`, `01 -> 07`, `32 -> 9E`, `30 00 -> F9`.
Writes are a byte stream: frames may be split across or concatenated within ATT writes.
After an invalid frame, resynchronise to the next preamble.

### Commands

| ID | Meaning | Payload |
|---|---|---|
| `A0` | retract paper (tentative) | `u16le` rows |
| `A1` | feed paper | `u16le` dot rows (`30 00` = 48) |
| `A2` | raw bitmap row | 48 bytes, leftmost pixel = bit 0 |
| `A3` | state query / start | `00` (some models prefix the first frame with `12`) |
| `A4` | quality | `31..35` (worst..best), or `01/03/05` concentration on other firmware |
| `A6` | lattice start / end | fixed 11-byte payloads below |
| `A8` | device information query | `00` |
| `A9` | update/start (tentative) | `00` |
| `AE` | status / flow control (printer→host) | flag byte |
| `AF` | thermal energy | `u16le` (e.g. `E0 2E` = 12000) |
| `BB` | device ID | `01` |
| `BD` | motor speed | one byte; lower = faster; values < 4 stopped feeding on one unit |
| `BE` | print mode | `00` image, `01` text, `02` tattoo, `03` label |
| `BF` | RLE bitmap row | run bytes, see below |

Lattice start: `51 78 A6 00 0B 00 AA 55 17 38 44 5F 5F 5F 44 38 2C A1 FF`
Lattice end: `51 78 A6 00 0B 00 AA 55 17 00 00 00 00 00 00 00 17 11 FF`

### Raster encoding

- 384 dots wide (48 bytes/row), 203 dpi ≈ 8 dots/mm ≈ 48 mm printable.
- Raw `A2`: leftmost pixel in each byte is **bit 0**; 1 = black. Our internal MSB-first bitmap bytes
  are bit-reversed before sending.
- RLE `BF`: bit 7 = color (1 black), bits 0–6 = run length 1–127. Runs cover the full row.
  A blank 384-dot row is `7F 7F 7F 03`. Use `BF` when run payload ≤ 48 bytes, otherwise `A2`.
  Support for `BF` is firmware-dependent (`generic-cat` profile disables it).

### Flow control

Printer→host notifications on `AE02`:
- pause: `51 78 AE 01 01 00 10 70 FF`
- resume: `51 78 AE 01 01 00 00 00 FF`

Stop writing on pause, resume on resume. Do not match whole frames as fixed byte strings; parse and
validate the frame, then test flag bits (`0x10` pause, `0x01` out of paper, `0x02` cover open,
`0x04` overheat, `0x08` low power, `0x80` busy).

### Job sequence (GT01 capture)

`A3`, `A4 quality`, `A6 start`, `AF energy`, `BE 00`, `BD speed`, rows (optional blank rows),
`BD feedSpeed`, `A1` ×2 (96 rows total), `BD`, `A6 end`, `A3`.
Some firmware wants configuration before lattice start, or an `A9 00`. Model-dependent.
Reference feed counts: two commands for Tiny, one for V5G.

### Transfer sizing

Nominal community values (still constrained by ATT MTU − 3):

| Model | Chunk bytes | Delay |
|---|---|---|
| GB01 | 63 | 6 ms |
| GB02, GB03 | 83 | 6 ms |
| GT01 | 120 | 4 ms |
| MX10 / YT01 / PD01 / MXTP | 63 | 6 ms (one MX10 capture used 200 B / 20 ms) |

Default ATT MTU 23 leaves 20 value bytes. Unless the negotiated MTU is known, 20 bytes is the safe
upper bound. Web Bluetooth does not expose the negotiated MTU, so the web app uses conservative
chunks (profiles above are nominal; Settings lets the user lower them).

## 4. MXW01 `22 21` frame

```text
offset  size  field
0       2     22 21
2       1     command
3       1     outgoing 00; incoming may be nonzero
4       2     payload length, u16 little-endian
6       N     payload
6+N     1     CRC-8 of payload only (same CRC-8 as above)
7+N     1     FF terminator
```

Outgoing frame size = payload length + 8. Incoming replies may have a nonzero byte 3 and the CRC
field in incoming frames is unreliable/unknown — do not reject replies on CRC. Parse on
preamble, command, length, and terminator.

Control frames go to `AE01`; raw raster data goes to `AE03`.

### Commands

| ID | Meaning | Outgoing payload | Reply |
|---|---|---|---|
| `A1` | status query | `00` | status payload below |
| `A2` | print intensity | one byte (reference `0x5D` = 93) | none |
| `A9` | start print | `rows u16le`, `30`, mode (`00` 1-bit, `02` 4-bit gray) | first payload byte `00` accepts |
| `AD` | flush data | `00` | completion arrives as separate `AA` |
| `AA` | print complete | — | completion signal |
| `AB` | battery query | `00` | battery byte, scale unknown |
| `AC` | cancel (tentative) | `00` | none defined |
| `B0` | printer type query | `00` | type byte |
| `B1` | firmware version query | `00` | version string + type data |

### Job sequence

1. `A2 [density]`, wait ~50 ms.
2. `A1 [0]`, wait for `A1` reply up to 5 s. Refuse to print if an error is reported (except low battery warning).
3. `A9 [rowsLo, rowsHi, 0x30, mode]`, wait for `A9` ack (first byte 0).
4. Send raster to `AE03` in 48-byte (1-bit row) or 192-byte (4-bit row) chunks, ~15 ms apart. One
   reference implementation waits for no ACK per chunk.
5. `AD [0]`, then wait for `AA` (timeout ≈ 20 s + rows/20 s).

### Raster encoding

- 384 dots wide, 1 bpp: 48 bytes/row, LSB-first (leftmost pixel = bit 0), 1 = black.
- Minimum raster buffer: 4,320 bytes = 90 rows (tentative, from reference implementations). Pad
  shorter rasters with zero rows and include padding in the `A9` row count.
- 4-bit grayscale mode (`mode 02`): 192 bytes/row; community implementation packs high nibble =
  left pixel, 15 = black, 0 = white. One source claims the opposite nibble order; treat gray mode
  as experimental and default to 1-bit.

### Status payload (A1 reply, header stripped)

| Offset | Field |
|---|---|
| 0 | operation state: 0 ready, 1 printing, 2 feeding, 3 ejecting |
| 3 | battery percent |
| 4 | temperature °C |
| 6 | overall flag (0 = OK) |
| 7 | error code when flag ≠ 0: 1/9 = out of paper, 4 = overheat, 8 = low battery |

Battery scale is reported as percent by community implementations; treat as reported value only.
If a field is absent, the UI shows "Not exposed" — telemetry is never fabricated.

## 5. Protocol selection strategy

1. Advertised name: `MXW01*`, `C9*` → `c9-mxw01`; `GB01` → `gb01`; `GB02` → `gb02`; `GB03` → `gb03`;
   `GT01` → `gt01`; `MX05..MX11`, `YT01`, `PD01`, `MXTP*` → `mx10`.
2. Connection diagnostics: inspect GATT services/characteristics. `AE03` present is a hint for
   MXW01 but common GT01 captures also expose `AE03`, so it is not conclusive.
3. Unknown `AE30`/`AF30` devices fall back to `generic-cat` with conservative chunking and RLE off.
4. The user can override the profile at any time before printing. Diagnostics mode records the
   notification traffic so the family can be confirmed from a real reply.

## 6. Unverified assumptions

- Exact C9 hardware revision, MCU, firmware and battery capacity of the user's unit.
- Whether the user's C9 speaks MXW01 or common `51 78`; must be confirmed by diagnostics.
- 200–203 DPI and 384-dot print head (treated as candidate; profiles assume 384 px / 203 dpi).
- MXW01 4-bit nibble order and the 90-row minimum.
- Incoming MXW01 CRC placement.
- Long-term safety of energy/speed values on unknown firmware. OpenPrint never sweeps
  energy/speed on unknown hardware; defaults are conservative documented reference values.
- No physical hardware printing was performed in this repository checkout. All hardware tests remain
  unverified until run on a real printer (see docs/hardware-testing.md).

## 7. Sources

- NaitLee/Cat-Printer — GPL-3.0; protocol reference `printer_lib/commander.py`, `models.py` (facts used, no code copied).
- thiagokokada/MeowPrinter — Android BLE client for the Meow/Cat protocol.
- at-point-of-sale/MeowPrinterEncoder — MIT; protocol summary and RLE choice.
- meowprint crate protocol reference (`docs.rs/meowprint`) — synthesized community protocol reference.
- clementvp/mxw01-thermal-printer — MXW01 TypeScript commands and print sequence.
- veli-ozturk/mxw01-sticker-printer — C9/MXW01 printer control, status offsets, 90-row padding, gray packing.
- lisp3r/bluetooth-thermal-printer — iPrint/Cat GT01 GATT enumeration.
- parzivail "Documenting the X6h Mini BLE Thermal Printer" — packet format, RLE/LZO notes.
- rbaron.net "Reverse engineering the cat printer Bluetooth protocol" — CRC-8 and command framing.
