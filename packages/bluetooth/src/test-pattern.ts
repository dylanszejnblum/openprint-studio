import type { PackedBitmap } from "@openprint/protocol";

/**
 * Resolution and density test pattern: border, checkerboard, 1px lines, diagonal ramp and
 * solid bars. Used for hardware verification and emulator tests without depending on a font.
 */
export function generateTestPattern(width = 384, height = 160): PackedBitmap {
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  const set = (x: number, y: number, black = true) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = y * stride + (x >> 3);
    const mask = 1 << (7 - (x & 7));
    if (black) data[idx] |= mask;
    else data[idx] &= ~mask;
  };

  // 2px border.
  for (let x = 0; x < width; x++) {
    set(x, 0);
    set(x, 1);
    set(x, height - 1);
    set(x, height - 2);
  }
  for (let y = 0; y < height; y++) {
    set(0, y);
    set(1, y);
    set(width - 1, y);
    set(width - 2, y);
  }

  // Checkerboard block (dots must be crisp, not smeared).
  for (let y = 12; y < 52; y++) {
    for (let x = 12; x < 92; x++) {
      set(x, y, ((x - 12) >> 2) % 2 === ((y - 12) >> 2) % 2);
    }
  }

  // 1-pixel vertical bars of decreasing width.
  let cursor = 108;
  for (const barWidth of [1, 1, 2, 3, 4]) {
    for (let x = cursor; x < cursor + barWidth && x < width - 12; x++) {
      for (let y = 12; y < 52; y++) set(x, y);
    }
    cursor += barWidth + 4;
  }

  // Horizontal bars and solid fills.
  for (let y = 60; y < height - 12; y += 4) {
    for (let x = 12; x < 72; x++) set(x, y, true);
  }
  for (let y = 60; y < height - 12; y++) {
    for (let x = 84; x < 120; x++) set(x, y, true);
    for (let x = 132; x < 180; x++) set(x, y, true);
  }

  // Diagonal staircase line.
  for (let i = 0; i < Math.min(width - 200, height - 24); i++) {
    set(200 + i, 12 + i);
    set(200 + i + 1, 12 + i);
  }

  // Right-side alternating pixel columns (alignment test).
  for (let y = 12; y < height - 12; y++) {
    for (let x = width - 48; x < width - 12; x++) {
      set(x, y, (x + y) % 2 === 0);
    }
  }

  return { width, height, data };
}
