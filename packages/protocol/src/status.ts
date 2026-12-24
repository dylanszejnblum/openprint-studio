import { CAT_CMD, MXW_CMD, type ParsedFrame, hex } from "./frames";

export interface PrinterStatus {
  /** Only fields the device actually reported are set. Never fabricate telemetry. */
  batteryPercent?: number | null;
  temperatureC?: number | null;
  paperOut?: boolean | null;
  coverOpen?: boolean | null;
  overheat?: boolean | null;
  lowPower?: boolean | null;
  paused?: boolean | null;
  busy?: boolean | null;
  state?: string | null;
  errorCode?: number | null;
  error?: string | null;
  raw?: string;
}

const MXW_STATES: Record<number, string> = {
  0: "ready",
  1: "printing",
  2: "feeding",
  3: "ejecting",
};

const MXW_ERRORS: Record<number, string> = {
  0x01: "Out of paper",
  0x09: "Out of paper",
  0x04: "Print head overheat",
  0x08: "Low battery",
};

/**
 * Parse a common-family AE status notification.
 * Flag bits are tentative and model-dependent: 0x10 pause/buffer-full, 0x80 busy,
 * 0x08 low power, 0x04 overheat, 0x02 cover open, 0x01 out of paper.
 */
export function parseCatStatusFlags(flags: number): PrinterStatus {
  return {
    paperOut: Boolean(flags & 0x01),
    coverOpen: Boolean(flags & 0x02),
    overheat: Boolean(flags & 0x04),
    lowPower: Boolean(flags & 0x08),
    paused: Boolean(flags & 0x10),
    busy: Boolean(flags & 0x80),
    raw: `flags=0x${flags.toString(16).padStart(2, "0")}`,
  };
}

/**
 * MXW01 status payload layout from community implementations (A1 reply, header stripped):
 * [0] operation state, [3] battery %, [4] temperature °C,
 * [6] overall flag (0 = OK), [7] error code when flag != 0.
 * Offsets require at least 8 payload bytes; shorter payloads only expose known fields.
 */
export function parseMxw01StatusPayload(payload: Uint8Array): PrinterStatus {
  const status: PrinterStatus = {
    state: payload.length > 0 ? MXW_STATES[payload[0]] ?? `state ${payload[0]}` : null,
    raw: hex(payload),
  };
  if (payload.length > 3) status.batteryPercent = payload[3];
  if (payload.length > 4) status.temperatureC = payload[4];
  if (payload.length > 6) {
    const errorCode = payload[6] !== 0 && payload.length > 7 ? payload[7] : 0;
    status.errorCode = errorCode;
    status.error = errorCode ? MXW_ERRORS[errorCode] ?? `Unknown error 0x${errorCode.toString(16)}` : null;
    const error = status.error ?? "";
    status.paperOut = error.toLowerCase().includes("paper");
    status.overheat = error.toLowerCase().includes("overheat");
    status.lowPower = error.toLowerCase().includes("battery");
  }
  return status;
}

export function isCatStatusFrame(frame: ParsedFrame): boolean {
  return frame.protocol === "cat-51-78" && frame.command === CAT_CMD.STATUS && frame.payload.length >= 1;
}

export function isMxw01StatusFrame(frame: ParsedFrame): boolean {
  return frame.protocol === "mxw01" && frame.command === MXW_CMD.STATUS;
}

export function mergeStatus(prev: PrinterStatus, next: PrinterStatus): PrinterStatus {
  const out: PrinterStatus = { ...prev };
  for (const key of Object.keys(next) as (keyof PrinterStatus)[]) {
    const value = next[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}
