import { describe, expect, it } from "vitest";
import {
  CAT_CMD,
  MXW_CMD,
  CAT_PAUSE_FRAME,
  CAT_RESUME_FRAME,
  catFrame,
  crc8,
  encodeCatJob,
  encodeCatRleRow,
  encodeCatRow,
  encodeJob,
  encodeMxw01Job,
  estimatePaper,
  getProfile,
  hex,
  mxwFrame,
  parseCatStatusFlags,
  parseFrames,
  parseMxw01StatusPayload,
  resolveProfile,
  reverseBits,
  type PackedBitmap,
} from "../src";

function bitmap384(height: number, setPixels: Array<[number, number]> = []): PackedBitmap {
  const stride = 48;
  const data = new Uint8Array(stride * height);
  for (const [x, y] of setPixels) {
    data[y * stride + (x >> 3)] |= 1 << (7 - (x & 7));
  }
  return { width: 384, height, data };
}

describe("CRC-8", () => {
  it("matches documented vectors", () => {
    expect(crc8([0x00])).toBe(0x00);
    expect(crc8([0x01])).toBe(0x07);
    expect(crc8([0x32])).toBe(0x9e);
    expect(crc8([0x30, 0x00])).toBe(0xf9);
  });

  it("validates against a frame remainder", () => {
    const frame = catFrame(0xa4, [0x32]);
    expect(frame[frame.length - 2]).toBe(0x9e);
    expect(crc8(frame.slice(6, frame.length - 1))).toBe(0); // payload || crc leaves remainder 0
  });
});

describe("bit helpers", () => {
  it("reverses bits", () => {
    expect(reverseBits(0b10000001)).toBe(0b10000001);
    expect(reverseBits(0b00000001)).toBe(0b10000000);
    expect(reverseBits(0x5d)).toBe(0xba);
  });
});

describe("common 51 78 frames", () => {
  it("matches documented GT01 job frames byte for byte", () => {
    expect(hex(catFrame(CAT_CMD.STATE, [0x00]))).toBe("51 78 A3 00 01 00 00 00 FF");
    expect(hex(catFrame(CAT_CMD.QUALITY, [0x33]))).toBe("51 78 A4 00 01 00 33 99 FF");
    expect(
      hex(
        catFrame(CAT_CMD.LATTICE, [0xaa, 0x55, 0x17, 0x38, 0x44, 0x5f, 0x5f, 0x5f, 0x44, 0x38, 0x2c]),
      ),
    ).toBe("51 78 A6 00 0B 00 AA 55 17 38 44 5F 5F 5F 44 38 2C A1 FF");
    expect(hex(catFrame(CAT_CMD.LATTICE, [0xaa, 0x55, 0x17, 0, 0, 0, 0, 0, 0, 0, 0x17]))).toBe(
      "51 78 A6 00 0B 00 AA 55 17 00 00 00 00 00 00 00 17 11 FF",
    );
    expect(hex(catFrame(CAT_CMD.ENERGY, [0xe0, 0x2e]))).toBe("51 78 AF 00 02 00 E0 2E 89 FF");
    expect(hex(catFrame(CAT_CMD.PRINT_MODE, [0x00]))).toBe("51 78 BE 00 01 00 00 00 FF");
    expect(hex(catFrame(CAT_CMD.SPEED, [0x1e]))).toBe("51 78 BD 00 01 00 1E 5A FF");
    expect(hex(catFrame(CAT_CMD.SPEED, [0x19]))).toBe("51 78 BD 00 01 00 19 4F FF");
    expect(hex(catFrame(CAT_CMD.FEED, [0x30, 0x00]))).toBe("51 78 A1 00 02 00 30 00 F9 FF");
    expect(hex(catFrame(CAT_CMD.DEVICE_INFO, [0x00]))).toBe("51 78 A8 00 01 00 00 00 FF");
    expect(hex(catFrame(CAT_CMD.DEVICE_ID, [0x01]))).toBe("51 78 BB 00 01 00 01 07 FF");
  });

  it("matches flow-control frames", () => {
    expect(hex(CAT_PAUSE_FRAME)).toBe("51 78 AE 01 01 00 10 70 FF");
    expect(hex(CAT_RESUME_FRAME)).toBe("51 78 AE 01 01 00 00 00 FF");
  });
});

describe("MXW01 frames", () => {
  it("encodes preamble, command, length, crc and terminator", () => {
    const frame = mxwFrame(MXW_CMD.INTENSITY, [0x5d]);
    expect(frame.length).toBe(9); // payload length + 8
    expect(hex(frame.subarray(0, 6))).toBe("22 21 A2 00 01 00");
    expect(frame[6]).toBe(0x5d);
    expect(frame[7]).toBe(crc8([0x5d]));
    expect(frame[8]).toBe(0xff);
  });

  it("encodes the print start payload", () => {
    const frame = mxwFrame(MXW_CMD.START, [0x5a, 0x00, 0x30, 0x00]);
    expect(hex(frame.subarray(0, 10))).toBe("22 21 A9 00 04 00 5A 00 30 00");
  });
});

describe("frame parsing", () => {
  it("parses concatenated frames and validates CRC", () => {
    const bytes = new Uint8Array([
      ...catFrame(CAT_CMD.DEVICE_INFO, [0x00]),
      ...catFrame(CAT_CMD.STATE, [0x00]),
    ]);
    const { frames, rest, errors } = parseFrames(bytes, "cat-51-78");
    expect(errors).toEqual([]);
    expect(rest.length).toBe(0);
    expect(frames.map((f) => f.command)).toEqual([0xa8, 0xa3]);
    expect(frames.every((f) => f.crcValid)).toBe(true);
  });

  it("keeps incomplete frames for the next notification", () => {
    const frame = catFrame(CAT_CMD.STATUS, [0x10], 1);
    const first = parseFrames(frame.slice(0, 5), "cat-51-78");
    expect(first.frames).toHaveLength(0);
    expect(first.rest.length).toBe(5);
    const second = parseFrames(new Uint8Array([...first.rest, ...frame.slice(5)]), "cat-51-78");
    expect(second.frames).toHaveLength(1);
    expect(second.frames[0].payload[0]).toBe(0x10);
  });

  it("rejects a corrupted CRC and resynchronises", () => {
    const good = catFrame(CAT_CMD.STATE, [0x00]);
    const bad = Uint8Array.from(good);
    bad[6] ^= 0xff;
    const result = parseFrames(new Uint8Array([...bad, ...good]), "cat-51-78");
    expect(result.errors.some((e) => e.includes("CRC mismatch"))).toBe(true);
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0].crcValid).toBe(true);
  });

  it("parses MXW01 notifications without a validated incoming CRC", () => {
    const frame = mxwFrame(MXW_CMD.STATUS, [0x00, 0, 0, 0x55, 0x25, 0, 0]);
    frame[3] = 0x01; // devices may send a nonzero type byte
    const { frames } = parseFrames(frame, "mxw01");
    expect(frames).toHaveLength(1);
    expect(frames[0].command).toBe(MXW_CMD.STATUS);
    expect(frames[0].typeByte).toBe(0x01);
  });
});

describe("row encoding", () => {
  it("reverses bit order for A2 raw rows", () => {
    const row = new Uint8Array(48);
    row[0] = 0b10000000; // leftmost pixel black
    const enc = encodeCatRow(row, 384, false);
    expect(enc.command).toBe(0xa2);
    expect(enc.payload[0]).toBe(0b00000001);
  });

  it("run-length encodes a blank row as 7F 7F 7F 03", () => {
    const blank = new Uint8Array(48);
    expect(hex(encodeCatRleRow(blank, 384)!)).toBe("7F 7F 7F 03");
  });

  it("falls back to raw when RLE would exceed the raw size", () => {
    const row = new Uint8Array(48);
    // Alternating pixels produce one run per pixel; RLE cannot win.
    row.fill(0b10101010);
    const enc = encodeCatRow(row, 384, true);
    expect(enc.command).toBe(0xa2);
    expect(enc.payload.length).toBe(48);
  });

  it("encodes a single black pixel with RLE", () => {
    const row = new Uint8Array(48);
    row[0] = 0x80;
    expect(hex(encodeCatRleRow(row, 384)!)).toBe("81 7F 7F 7F 02");
  });
});

describe("cat job encoding", () => {
  it("emits setup, rows, feed and lattice frames in order", () => {
    const profile = getProfile("gt01");
    const bmp = bitmap384(2, [
      [0, 0],
      [383, 1],
    ]);
    const job = encodeCatJob(bmp, profile, { rle: false, leadingBlankRows: 0, trailingBlankRows: 0 });
    const parsed = job.steps.map((s) => parseFrames(s.data, "cat-51-78").frames[0]);
    const commands = parsed.map((f) => f.command);
    expect(commands[0]).toBe(0xa3); // start session
    expect(commands).toContain(0xa4);
    expect(commands).toContain(0xa6);
    expect(commands).toContain(0xaf);
    expect(commands).toContain(0xbe);
    expect(commands.filter((c) => c === 0xa2)).toHaveLength(2);
    expect(commands.filter((c) => c === 0xa6)).toHaveLength(2);
    expect(commands[commands.length - 1]).toBe(0xa3);
    const row0 = parsed.find((f) => f.command === 0xa2)!;
    expect(row0.payload[0]).toBe(0x01);
    expect(row0.payload[47]).toBe(0x00);
    // second row has rightmost pixel set: MSB-first byte 0x01 -> reversed 0x80
    const rows = parsed.filter((f) => f.command === 0xa2);
    expect(rows[1].payload[47]).toBe(0x80);
    expect(job.metadata.rasterHeight).toBe(2);
    expect(job.metadata.feedRows).toBe(96);
    expect(job.metadata.paperWidthMm).toBeCloseTo(48, 0);
  });

  it("pads a prefixed A3 only on the first frame", () => {
    const profile = getProfile("gb03");
    const job = encodeCatJob(bitmap384(1), profile, { rle: false });
    const first = job.steps[0].data;
    expect(hex(first.subarray(0, 4))).toBe("12 51 78 A3");
    const last = job.steps[job.steps.length - 1].data;
    expect(hex(last.subarray(0, 3))).toBe("51 78 A3");
  });
});

describe("MXW01 job encoding", () => {
  it("pads short rasters to 90 rows and uses raw LSB-first data on AE03", () => {
    const profile = getProfile("c9-mxw01");
    const bmp = bitmap384(2, [[0, 0]]);
    const job = encodeMxw01Job(bmp, profile);
    expect(job.metadata.paddedRows).toBe(90);
    expect(job.metadata.rasterHeight).toBe(2);
    const start = parseFrames(job.steps.find((s) => s.label.startsWith("Start"))!.data, "mxw01").frames[0];
    expect(start.command).toBe(0xa9);
    expect(hex(start.payload)).toBe("5A 00 30 00");
    const dataSteps = job.steps.filter((s) => s.channel === "data");
    expect(dataSteps.reduce((n, s) => n + s.data.length, 0)).toBe(90 * 48);
    expect(dataSteps[0].data[0]).toBe(0x01); // leftmost pixel bit 0
    expect(dataSteps[dataSteps.length - 1].data.every((b) => b === 0)).toBe(true);
    // flush + completion wait
    const flush = parseFrames(job.steps.find((s) => s.label === "Flush data")!.data, "mxw01").frames[0];
    expect(flush.command).toBe(0xad);
    const wait = job.steps[job.steps.length - 1];
    expect(wait.data.length).toBe(0);
    expect(wait.waitFor?.command).toBe(0xaa);
  });

  it("does not pad rasters taller than 90 rows", () => {
    const profile = getProfile("c9-mxw01");
    const job = encodeMxw01Job(bitmap384(100), profile, { noPadding: false });
    expect(job.metadata.paddedRows).toBe(100);
  });

  it("dispatches by profile protocol", () => {
    const bmp = bitmap384(1);
    expect(encodeJob(bmp, getProfile("c9-mxw01")).protocol).toBe("mxw01");
    expect(encodeJob(bmp, getProfile("gt01")).protocol).toBe("cat-51-78");
  });

  it("accepts 4-bit grayscale data", () => {
    const profile = getProfile("c9-mxw01");
    const data = new Uint8Array(192 * 2).fill(0x8f);
    const job = encodeMxw01Job(bitmap384(1), profile, { gray4: { rows: 2, data } });
    const start = parseFrames(job.steps.find((s) => s.label.startsWith("Start"))!.data, "mxw01").frames[0];
    expect(hex(start.payload)).toBe("5A 00 30 02");
    expect(job.dataBytes).toBe(90 * 192);
  });
});

describe("profiles and status", () => {
  it("resolves profiles by advertised name and service", () => {
    expect(resolveProfile({ name: "MXW01-1234" }).id).toBe("c9-mxw01");
    expect(resolveProfile({ name: "GT01" }).id).toBe("gt01");
    expect(resolveProfile({ name: "GB03" }).id).toBe("gb03");
    expect(resolveProfile({ name: "MXTP-100" }).id).toBe("mx10");
    expect(resolveProfile({ name: "SomethingElse", serviceUuids: ["0000ae30-0000-1000-8000-00805f9b34fb"] }).id).toBe(
      "generic-cat",
    );
  });

  it("parses cat status flags", () => {
    expect(parseCatStatusFlags(0x10).paused).toBe(true);
    expect(parseCatStatusFlags(0x00).paused).toBe(false);
    expect(parseCatStatusFlags(0x01).paperOut).toBe(true);
  });

  it("parses MXW01 status payload offsets without inventing missing fields", () => {
    const payload = new Uint8Array([0, 0, 0, 87, 31, 0, 0, 0]);
    const status = parseMxw01StatusPayload(payload);
    expect(status.state).toBe("ready");
    expect(status.batteryPercent).toBe(87);
    expect(status.temperatureC).toBe(31);
    expect(status.error).toBeNull();
    const err = parseMxw01StatusPayload(new Uint8Array([0, 0, 0, 55, 45, 0, 1, 0x04]));
    expect(err.overheat).toBe(true);
    expect(err.error).toContain("overheat");
    const short = parseMxw01StatusPayload(new Uint8Array([0]));
    expect(short.batteryPercent).toBeUndefined();
  });
});

describe("paper estimation", () => {
  it("computes physical dimensions from the profile", () => {
    const est = estimatePaper(bitmap384(160), getProfile("c9-mxw01"));
    expect(est.widthPx).toBe(384);
    expect(est.paperWidthMm).toBeCloseTo(48, 0);
    expect(est.rows).toBeGreaterThanOrEqual(90);
    expect(est.paperLengthMm).toBeGreaterThan(0);
    expect(est.bytes).toBeGreaterThan(0);
    expect(est.estimatedSeconds).toBeGreaterThan(0);
  });
});
