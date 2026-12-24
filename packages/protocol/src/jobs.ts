import {
  CAT_CMD,
  MXW_CMD,
  catFrame,
  mxwFrame,
  u16le,
  reverseBits,
  concatBytes,
} from "./frames";
import { dotsPerMm, type PrinterProfile } from "./profiles";

/** 1-bit raster, row-major, MSB-first per byte, bit set = black dot. Rows padded to whole bytes. */
export interface PackedBitmap {
  width: number;
  height: number;
  /** stride = ceil(width/8) bytes per row */
  data: Uint8Array;
}

export interface WaitCondition {
  command: number;
  timeoutMs: number;
  validate?: (payload: Uint8Array) => boolean;
  description?: string;
}

export interface TransmissionStep {
  channel: "control" | "data";
  /** Empty data = wait-only step. */
  data: Uint8Array;
  delayAfterMs: number;
  waitFor?: WaitCondition;
  label: string;
  /** Fraction of job progress (0..1) represented at the end of this step. */
  progress?: number;
}

export interface JobMetadata {
  rasterWidth: number;
  rasterHeight: number;
  /** Rows actually sent, including padding. */
  paddedRows: number;
  feedRows: number;
  paperWidthMm: number;
  paperLengthMm: number;
  blackPixels: number;
  blackPercent: number;
}

export interface EncodedJob {
  profileId: string;
  protocol: PrinterProfile["protocol"];
  widthPx: number;
  steps: TransmissionStep[];
  totalBytes: number;
  dataBytes: number;
  estimatedMs: number;
  metadata: JobMetadata;
}

export interface EncodeOptions {
  /** cat: thermal energy (0..0xffff). */
  energy?: number;
  /** cat: speed divisor; lower is faster. */
  speed?: number;
  /** cat: rows fed after printing. */
  feedRows?: number;
  /** cat: use BF run-length rows when they are not larger than A2 raw rows. */
  rle?: boolean;
  /** cat: extra blank rows before/after the image. */
  leadingBlankRows?: number;
  trailingBlankRows?: number;
  /** cat: quality byte (31..35 mapping) or concentration (1/3/5). */
  quality?: number;
  /** cat: emit setup handshake frames A8/A3. */
  setup?: boolean;
  /** cat: wrap the rows in A6 lattice frames. */
  lattice?: boolean;
  /** mxw01: intensity 0..100 (mapped to 0..255? no: single byte value, default profile.density). */
  density?: number;
  /** mxw01: 4-bit grayscale raster (192 bytes/row for a 384 dot head), mode 2. */
  gray4?: { rows: number; data: Uint8Array };
  /** Skip the 90-row minimum padding (testing only). */
  noPadding?: boolean;
}

function assertBitmap(bitmap: PackedBitmap, widthPx: number): { stride: number; rows: Uint8Array[] } {
  if (bitmap.width !== widthPx) {
    throw new Error(`Bitmap width ${bitmap.width} does not match print head width ${widthPx}`);
  }
  if (bitmap.height < 0) throw new RangeError("Bitmap height cannot be negative");
  const stride = Math.ceil(widthPx / 8);
  if (bitmap.data.length < stride * bitmap.height) {
    throw new Error(`Bitmap data too short: expected ${stride * bitmap.height}, got ${bitmap.data.length}`);
  }
  const rows: Uint8Array[] = [];
  for (let y = 0; y < bitmap.height; y++) rows.push(bitmap.data.subarray(y * stride, (y + 1) * stride));
  return { stride, rows };
}

export function countBlackPixels(bitmap: PackedBitmap): number {
  const stride = Math.ceil(bitmap.width / 8);
  let black = 0;
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if ((bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) black++;
    }
  }
  return black;
}

export function blankRow(stride: number): Uint8Array {
  return new Uint8Array(stride);
}

/** Cat protocol A2 raw row: leftmost pixel is bit 0, so each MSB-first byte is bit-reversed. */
export function encodeCatRawRow(rowMsbFirst: Uint8Array): Uint8Array {
  const out = new Uint8Array(rowMsbFirst.length);
  for (let i = 0; i < rowMsbFirst.length; i++) out[i] = reverseBits(rowMsbFirst[i]);
  return out;
}

/**
 * Cat protocol BF RLE row: one byte per run, bit7 = color (1 black), bits 0..6 = run length 1..127.
 * Uses MSB-first logical pixels. Returns null when the run payload is larger than the raw row.
 */
export function encodeCatRleRow(rowMsbFirst: Uint8Array, widthPx: number): Uint8Array | null {
  const maxPayload = rowMsbFirst.length;
  const out: number[] = [];
  let x = 0;
  while (x < widthPx) {
    const bit = (rowMsbFirst[x >> 3] >> (7 - (x & 7))) & 1;
    let run = 1;
    while (x + run < widthPx) {
      const nextBit = (rowMsbFirst[(x + run) >> 3] >> (7 - ((x + run) & 7))) & 1;
      if (nextBit !== bit || run === 127) break;
      run++;
    }
    out.push((bit ? 0x80 : 0x00) | run);
    if (out.length > maxPayload) return null;
    x += run;
  }
  return Uint8Array.from(out);
}

export function encodeCatRow(rowMsbFirst: Uint8Array, widthPx: number, allowRle: boolean): {
  command: number;
  payload: Uint8Array;
  encoding: "raw" | "rle";
} {
  if (allowRle) {
    const rle = encodeCatRleRow(rowMsbFirst, widthPx);
    if (rle && rle.length <= rowMsbFirst.length) {
      return { command: CAT_CMD.RLE_ROW, payload: rle, encoding: "rle" };
    }
  }
  return { command: CAT_CMD.RAW_ROW, payload: encodeCatRawRow(rowMsbFirst), encoding: "raw" };
}

function catStep(command: number, payload: ArrayLike<number>, label: string, progress?: number, prefix?: Uint8Array): TransmissionStep {
  const data = prefix ? concatBytes(prefix, catFrame(command, payload)) : catFrame(command, payload);
  return { channel: "control", data, delayAfterMs: 0, label, progress };
}

export function encodeCatJob(
  bitmap: PackedBitmap,
  profile: PrinterProfile,
  options: EncodeOptions = {},
): EncodedJob {
  const { rows } = assertBitmap(bitmap, profile.widthPx);
  const stride = rows[0]?.length ?? Math.ceil(profile.widthPx / 8);
  const steps: TransmissionStep[] = [];
  const energy = options.energy ?? profile.energy ?? 12000;
  const speed = options.speed ?? profile.speed ?? 30;
  const feedSpeed = profile.feedSpeed ?? 25;
  const feedRows = options.feedRows ?? profile.feedRows ?? 96;
  const quality = options.quality ?? profile.quality ?? 0x33;
  const allowRle = options.rle ?? profile.supportsRle ?? true;
  const setup = options.setup ?? profile.includeSetup ?? false;
  const lattice = options.lattice ?? profile.includeLattice ?? true;
  const leading = options.leadingBlankRows ?? profile.leadingBlankRows ?? 0;
  const trailing = options.trailingBlankRows ?? profile.trailingBlankRows ?? 0;
  const prefix = profile.prefixA3 ? Uint8Array.of(0x12) : undefined;

  let firstA3 = true;
  const pushA3 = (label: string) => {
    steps.push(catStep(CAT_CMD.STATE, [0x00], label, undefined, firstA3 ? prefix : undefined));
    firstA3 = false;
  };

  if (setup) {
    steps.push(catStep(CAT_CMD.DEVICE_INFO, [0x00], "Query device info"));
    pushA3("Query device state");
  }
  pushA3("Start session");
  steps.push(catStep(CAT_CMD.QUALITY, [quality], "Set quality"));
  if (lattice) {
    steps.push(
      catStep(
        CAT_CMD.LATTICE,
        [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c],
        "Lattice start",
      ),
    );
  }
  steps.push(catStep(CAT_CMD.ENERGY, u16le(energy), `Set energy ${energy}`));
  steps.push(catStep(CAT_CMD.PRINT_MODE, [0x00], "Image mode"));
  steps.push(catStep(CAT_CMD.SPEED, [speed], `Print speed ${speed}`));

  const totalRows = leading + rows.length + trailing;
  const blankIfNeeded = (count: number, label: string) => {
    const blank = new Uint8Array(stride);
    for (let i = 0; i < count; i++) {
      const enc = encodeCatRow(blank, profile.widthPx, allowRle);
      steps.push(catStep(enc.command, enc.payload, label));
    }
  };
  blankIfNeeded(leading, "Leading blank row");

  // Progress runs from 0.05 after setup to 0.9 at the last raster row.
  for (let y = 0; y < rows.length; y++) {
    const enc = encodeCatRow(rows[y], profile.widthPx, allowRle);
    steps.push(catStep(enc.command, enc.payload, `Row ${y + 1}/${rows.length}`, 0.05 + (0.85 * (y + 1)) / Math.max(1, totalRows)));
  }
  blankIfNeeded(trailing, "Trailing blank row");

  steps.push(catStep(CAT_CMD.SPEED, [feedSpeed], `Feed speed ${feedSpeed}`));
  // feedRows is the total feed distance; it is split across feedCommands A1 frames
  // (GT01 capture: two A1 30 00 frames = 48 + 48 = 96 rows).
  const feedCommands = Math.max(1, profile.feedCommands ?? 2);
  const baseFeed = Math.floor(feedRows / feedCommands);
  let feedRemainder = feedRows - baseFeed * feedCommands;
  for (let i = 0; i < feedCommands; i++) {
    const rowsThisCommand = baseFeed + (feedRemainder > 0 ? 1 : 0);
    if (feedRemainder > 0) feedRemainder--;
    steps.push(catStep(CAT_CMD.FEED, u16le(rowsThisCommand), `Feed ${rowsThisCommand} rows`, 0.95));
  }
  if (feedCommands > 1) {
    steps.push(catStep(CAT_CMD.SPEED, [feedSpeed], `Feed speed ${feedSpeed}`));
  }
  if (lattice) {
    steps.push(
      catStep(
        CAT_CMD.LATTICE,
        [0xaa, 0x55, 0x17, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x17],
        "Lattice end",
      ),
    );
  }
  pushA3("Query final state");
  for (const s of steps) if (s.progress === undefined) s.progress = undefined;
  if (steps.length) steps[steps.length - 1].progress = 1;

  const dataBytes = bitmap.height * stride;
  const totalBytes = steps.reduce((n, s) => n + s.data.length, 0);
  const blackPixels = countBlackPixels(bitmap);
  const mmPerRow = 25.4 / profile.dpi;
  const metadata: JobMetadata = {
    rasterWidth: bitmap.width,
    rasterHeight: bitmap.height,
    paddedRows: bitmap.height,
    feedRows,
    paperWidthMm: bitmap.width / dotsPerMm(profile),
    paperLengthMm: (totalRows + feedRows) * mmPerRow,
    blackPixels,
    blackPercent: bitmap.height ? (blackPixels / (bitmap.width * bitmap.height)) * 100 : 0,
  };
  return {
    profileId: profile.id,
    protocol: profile.protocol,
    widthPx: profile.widthPx,
    steps,
    totalBytes,
    dataBytes,
    estimatedMs: estimateTransmissionMs(totalBytes + dataBytes, metadata.paddedRows, profile),
    metadata,
  };
}

/**
 * MXW01 job: intensity -> status -> start (rows, 0x30, mode) -> raster chunks on AE03 -> flush -> wait AA.
 * Raster rows are padded to the 90-row minimum (tentative) and included in the start row count.
 */
export function encodeMxw01Job(
  bitmap: PackedBitmap,
  profile: PrinterProfile,
  options: EncodeOptions = {},
): EncodedJob {
  let rowsData: Uint8Array;
  let rowBytes: number;
  let mode: number;
  let sourceRows: number;
  let gray4Rows = 0;

  if (options.gray4) {
    rowBytes = profile.widthPx / 2;
    sourceRows = options.gray4.rows;
    if (options.gray4.data.length < rowBytes * sourceRows) {
      throw new Error("gray4 raster data too short");
    }
    gray4Rows = sourceRows;
    rowsData = options.gray4.data.subarray(0, rowBytes * sourceRows);
    mode = 2;
  } else {
    const { rows } = assertBitmap(bitmap, profile.widthPx);
    rowBytes = profile.widthPx / 8;
    sourceRows = rows.length;
    rowsData = new Uint8Array(rowBytes * sourceRows);
    for (let y = 0; y < rows.length; y++) {
      for (let x = 0; x < rowBytes; x++) rowsData[y * rowBytes + x] = reverseBits(rows[y][x]);
    }
    mode = 0;
  }

  const minRows = options.noPadding ? 0 : profile.minRows ?? 90;
  const paddedRows = Math.max(sourceRows, minRows);
  if (paddedRows > 0xffff) throw new RangeError(`Too many rows for MXW01 start command: ${paddedRows}`);
  const fullRaster = new Uint8Array(rowBytes * paddedRows);
  fullRaster.set(rowsData, 0);

  const density = Math.max(0, Math.min(255, options.density ?? profile.density ?? 0x5d));
  const steps: TransmissionStep[] = [];
  steps.push({
    channel: "control",
    data: mxwFrame(MXW_CMD.INTENSITY, [density]),
    delayAfterMs: 50,
    label: `Set intensity ${density}`,
    progress: 0.01,
  });
  steps.push({
    channel: "control",
    data: mxwFrame(MXW_CMD.STATUS, [0x00]),
    delayAfterMs: 0,
    waitFor: { command: MXW_CMD.STATUS, timeoutMs: 5000, description: "Status reply" },
    label: "Query status",
    progress: 0.02,
  });
  steps.push({
    channel: "control",
    data: mxwFrame(MXW_CMD.START, [paddedRows & 0xff, (paddedRows >> 8) & 0xff, 0x30, mode]),
    delayAfterMs: 0,
    waitFor: {
      command: MXW_CMD.START,
      timeoutMs: 5000,
      validate: (payload) => payload.length < 1 || payload[0] === 0,
      description: "Start print acknowledgment",
    },
    label: `Start print (${paddedRows} rows, ${mode === 2 ? "4-bit gray" : "1-bit"})`,
    progress: 0.04,
  });

  const chunkSize = Math.max(1, Math.min(profile.chunkSize, rowBytes * 4, 200));
  const totalChunks = Math.ceil(fullRaster.length / chunkSize);
  for (let offset = 0, i = 0; offset < fullRaster.length; offset += chunkSize, i++) {
    const end = Math.min(offset + chunkSize, fullRaster.length);
    steps.push({
      channel: "data",
      data: fullRaster.slice(offset, end),
      delayAfterMs: profile.writeDelayMs,
      label: `Raster ${offset}/${fullRaster.length}`,
      progress: 0.04 + (0.9 * (i + 1)) / Math.max(1, totalChunks),
    });
  }
  steps.push({
    channel: "control",
    data: mxwFrame(MXW_CMD.FLUSH, [0x00]),
    delayAfterMs: 50,
    label: "Flush data",
    progress: 0.95,
  });
  steps.push({
    channel: "control",
    data: new Uint8Array(0),
    delayAfterMs: 0,
    waitFor: {
      command: MXW_CMD.COMPLETE,
      timeoutMs: Math.min(600_000, 20_000 + paddedRows * 50),
      description: "Print complete",
    },
    label: "Wait for print complete",
    progress: 1,
  });

  let blackPixels = 0;
  if (!options.gray4) {
    blackPixels = countBlackPixels(bitmap);
    // Padded rows are white, so coverage is relative to source rows.
  }
  const paperRows = options.gray4 ? gray4Rows : sourceRows;
  const totalBytes = steps.reduce((n, s) => n + s.data.length, 0);
  const metadata: JobMetadata = {
    rasterWidth: profile.widthPx,
    rasterHeight: options.gray4 ? gray4Rows : bitmap.height,
    paddedRows,
    feedRows: 0,
    paperWidthMm: profile.widthPx / dotsPerMm(profile),
    paperLengthMm: paddedRows * (25.4 / profile.dpi),
    blackPixels,
    blackPercent: options.gray4 ? 0 : bitmap.height ? (blackPixels / (bitmap.width * bitmap.height)) * 100 : 0,
  };
  return {
    profileId: profile.id,
    protocol: profile.protocol,
    widthPx: profile.widthPx,
    steps,
    totalBytes,
    dataBytes: fullRaster.length,
    estimatedMs: estimateTransmissionMs(totalBytes, paddedRows, profile),
    metadata: { ...metadata, rasterHeight: paperRows === 0 ? metadata.rasterHeight : metadata.rasterHeight },
  };
}

export function encodeJob(
  bitmap: PackedBitmap,
  profile: PrinterProfile,
  options: EncodeOptions = {},
): EncodedJob {
  if (profile.protocol === "mxw01") return encodeMxw01Job(bitmap, profile, options);
  return encodeCatJob(bitmap, profile, options);
}

/** Rough transmission + mechanical estimate. Labelled as an estimate everywhere it is shown. */
export function estimateTransmissionMs(bytes: number, rows: number, profile: PrinterProfile): number {
  const transferMs = profile.protocol === "mxw01"
    ? (bytes / profile.chunkSize) * profile.writeDelayMs + 250
    : (bytes / profile.chunkSize) * profile.writeDelayMs + 100;
  // ~8 mm/s mechanical paper speed at 8 dots/mm => ~15.6 ms/row; use 25 ms/row to stay conservative.
  const mechanicalMs = rows * 25;
  return Math.round(transferMs + mechanicalMs);
}

export interface PaperEstimate {
  widthPx: number;
  rows: number;
  paperWidthMm: number;
  paperLengthMm: number;
  bytes: number;
  estimatedSeconds: number;
  blackPercent: number;
  highDensity: boolean;
  longJob: boolean;
}

export function estimatePaper(
  bitmap: PackedBitmap,
  profile: PrinterProfile,
  options: EncodeOptions = {},
): PaperEstimate {
  const job = encodeJob(bitmap, profile, options);
  const rows = job.metadata.paddedRows + job.metadata.feedRows;
  const mmPerRow = 25.4 / profile.dpi;
  return {
    widthPx: bitmap.width,
    rows,
    paperWidthMm: Math.round((bitmap.width / dotsPerMm(profile)) * 10) / 10,
    paperLengthMm: Math.round(rows * mmPerRow * 10) / 10,
    bytes: job.totalBytes,
    estimatedSeconds: Math.round(job.estimatedMs / 100) / 10,
    blackPercent: Math.round(job.metadata.blackPercent * 10) / 10,
    highDensity: job.metadata.blackPercent > 35,
    longJob: rows * mmPerRow > 500, // > 50 cm
  };
}
