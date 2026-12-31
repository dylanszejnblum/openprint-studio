# Pairing walkthrough (daemon + desktop app)

This guide takes you from a powered-off pocket thermal printer to a first test print. The desktop
app bundles the daemon and does all of this from **Devices → Local daemon → Pairing walkthrough**.

## Before you start

- A compatible BLE thermal printer (C9 / MXW01 / Cat `51 78` family — see
  [printer profiles](printer-profiles.md)).
- 57–58 mm thermal paper roll.
- The printer charged and within ~1 m of the computer.
- Bluetooth enabled on the computer.

## Step 1 — Prepare the printer

1. Load the paper roll and power the printer on (usually a long press on the power button).
2. **Disconnect the printer from any phone app** (iPrint / Fun Print / Tiny Print, etc.). Most of
   these printers accept only one BLE connection at a time; while a phone holds it, the daemon scan
   can see the name but the connection will fail or hang.
3. Give the printer a few seconds to wake up. Some units stop advertising when idle.

## Step 2 — Scan for the printer

### Desktop app

1. Open **OpenPrint Studio**.
2. Go to **Devices**. The transport is already set to **Local daemon**; the URL and bearer token are
   injected by the app, so you do not need to copy anything.
3. In **Pairing walkthrough**, press **Scan nearby** (step 2). A short BLE scan lists nearby devices
   with their name, signal strength and a suggested profile.

The first scan or connection on macOS triggers a Bluetooth permission prompt. Allow it for
**OpenPrint Studio**. If the prompt was dismissed, enable it in **System Settings → Privacy &
Security → Bluetooth**. On Windows, turn Bluetooth on and allow Bluetooth access for the app; if the
printer does not appear or connect, pair it in **Settings → Bluetooth & devices → Add device →
Bluetooth**. Scans wait a few seconds so slower Windows discovery can find the printer.

### Web app + manually started daemon

```bash
cargo run -p openprint-cli -- serve --port 8732
# or: openprint serve
```

The startup banner prints the URL and bearer token. In the web UI:

1. **Devices → Local daemon**.
2. Paste the bearer token in the **Local daemon** card.
3. Press **Check daemon** (badge turns green).
4. Press **Scan nearby** in the Pairing walkthrough.

### CLI only

```bash
openprint scan                 # list nearby BLE devices
```

## Step 3 — Connect

1. Pick your printer in the scanned list (e.g. `SC03h-0FCE`, `GT01`, `MXW01…`).
2. Press **Connect selected printer**.

The daemon connects over BLE, subscribes to notifications and resolves the printer profile from
the advertised name when possible. Unknown devices start as `generic-cat` (conservative 20-byte
writes, no RLE). If the connection fails:

- Make sure the phone app is disconnected.
- Power-cycle the printer and press **Scan nearby** again.
- Some machines need a second attempt right after power-on; press **Connect** again.
- On macOS, remove any stale Bluetooth pairing for the same printer in System Settings →
  Bluetooth.
- On Windows, pair the printer in Settings → Bluetooth & devices → Add device → Bluetooth, and
  keep it awake; Windows often fails the first GATT connection after a scan and OpenPrint retries
  automatically.

If the printer's name is not recognized, select the right model in **Printer profile**:

| Printer | Suggested profile |
| --- | --- |
| C9 / MXW01 / Fun Print `22 21` family | `c9-mxw01` |
| GT01 / GB01 / GB02 / GB03 / MX10 / MXTP `51 78` family | `gt01` / `gb0x` / `mx10` / `generic-cat` |
| Unknown `51 78` device | start with `generic-cat` |

## Step 4 — Test print

Press **Test print** in step 4 (or in the Connection card). It prints an alignment page with a
checkerboard, 1 px lines and solid bars.

Confirm on paper:

- Text and pattern are **not mirrored**.
- Lines are crisp and aligned.
- The top of the pattern prints first.
- No garbage rows before or after the pattern.

If the output is mirrored or garbled, stop printing, try the matching profile from the table above,
and re-read [hardware testing](hardware-testing.md). `51 78` printers do not send a completion ACK,
so the job ends as `transmitted`; MXW01 expects an `AA` completion frame.

## Where settings live

| Platform | Config file |
| --- | --- |
| macOS / Linux | `~/.config/openprint/config.json` |
| Windows | `%APPDATA%\openprint\config.json` |
| Any | `$OPENPRINT_CONFIG` override |

The daemon and desktop app share this file (device name, default profile, daemon token, limits).
The desktop app picks a free loopback port automatically if the configured port (default `8732`) is
already taken; if a compatible OpenPrint daemon is already listening on that port with the same
token, the desktop app reuses it instead of starting a second one.

## Quick reference

```text
Devices → Local daemon → Scan nearby → select printer → Connect selected printer → Test print
```
