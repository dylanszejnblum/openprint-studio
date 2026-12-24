import type { PackedBitmap } from "@openprint/protocol";
import { type GrayImage, createGray } from "@openprint/raster";
import { glyphFor } from "./font";

export type TextAlign = "left" | "center" | "right";

export interface DrawTextOptions {
  scale?: number;
  bold?: boolean;
  align?: TextAlign;
}

/**
 * Small MSB-first 1-bit drawing surface used by the pure-JS document renderer.
 * It grows downward as content is drawn.
 */
export class BitmapCanvas {
  readonly width: number;
  readonly stride: number;
  private rows: Uint8Array[] = [];

  constructor(width: number) {
    if (!Number.isInteger(width) || width <= 0) throw new RangeError(`Invalid canvas width ${width}`);
    this.width = width;
    this.stride = Math.ceil(width / 8);
  }

  get height(): number {
    return this.rows.length;
  }

  private ensure(height: number) {
    while (this.rows.length < height) this.rows.push(new Uint8Array(this.stride));
  }

  setPixel(x: number, y: number, black = true) {
    if (x < 0 || y < 0 || x >= this.width || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    this.ensure(yi + 1);
    const row = this.rows[yi];
    const mask = 1 << (7 - (xi & 7));
    if (black) row[xi >> 3] |= mask;
    else row[xi >> 3] &= ~mask;
  }

  fillRect(x: number, y: number, w: number, h: number, black = true) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.floor(y + h);
    if (x1 <= x0 || y1 <= y0) return;
    this.ensure(y1);
    for (let yy = y0; yy < y1; yy++) {
      const row = this.rows[yy];
      for (let xx = x0; xx < x1; xx++) {
        const mask = 1 << (7 - (xx & 7));
        if (black) row[xx >> 3] |= mask;
        else row[xx >> 3] &= ~mask;
      }
    }
  }

  /** Copy a 1-bit bitmap (bit set = black) at the given origin. */
  drawBitmap(bitmap: PackedBitmap, x: number, y: number) {
    const srcStride = Math.ceil(bitmap.width / 8);
    for (let yy = 0; yy < bitmap.height; yy++) {
      for (let xx = 0; xx < bitmap.width; xx++) {
        const bit = (bitmap.data[yy * srcStride + (xx >> 3)] >> (7 - (xx & 7))) & 1;
        if (bit) this.setPixel(x + xx, y + yy, true);
      }
    }
  }

  /** Draw text with the embedded 8x8 font. y is the top of the first glyph line. */
  drawText(text: string, x: number, y: number, options: DrawTextOptions = {}): number {
    const scale = Math.max(1, Math.floor(options.scale ?? 2));
    const advance = 8 * scale;
    const width = text.length * advance;
    let startX = Math.round(x);
    if (options.align === "center") startX = Math.round(x - width / 2);
    else if (options.align === "right") startX = Math.round(x - width);
    for (let i = 0; i < text.length; i++) {
      const glyph = glyphFor(text[i]);
      const gx = startX + i * advance;
      for (let r = 0; r < 8; r++) {
        const bits = glyph[r] ?? 0;
        if (!bits) continue;
        for (let b = 0; b < 8; b++) {
          if (!((bits >> b) & 1)) continue;
          this.fillRect(gx + b * scale, y + r * scale, scale, scale, true);
          if (options.bold) this.fillRect(gx + b * scale + scale, y + r * scale, 1, scale, true);
        }
      }
    }
    return startX;
  }

  /** Draw a horizontal line of thickness 1..n. */
  horizontalRule(y: number, x0: number, x1: number, thickness = 2) {
    this.fillRect(x0, y, Math.max(0, x1 - x0), thickness, true);
  }

  /** Reserve vertical whitespace (extends the bitmap without drawing ink). */
  padBottom(pixels: number) {
    if (pixels > 0) this.ensure(this.rows.length + Math.ceil(pixels));
  }

  toBitmap(): PackedBitmap {
    const height = Math.max(1, this.rows.length);
    const data = new Uint8Array(this.stride * height);
    for (let y = 0; y < Math.min(height, this.rows.length); y++) data.set(this.rows[y], y * this.stride);
    return { width: this.width, height, data };
  }

  /** 0 = black ink, 255 = white paper (inverse of the usual gray luminance to support preview). */
  toInkGray(): GrayImage {
    const bmp = this.toBitmap();
    const out = createGray(bmp.width, bmp.height, 255);
    for (let y = 0; y < bmp.height; y++) {
      for (let x = 0; x < bmp.width; x++) {
        if ((bmp.data[y * this.stride + (x >> 3)] >> (7 - (x & 7))) & 1) out.data[y * bmp.width + x] = 0;
      }
    }
    return out;
  }
}

/** Width in pixels of a string in the embedded font. */
export function textPixelWidth(text: string, scale = 2): number {
  return text.length * 8 * scale;
}
