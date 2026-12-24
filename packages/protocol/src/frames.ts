/**
 * Frame encoding, CRC-8 and parsing for both documented printer families.
 *
 * Common 51 78 frame:
 *   51 78 | cmd | dir(00 request / 01 response) | len u16le | payload | crc8(payload) | FF
 * MXW01 22 21 frame:
 *   22 21 | cmd | 00 | len u16le | payload | crc8(payload) | FF
 *
 * CRC-8: polynomial 0x07, init 0x00, MSB-first, no reflection, no final XOR.
 */

export const CAT_PREAMBLE = [0x51, 0x78] as const;
export const MXW_PREAMBLE = [0x22, 0x21] as const;

const CRC_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let bit = 0; bit < 8; bit++) {
    c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  CRC_TABLE[i] = c;
}

export function crc8(data: ArrayLike<number>): number {
  let crc = 0;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ (data[i] & 0xff)) & 0xff];
  return crc & 0xff;
}

const REVERSE_BITS = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = 0;
  let n = i;
  for (let b = 0; b < 8; b++) {
    v = (v << 1) | (n & 1);
    n >>= 1;
  }
  REVERSE_BITS[i] = v;
}

export function reverseBits(byte: number): number {
  return REVERSE_BITS[byte & 0xff];
}

export function u16le(value: number): [number, number] {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`u16le value out of range: ${value}`);
  }
  return [value & 0xff, (value >> 8) & 0xff];
}

export function u16FromLe(data: ArrayLike<number>, offset = 0): number {
  return (data[offset] & 0xff) | ((data[offset + 1] & 0xff) << 8);
}

/** Encode one common-family frame. `direction` is 0 for host requests, 1 for printer responses. */
export function catFrame(command: number, payload: ArrayLike<number> = [], direction = 0): Uint8Array {
  const body = Uint8Array.from(payload);
  if (body.length > 0xffff) throw new RangeError("payload too large for frame length field");
  const out = new Uint8Array(6 + body.length + 2);
  out[0] = CAT_PREAMBLE[0];
  out[1] = CAT_PREAMBLE[1];
  out[2] = command & 0xff;
  out[3] = direction & 0xff;
  out[4] = body.length & 0xff;
  out[5] = (body.length >> 8) & 0xff;
  out.set(body, 6);
  out[6 + body.length] = crc8(body);
  out[7 + body.length] = 0xff;
  return out;
}

/** Encode one MXW01-family frame. Outgoing frame size is payload_length + 8. */
export function mxwFrame(command: number, payload: ArrayLike<number> = []): Uint8Array {
  const body = Uint8Array.from(payload);
  if (body.length > 0xffff) throw new RangeError("payload too large for frame length field");
  const out = new Uint8Array(6 + body.length + 2);
  out[0] = MXW_PREAMBLE[0];
  out[1] = MXW_PREAMBLE[1];
  out[2] = command & 0xff;
  out[3] = 0x00;
  out[4] = body.length & 0xff;
  out[5] = (body.length >> 8) & 0xff;
  out.set(body, 6);
  out[6 + body.length] = crc8(body);
  out[7 + body.length] = 0xff;
  return out;
}

/** Reply variant used by the emulator; byte 3 is 01. Payloads follow the same layout. */
export function mxwReplyFrame(command: number, payload: ArrayLike<number> = [], typeByte = 0x01): Uint8Array {
  const frame = mxwFrame(command, payload);
  frame[3] = typeByte;
  return frame;
}

export const CAT_CMD = {
  RETRACT: 0xa0,
  FEED: 0xa1,
  RAW_ROW: 0xa2,
  STATE: 0xa3,
  QUALITY: 0xa4,
  LATTICE: 0xa6,
  DEVICE_INFO: 0xa8,
  UPDATE: 0xa9,
  STATUS: 0xae,
  ENERGY: 0xaf,
  DEVICE_ID: 0xbb,
  SPEED: 0xbd,
  PRINT_MODE: 0xbe,
  RLE_ROW: 0xbf,
} as const;

export const MXW_CMD = {
  STATUS: 0xa1,
  INTENSITY: 0xa2,
  COUNT: 0xa7,
  START: 0xa9,
  COMPLETE: 0xaa,
  BATTERY: 0xab,
  CANCEL: 0xac,
  FLUSH: 0xad,
  TYPE: 0xb0,
  VERSION: 0xb1,
} as const;

export const CAT_PAUSE_FRAME = catFrame(CAT_CMD.STATUS, [0x10], 1); // 51 78 AE 01 01 00 10 70 FF
export const CAT_RESUME_FRAME = catFrame(CAT_CMD.STATUS, [0x00], 1); // 51 78 AE 01 01 00 00 00 FF

export interface ParsedFrame {
  protocol: "cat-51-78" | "mxw01";
  command: number;
  /** For cat frames: byte 3. For MXW01: whatever byte 3 the device sent (often 0 or 1). */
  typeByte: number;
  payload: Uint8Array;
  crc: number;
  crcValid: boolean;
  raw: Uint8Array;
}

/**
 * Parse complete frames from a byte buffer. Returns parsed frames and any trailing bytes
 * (possibly an incomplete frame) to prepend to the next notification.
 */
export function parseFrames(
  input: Uint8Array,
  protocol: "cat-51-78" | "mxw01",
  options: { validateCrc?: boolean } = {},
): { frames: ParsedFrame[]; rest: Uint8Array; errors: string[] } {
  const validateCrc = options.validateCrc ?? protocol === "cat-51-78";
  const frames: ParsedFrame[] = [];
  const errors: string[] = [];
  const preamble = protocol === "cat-51-78" ? CAT_PREAMBLE : MXW_PREAMBLE;
  let offset = 0;

  while (offset < input.length) {
    // Search for preamble.
    let start = -1;
    for (let i = offset; i + 1 < input.length; i++) {
      if (input[i] === preamble[0] && input[i + 1] === preamble[1]) {
        start = i;
        break;
      }
    }
    if (start < 0) {
      // Keep a trailing first preamble byte in case the frame spans notifications.
      const keep = input[input.length - 1] === preamble[0] ? input.slice(input.length - 1) : new Uint8Array(0);
      return { frames, rest: keep, errors };
    }
    if (start > offset) errors.push(`discarded ${start - offset} byte(s) before preamble`);
    if (input.length - start < 6) return { frames, rest: input.slice(start), errors };

    const len = (input[start + 4] & 0xff) | ((input[start + 5] & 0xff) << 8);
    const total = 6 + len + 2;
    if (input.length - start < total) return { frames, rest: input.slice(start), errors };

    const raw = input.slice(start, start + total);
    const payload = raw.slice(6, 6 + len);
    const storedCrc = raw[6 + len];
    const crcValid = crc8(payload) === storedCrc;
    const terminatorOk = raw[7 + len] === 0xff;
    if (!terminatorOk) {
      errors.push(`invalid terminator 0x${raw[7 + len].toString(16)} at offset ${start + 7 + len}`);
      offset = start + 2;
      continue;
    }
    if (validateCrc && !crcValid) {
      errors.push(`CRC mismatch for command 0x${raw[2].toString(16)}`);
      offset = start + 2;
      continue;
    }
    frames.push({
      protocol,
      command: raw[2],
      typeByte: raw[3],
      payload,
      crc: storedCrc,
      crcValid,
      raw,
    });
    offset = start + total;
  }
  return { frames, rest: new Uint8Array(0), errors };
}

export function isFlowControl(frame: ParsedFrame): "pause" | "resume" | null {
  if (frame.protocol !== "cat-51-78") return null;
  if (frame.command !== CAT_CMD.STATUS) return null;
  if (frame.payload.length < 1) return null;
  const flags = frame.payload[0];
  if (flags & 0x10) return "pause";
  return flags === 0 ? "resume" : null;
}

export function hex(data: ArrayLike<number>, separator = " "): string {
  return Array.from(data, (b) => (b & 0xff).toString(16).padStart(2, "0")).join(separator).toUpperCase();
}

export function bytesEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] & 0xff) !== (b[i] & 0xff)) return false;
  return true;
}

export function concatBytes(...chunks: ArrayLike<number>[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function describeCommand(protocol: "cat-51-78" | "mxw01", command: number): string {
  if (protocol === "mxw01") {
    const names: Record<number, string> = {
      0xa1: "Status query",
      0xa2: "Print intensity",
      0xa7: "Count query (tentative)",
      0xa9: "Start print",
      0xaa: "Print complete",
      0xab: "Battery query",
      0xac: "Cancel print (tentative)",
      0xad: "Flush data",
      0xb0: "Printer type query",
      0xb1: "Version query",
    };
    return names[command] ?? `Unknown 0x${command.toString(16)}`;
  }
  const names: Record<number, string> = {
    0xa0: "Retract paper",
    0xa1: "Feed paper",
    0xa2: "Raw bitmap row",
    0xa3: "State / start",
    0xa4: "Quality",
    0xa6: "Lattice start/end",
    0xa8: "Device info query",
    0xa9: "Update device",
    0xae: "Status / flow control",
    0xaf: "Thermal energy",
    0xbb: "Device ID",
    0xbd: "Motor speed",
    0xbe: "Print mode",
    0xbf: "RLE bitmap row",
  };
  return names[command] ?? `Unknown 0x${command.toString(16)}`;
}
