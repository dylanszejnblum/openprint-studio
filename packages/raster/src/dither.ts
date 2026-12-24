import type { PackedBitmap } from "@openprint/protocol";
import { createGray, type GrayImage } from "./gray";

export type DitherAlgorithm =
  | "threshold"
  | "adaptive"
  | "floyd-steinberg"
  | "atkinson"
  | "bayer"
  | "jarvis-judice-ninke"
  | "stucki";

export interface DitherOptions {
  algorithm?: DitherAlgorithm;
  /** Base threshold 0..255 (default 128). */
  threshold?: number;
  /** Diffusion strength / ordered dithering strength 0..1 (default 1). */
  intensity?: number;
  /** Adaptive threshold window in pixels (default 15). */
  windowSize?: number;
  /** Adaptive threshold bias in 0..255 (default 8); higher = more black. */
  adaptiveOffset?: number;
  /** Snake traversal for error diffusion (default true). */
  serpentine?: boolean;
}

interface KernelTap {
  dx: number;
  dy: number;
  weight: number;
}

const KERNELS: Record<string, KernelTap[]> = {
  "floyd-steinberg": [
    { dx: 1, dy: 0, weight: 7 / 16 },
    { dx: -1, dy: 1, weight: 3 / 16 },
    { dx: 0, dy: 1, weight: 5 / 16 },
    { dx: 1, dy: 1, weight: 1 / 16 },
  ],
  atkinson: [
    { dx: 1, dy: 0, weight: 1 / 8 },
    { dx: 2, dy: 0, weight: 1 / 8 },
    { dx: -1, dy: 1, weight: 1 / 8 },
    { dx: 0, dy: 1, weight: 1 / 8 },
    { dx: 1, dy: 1, weight: 1 / 8 },
    { dx: 0, dy: 2, weight: 1 / 8 },
  ],
  "jarvis-judice-ninke": [
    { dx: 1, dy: 0, weight: 7 / 48 },
    { dx: 2, dy: 0, weight: 5 / 48 },
    { dx: -2, dy: 1, weight: 3 / 48 },
    { dx: -1, dy: 1, weight: 5 / 48 },
    { dx: 0, dy: 1, weight: 7 / 48 },
    { dx: 1, dy: 1, weight: 5 / 48 },
    { dx: 2, dy: 1, weight: 3 / 48 },
    { dx: -2, dy: 2, weight: 1 / 48 },
    { dx: -1, dy: 2, weight: 3 / 48 },
    { dx: 0, dy: 2, weight: 5 / 48 },
    { dx: 1, dy: 2, weight: 3 / 48 },
    { dx: 2, dy: 2, weight: 1 / 48 },
  ],
  stucki: [
    { dx: 1, dy: 0, weight: 8 / 42 },
    { dx: 2, dy: 0, weight: 4 / 42 },
    { dx: -2, dy: 1, weight: 2 / 42 },
    { dx: -1, dy: 1, weight: 4 / 42 },
    { dx: 0, dy: 1, weight: 8 / 42 },
    { dx: 1, dy: 1, weight: 4 / 42 },
    { dx: 2, dy: 1, weight: 2 / 42 },
    { dx: -2, dy: 2, weight: 1 / 42 },
    { dx: -1, dy: 2, weight: 2 / 42 },
    { dx: 0, dy: 2, weight: 4 / 42 },
    { dx: 1, dy: 2, weight: 2 / 42 },
    { dx: 2, dy: 2, weight: 1 / 42 },
  ],
};

export const DITHER_ALGORITHMS: Array<{ id: DitherAlgorithm; name: string; family: "threshold" | "ordered" | "diffusion" }> = [
  { id: "threshold", name: "Fixed threshold", family: "threshold" },
  { id: "adaptive", name: "Adaptive (Bradley)", family: "threshold" },
  { id: "bayer", name: "Ordered Bayer 8x8", family: "ordered" },
  { id: "floyd-steinberg", name: "Floyd–Steinberg", family: "diffusion" },
  { id: "atkinson", name: "Atkinson", family: "diffusion" },
  { id: "jarvis-judice-ninke", name: "Jarvis–Judice–Ninke", family: "diffusion" },
  { id: "stucki", name: "Stucki", family: "diffusion" },
];

// 8x8 Bayer matrix, normalized to 0..1.
const BAYER8_RAW = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21],
];
const BAYER8 = BAYER8_RAW.map((row) => row.map((v) => (v + 0.5) / 64));

function packBitRow(out: Uint8Array, rowOffset: number, x: number, black: boolean) {
  if (black) out[rowOffset + (x >> 3)] |= 1 << (7 - (x & 7));
}

function finalize(width: number, height: number, black: Uint8Array): PackedBitmap {
  return { width, height, data: black };
}

export function dither(image: GrayImage, options: DitherOptions = {}): PackedBitmap {
  const algorithm = options.algorithm ?? "atkinson";
  const threshold = options.threshold ?? 128;
  const intensity = Math.max(0, Math.min(1, options.intensity ?? 1));
  const { width, height, data } = image;
  const stride = Math.ceil(width / 8);
  const out = new Uint8Array(stride * height);

  if (algorithm === "threshold") {
    for (let y = 0; y < height; y++) {
      const rowOffset = y * stride;
      for (let x = 0; x < width; x++) {
        packBitRow(out, rowOffset, x, data[y * width + x] < threshold);
      }
    }
    return finalize(width, height, out);
  }

  if (algorithm === "adaptive") {
    // Bradley adaptive threshold using an integral image.
    const w = Math.max(1, Math.floor(options.windowSize ?? 15));
    const half = Math.floor(w / 2);
    const offset = options.adaptiveOffset ?? 8;
    const integral = new Float64Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y++) {
      let rowSum = 0;
      for (let x = 0; x < width; x++) {
        rowSum += data[y * width + x];
        integral[(y + 1) * (width + 1) + (x + 1)] = integral[y * (width + 1) + (x + 1)] + rowSum;
      }
    }
    for (let y = 0; y < height; y++) {
      const rowOffset = y * stride;
      const y0 = Math.max(0, y - half);
      const y1 = Math.min(height - 1, y + half);
      for (let x = 0; x < width; x++) {
        const x0 = Math.max(0, x - half);
        const x1 = Math.min(width - 1, x + half);
        const count = (x1 - x0 + 1) * (y1 - y0 + 1);
        const sum =
          integral[(y1 + 1) * (width + 1) + (x1 + 1)] -
          integral[y0 * (width + 1) + (x1 + 1)] -
          integral[(y1 + 1) * (width + 1) + x0] +
          integral[y0 * (width + 1) + x0];
        const mean = sum / count;
        const localThreshold = mean - offset + (threshold - 128) * 0.5;
        packBitRow(out, rowOffset, x, data[y * width + x] < localThreshold);
      }
    }
    return finalize(width, height, out);
  }

  if (algorithm === "bayer") {
    for (let y = 0; y < height; y++) {
      const rowOffset = y * stride;
      for (let x = 0; x < width; x++) {
        const v = data[y * width + x];
        const m = BAYER8[y & 7][x & 7];
        const t = threshold + (m - 0.5) * 255 * intensity;
        packBitRow(out, rowOffset, x, v < t);
      }
    }
    return finalize(width, height, out);
  }

  const kernel = KERNELS[algorithm];
  if (!kernel) throw new Error(`Unknown dithering algorithm: ${algorithm}`);
  const work = new Float32Array(width * height);
  for (let i = 0; i < work.length; i++) work[i] = data[i];
  const serpentine = options.serpentine ?? true;
  const bias = threshold - 128;

  for (let y = 0; y < height; y++) {
    const reverse = serpentine && (y & 1) === 1;
    const rowOffset = y * stride;
    for (let step = 0; step < width; step++) {
      const x = reverse ? width - 1 - step : step;
      const idx = y * width + x;
      const old = work[idx] + bias;
      const newValue = old < 128 ? 0 : 255;
      packBitRow(out, rowOffset, x, newValue === 0);
      const error = (old - newValue) * intensity;
      if (error === 0) continue;
      for (const tap of kernel) {
        const tx = reverse ? x - tap.dx : x + tap.dx;
        const ty = y + tap.dy;
        if (tx < 0 || tx >= width || ty < 0 || ty >= height) continue;
        work[ty * width + tx] += error * tap.weight;
      }
    }
  }
  return finalize(width, height, out);
}

/** 1-bit bitmap back to a preview GrayImage (black=0, white=255). */
export function bitmapToPreviewGray(bitmap: PackedBitmap): GrayImage {
  const out = createGray(bitmap.width, bitmap.height, 255);
  const stride = Math.ceil(bitmap.width / 8);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if ((bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) out.data[y * bitmap.width + x] = 0;
    }
  }
  return out;
}

/**
 * MXW01 4-bit grayscale raster (native 16-tone mode), following the community
 * CatPrinterBLE layout: high nibble = left pixel, 15 = black, 0 = white.
 * One row = width/2 bytes. Padding to 90 rows is handled by the protocol encoder.
 */
export function packGray4(image: GrayImage): { rows: number; data: Uint8Array } {
  if (image.width % 2 !== 0) throw new Error("4-bit grayscale raster requires an even width");
  const rowBytes = image.width / 2;
  const data = new Uint8Array(rowBytes * image.height);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x += 2) {
      const a = (255 - image.data[y * image.width + x]) >> 4;
      const b = (255 - image.data[y * image.width + x + 1]) >> 4;
      data[y * rowBytes + x / 2] = (a << 4) | b;
    }
  }
  return { rows: image.height, data };
}
