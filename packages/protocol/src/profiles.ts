/**
 * Printer profiles.
 *
 * Protocol facts and their confidence levels are documented in docs/protocol-findings.md.
 * A profile is data only: protocol encoders read capabilities from here so adding a new
 * model never requires rewriting the print pipeline.
 */

export type ProtocolId = "mxw01" | "cat-51-78";

export interface PrinterProfile {
  id: string;
  name: string;
  protocol: ProtocolId;
  /** Printable head width in dots. */
  widthPx: number;
  dpi: number;
  /** BLE GATT UUIDs (full 128-bit). */
  serviceUuids: string[];
  writeUuid: string;
  notifyUuid: string;
  /** Secondary write characteristic (MXW01 raster channel). */
  dataUuid?: string;
  /** Nominal bytes per BLE write. Must still be <= negotiated ATT_MTU - 3. */
  chunkSize: number;
  writeDelayMs: number;
  flowControl: boolean;
  /** Advertised name prefixes matched by resolveProfile(). Case-insensitive. */
  namePatterns: string[];
  /** Reliability of the profile's wire behaviour. Never claim hardware verification we lack. */
  evidence: "documented" | "community-tested" | "hardware-verified";
  notes: string;

  // cat-51-78 options
  energy?: number;
  speed?: number;
  feedSpeed?: number;
  feedRows?: number;
  feedCommands?: number;
  quality?: number;
  supportsRle?: boolean;
  /** Some models require a leading 0x12 on the first A3 frame. */
  prefixA3?: boolean;
  includeSetup?: boolean;
  includeLattice?: boolean;
  /** Laser-like model-specific leading blank rows before the image. */
  leadingBlankRows?: number;
  trailingBlankRows?: number;

  // mxw01 options
  density?: number;
  minRows?: number;
  supportsGray4?: boolean;
}

export const UUID_BASE = "-0000-1000-8000-00805f9b34fb";

export function shortUuid(short: string): string {
  return `0000${short.toLowerCase()}${UUID_BASE}`;
}

export const UUID = {
  AE30: shortUuid("ae30"),
  AF30: shortUuid("af30"),
  AE3A: shortUuid("ae3a"),
  AE01: shortUuid("ae01"),
  AE02: shortUuid("ae02"),
  AE03: shortUuid("ae03"),
  AE04: shortUuid("ae04"),
  AE05: shortUuid("ae05"),
  AE10: shortUuid("ae10"),
} as const;

const DOTS_PER_MM_203 = 8; // 203.2 dpi

function catProfile(
  id: string,
  name: string,
  overrides: Partial<PrinterProfile>,
): PrinterProfile {
  return {
    id,
    name,
    protocol: "cat-51-78",
    widthPx: 384,
    dpi: 203,
    serviceUuids: [UUID.AE30, UUID.AF30],
    writeUuid: UUID.AE01,
    notifyUuid: UUID.AE02,
    chunkSize: 20, // safe default until negotiated MTU is known
    writeDelayMs: 20,
    flowControl: true,
    namePatterns: [],
    evidence: "documented",
    energy: 12000,
    speed: 0x1e,
    feedSpeed: 0x19,
    feedRows: 96,
    feedCommands: 2,
    quality: 0x33,
    supportsRle: true,
    includeSetup: false,
    includeLattice: true,
    leadingBlankRows: 0,
    trailingBlankRows: 0,
    notes: "",
    ...overrides,
  };
}

export const PROFILES: PrinterProfile[] = [
  {
    id: "c9-mxw01",
    name: "C9 / MXW01 (Fun Print)",
    protocol: "mxw01",
    widthPx: 384,
    dpi: 203,
    serviceUuids: [UUID.AE30, UUID.AF30],
    writeUuid: UUID.AE01,
    notifyUuid: UUID.AE02,
    dataUuid: UUID.AE03,
    chunkSize: 48,
    writeDelayMs: 15,
    flowControl: false,
    namePatterns: ["MXW01", "C9", "FUNPRINT", "FUN PRINT"],
    evidence: "documented",
    density: 0x5d,
    minRows: 90,
    supportsGray4: true,
    notes:
      "MXW01/C9 family (Fun Print app). Frame preamble 22 21; control frames on AE01, raw raster on AE03. Advertises AF30, exposes AE30. 90-row minimum raster (tentative from reference implementations).",
  },
  catProfile("gb01", "GB01", {
    chunkSize: 63,
    writeDelayMs: 6,
    namePatterns: ["GB01"],
    notes: "Common 51 78 family. Raw A2 rows. Energy and pacing vary by unit.",
  }),
  catProfile("gb02", "GB02", {
    chunkSize: 83,
    writeDelayMs: 6,
    namePatterns: ["GB02"],
    feedCommands: 1,
    notes: "Common 51 78 family. Feed/energy commands may have no effect on some units.",
  }),
  catProfile("gb03", "GB03", {
    chunkSize: 83,
    writeDelayMs: 6,
    namePatterns: ["GB03"],
    supportsRle: true,
    prefixA3: true,
    notes: "Tiny variant. Initial 0x12 prefix on the first A3 is model-dependent.",
  }),
  catProfile("gt01", "GT01", {
    chunkSize: 120,
    writeDelayMs: 4,
    namePatterns: ["GT01"],
    leadingBlankRows: 1,
    trailingBlankRows: 1,
    evidence: "community-tested",
    notes:
      "Captured GT01 sequence: A3, A4 quality, A6 start, AF 12000, BE 00, BD speed, rows, BD feed speed, A1 x2, A6 end, A3. One capture used ATT MTU 123 and 120-byte writes.",
  }),
  catProfile("mx10", "MX10 / MX05 family", {
    chunkSize: 63,
    writeDelayMs: 20,
    namePatterns: ["MX05", "MX06", "MX08", "MX09", "MX10", "MX11", "YT01", "PD01", "MXTP"],
    notes:
      "Basic 51 78, V5G, or V5X depending on firmware. MX10 tested by the community with 200-byte writes and 20 ms delay; 63 bytes is used as a conservative default.",
  }),
  catProfile("generic-cat", "Generic 51 78 thermal printer", {
    chunkSize: 20,
    writeDelayMs: 20,
    namePatterns: [],
    notes:
      "Conservative fallback for unknown 51 78 devices: 20-byte writes (ATT default MTU 23), 20 ms delay, RLE disabled for safety.",
    supportsRle: false,
  }),
];

export const DEFAULT_PROFILE_ID = "c9-mxw01";

export function getProfile(id: string): PrinterProfile {
  const found = PROFILES.find((p) => p.id === id);
  if (!found) throw new Error(`Unknown printer profile: ${id}`);
  return found;
}

export function cloneProfile(profile: PrinterProfile): PrinterProfile {
  return { ...profile, serviceUuids: [...profile.serviceUuids], namePatterns: [...profile.namePatterns] };
}

/**
 * Resolve a profile from an advertised name and/or advertised service UUIDs.
 * Name match wins over service match. Unknown AE30/AF30 devices fall back to generic-cat.
 */
export function resolveProfile(input: {
  name?: string | null;
  serviceUuids?: string[];
}): PrinterProfile {
  const name = (input.name ?? "").trim().toUpperCase();
  if (name) {
    // Longest matching prefix wins.
    let best: { p: PrinterProfile; len: number } | null = null;
    for (const p of PROFILES) {
      for (const pattern of p.namePatterns) {
        if (name.startsWith(pattern.toUpperCase())) {
          if (!best || pattern.length > best.len) best = { p, len: pattern.length };
        }
      }
    }
    if (best) return best.p;
  }
  const services = new Set((input.serviceUuids ?? []).map((u) => u.toLowerCase()));
  if (services.has(UUID.AE30) || services.has(UUID.AF30)) {
    return getProfile("generic-cat");
  }
  return getProfile("generic-cat");
}

export function dotsPerMm(profile: Pick<PrinterProfile, "dpi">): number {
  return profile.dpi / 25.4;
}

export function profileMatchesUuid(profile: PrinterProfile, uuid: string): boolean {
  const u = uuid.toLowerCase();
  return profile.serviceUuids.includes(u) || [profile.writeUuid, profile.notifyUuid, profile.dataUuid]
    .filter(Boolean)
    .some((x) => x === u);
}

export { DOTS_PER_MM_203 };
