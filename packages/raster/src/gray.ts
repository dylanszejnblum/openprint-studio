import type { PackedBitmap } from "@openprint/protocol";

/** 8-bit grayscale image, row-major, length = width * height. 0 = black, 255 = white. */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type Bitmap = PackedBitmap;

export function createGray(width: number, height: number, fill = 255): GrayImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new RangeError(`Invalid gray image dimensions ${width}x${height}`);
  }
  const data = new Uint8ClampedArray(width * height);
  data.fill(fill);
  return { width, height, data };
}

export function cloneGray(image: GrayImage): GrayImage {
  return { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
}

/** Convert RGBA bytes to grayscale, compositing transparent pixels over white paper. */
export function fromRGBA(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): GrayImage {
  if (rgba.length < width * height * 4) throw new Error("RGBA buffer smaller than width * height * 4");
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = rgba[p + 3] / 255;
    const r = rgba[p] * a + 255 * (1 - a);
    const g = rgba[p + 1] * a + 255 * (1 - a);
    const b = rgba[p + 2] * a + 255 * (1 - a);
    out[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return { width, height, data: out };
}

export function toRGBA(image: GrayImage): Uint8ClampedArray {
  const out = new Uint8ClampedArray(image.width * image.height * 4);
  for (let i = 0, p = 0; i < image.data.length; i++, p += 4) {
    const v = image.data[i];
    out[p] = v;
    out[p + 1] = v;
    out[p + 2] = v;
    out[p + 3] = 255;
  }
  return out;
}

/** Convert any image source (ImageData-like) to GrayImage. */
export function fromImageData(imageData: { width: number; height: number; data: Uint8ClampedArray | Uint8Array }): GrayImage {
  return fromRGBA(imageData.data, imageData.width, imageData.height);
}

/** Pack a grayscale image into a 1-bit bitmap using a fixed threshold. Bit set = black. */
export function toBitmap(image: GrayImage, threshold = 128): PackedBitmap {
  const stride = Math.ceil(image.width / 8);
  const data = new Uint8Array(stride * image.height);
  for (let y = 0; y < image.height; y++) {
    const rowOffset = y * stride;
    const src = y * image.width;
    for (let x = 0; x < image.width; x++) {
      if (image.data[src + x] < threshold) {
        data[rowOffset + (x >> 3)] |= 1 << (7 - (x & 7));
      }
    }
  }
  return { width: image.width, height: image.height, data };
}

export function bitmapToGray(bitmap: PackedBitmap, white = 255, black = 0): GrayImage {
  const out = createGray(bitmap.width, bitmap.height, white);
  const stride = Math.ceil(bitmap.width / 8);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if ((bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) out.data[y * bitmap.width + x] = black;
    }
  }
  return out;
}

/** Render a 1-bit bitmap as RGBA at an integer scale (nearest neighbour). 1 = ink. */
export function bitmapToRGBA(bitmap: PackedBitmap, scale = 1, ink: [number, number, number] = [17, 17, 17], paper: [number, number, number] = [250, 248, 242]): Uint8ClampedArray {
  const outW = bitmap.width * scale;
  const outH = bitmap.height * scale;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const stride = Math.ceil(bitmap.width / 8);
  for (let y = 0; y < outH; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < outW; x++) {
      const sx = Math.floor(x / scale);
      const black = (bitmap.data[sy * stride + (sx >> 3)] >> (7 - (sx & 7))) & 1;
      const c = black ? ink : paper;
      const p = (y * outW + x) * 4;
      out[p] = c[0];
      out[p + 1] = c[1];
      out[p + 2] = c[2];
      out[p + 3] = 255;
    }
  }
  return out;
}

export function countBit(bitmap: PackedBitmap): { black: number; total: number; percent: number } {
  const stride = Math.ceil(bitmap.width / 8);
  let black = 0;
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      if ((bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) black++;
    }
  }
  const total = bitmap.width * bitmap.height;
  return { black, total, percent: total ? (black / total) * 100 : 0 };
}

/** Crop or pad a bitmap to widthPx, anchored horizontally at the left (white padding). */
export function padBitmap(bitmap: PackedBitmap, widthPx: number, minHeight = 0): PackedBitmap {
  const srcStride = Math.ceil(bitmap.width / 8);
  const dstStride = Math.ceil(widthPx / 8);
  const height = Math.max(bitmap.height, minHeight);
  const out = new Uint8Array(dstStride * height);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < Math.min(bitmap.width, widthPx); x++) {
      const bit = (bitmap.data[y * srcStride + (x >> 3)] >> (7 - (x & 7))) & 1;
      if (bit) out[y * dstStride + (x >> 3)] |= 1 << (7 - (x & 7));
    }
  }
  return { width: widthPx, height, data: out };
}
