# Hardware identification and testing

> No physical hardware test has been performed in this repository checkout. Everything below is the
> procedure to verify a unit; do not mark a hardware matrix item as passed until you have printed it
> and inspected the paper.

## 1. Identify the protocol family

The white/pink cat-ear "C9" enclosure exists with at least two incompatible wire protocols. Guessing
wrong sends frames the printer ignores or misinterprets.

### Clues

| Clue | Likely family |
|---|---|
| Self-test says Fun Print; advertised name `MXW01…`, `C9…` | MXW01 `22 21` (`c9-mxw01`) |
| Self-test says iPrint / Tiny Print; advertised name `GT01`, `GB01/02/03`, `MX05–MX11`, `YT01`, `PD01`, `MXTP…` | Common `51 78` (`gt01`, `gb0x`, `mx10`) |
| GATT has `AE30` + `AE01` write + `AE02` notify + `AE03` write | Could be either — GT01 captures also expose `AE03`; not conclusive |
| Advertises `AF30` (16-bit service list `30 AF`) while exposing `AE30` | Seen on MXW01/C9 and some MX10 — not conclusive |

GATT discovery does **not** reveal raster encoding, command order or energy format. Protocol family
must be confirmed from behaviour.

### CLI diagnostics

```bash
openprint scan
openprint connect --device <name>      # starts with default profile; overview
openprint diagnostics --json
openprint status --json
```

`diagnostics` lists the discovered GATT services/characteristics and records notification traffic.
**Note:** OpenPrint never sends undocumented probe commands automatically. With the console/daemon
running or in Developer tools you can send documented, read-only queries:

- Common `51 78`: `A3 00` (state query), `A8 00` (device info), `BB 01` (device id).
- MXW01: `A1 00` (status query), `B1 00` (version query), `B0 00` (type query).

Interpretation:

- A valid `22 21 …` reply to an `A1 00` query (status payload with battery/temperature bytes) confirms
  MXW01. The classic `51 78 … FF` frame reply to `A3`/`A8` indicates the common family.
- No reply to either does not prove anything: some firmware only answers while in a print session or
  is asleep. Reconnect and retry once; do not send large jobs as a probe.

Select the matching profile in **Devices** (web) or `openprint connect --device <name>` /
`--profile` (CLI). Unknown devices start as `generic-cat` (20-byte writes, 20 ms delay, no RLE).

### Reading status without trusting guesses

- MXW01 `A1` status payload: `[0]` state (0 ready, 1 printing, 2 feed, 3 eject), `[3]` battery %,
  `[4]` temperature °C, `[6]` flag (0 OK), `[7]` error code (1/9 paper, 4 overheat, 8 low battery).
  These offsets come from community clients and are **tentative**; verify battery/temperature change
  plausibly when the unit warms up or discharges before trusting them.
- Common `51 78` `AE` flags (tentative/model-dependent): `0x01` paper out, `0x02` cover, `0x04`
  overheat, `0x08` low battery, `0x10` pause/buffer full, `0x80` busy. OpenPrint parses frames and
  tests bits rather than matching fixed byte strings.
- If a device exposes nothing, the UI shows "Not exposed". Do not fill in fabricated telemetry.

## 2. First physical print — test pattern

1. Install a fresh 57–58 mm thermal roll. Power on. Disconnect any phone app.
2. Open the browser on `http://localhost:3000` in Chrome/Edge. **Devices → Web Bluetooth → Connect**
   (or CLI `openprint connect --device <name>`).
3. Verify the selected profile. For a first MXW01 attempt: `c9-mxw01`, intensity 93 (0x5D). For an
   unknown `51 78` device: `generic-cat`, energy 12000, speed 30, feed 96 rows, RLE off.
4. Use **Test print** (web Devices/Print panel) or `openprint test`. The pattern includes:
   - 2 px border and solid bars (check darkness/contrast),
   - checkerboard and alternating pixels (check horizontal alignment and bit order),
   - 1 px vertical lines (check smearing/dot gain),
   - diagonal staircase (check row spacing),
   - alignment bars at the right edge.
5. Confirm on paper:
   - Text/pattern is **not mirrored**. Mirrored output means the row bit order assumption is wrong for
     that firmware — stop and record it; do not keep printing.
   - Top of the pattern prints first; feed advances paper out of the head.
   - No long stalls/timeouts, no garbage prefix/suffix rows.
   - For MXW01, the job ends with `AA` completion; if no completion arrives the job is marked failed
     even if paper came out (document the firmware behaviour).
6. Record unit details: advertised name, MAC/ID suffix, service/characteristic UUIDs present, firmware
   reply (if any), battery reading, paper behaviour, test pattern photo, protocol profile used.

## 3. Knowledge base — what we need from a real C9 capture

If the unit identifies as neither profile cleanly, collect (with your own hardware and legitimate
tools only):

- Advertised name, manufacturer data, GATT services/characteristics/properties.
- Reply bytes for `A1 00` (MXW01) and/or `A3 00`, `A8 00` (common) with source profile selected.
- A packet capture of one known bitmap printed from the official app (hex log exported from Developer
  tools only covers our traffic, not the official app's).
- Whether the official app's output is mirrored relative to our test, dot density, and completion
  timing.

Open a protocol note in `docs/protocol-findings.md` (or a new doc) with the evidence. Only add a new
profile when its command sequence and raster format pass the test pattern on a real unit.

## 4. Hardware test matrix

Mark a row only after physical output is verified on the named unit/firmware. None are pre-checked.

| Test | Web (emulator) | Web (hardware) | CLI `--emulator` | CLI (hardware) |
|---|---|---|---|---|
| Plain text | Automated in e2e | ☐ | ☐ | ☐ |
| ASCII art | ☐ | ☐ | ☐ | ☐ |
| Photograph (Atkinson / Floyd–Steinberg) | e2e upload | ☐ | ☐ | ☐ |
| Pixel art | ☐ | ☐ | ☐ | ☐ |
| SVG illustration | ☐ | ☐ | ☐ | ☐ |
| QR code (scan with phone) | render only | ☐ | ☐ | ☐ |
| Barcode Code 128B (scan) | render only | ☐ | ☐ | ☐ |
| Markdown document | e2e | ☐ | ☐ | ☐ |
| Multi-page PDF (Original) | e2e | ☐ | ☐ | ☐ |
| Reflowed PDF | e2e | ☐ | ☐ | ☐ |
| Spreadsheet (CSV/XLSX) | CSV via Studio | — | ☐ | ☐ |
| Website article (reader) | URL limited by CORS | — | ☐ | ☐ |
| Generated maze | e2e | ☐ | ☐ | ☐ |
| Mixed-media composition | e2e | ☐ | ☐ | ☐ |
| CLI-submitted job | — | — | e2e smoke | ☐ |
| REST API-submitted job | — | — | daemon tests | ☐ |
| MCP-submitted job | — | — | mcp tests | ☐ |

Record results in a new `docs/hardware-runs/<date>-<unit>.md`: unit name, advertised name, GATT dump,
profile, energy/speed/density, test print photo, issues, firmware reply. Do not generalize from one
unit to "C9" as a category.

## 5. Safety notes

- Do not sweep thermal energy or speed on an unknown unit. Excess energy can damage the print head
  or paper. OpenPrint defaults come from documented reference captures (e.g. GT01 energy 12000,
  speed 30; MXW01 intensity 93).
- Honor overheat/low-battery/out-of-paper status frames. Stop printing and let the unit cool.
- Do not send undocumented firmware-write/update commands (`A9` update, `BB`, `D3`, unknown MXW01
  commands). Developer mode is for inspecting and sending documented commands, not flashing.
- Keep paper feed reasonable: the default paper limit is 2 m per job in the browser; long jobs are
  warned before printing.
- Don't interleave jobs; there is no documented job identifier or buffer clear command.
- Cancellation cannot recall rows the printer already accepted.
