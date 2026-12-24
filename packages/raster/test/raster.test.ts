import { describe, expect, it } from "vitest";
import {
  adjustBrightness,
  adjustContrast,
  adjustExposure,
  adjustGamma,
  autoContrast,
  bitmapToGray,
  bitmapToRGBA,
  countBit,
  createGray,
  cropGray,
  dither,
  edgeDetect,
  flipHorizontal,
  flipVertical,
  fromRGBA,
  invert,
  packGray4,
  processGrayImage,
  resizeGray,
  rotateGray,
  scaleToWidth,
  sharpen,
  toBitmap,
  trimWhitespace,
  type GrayImage,
} from "../src";

function solid(width: number, height: number, value: number): GrayImage {
  return createGray(width, height, value);
}

function gradient(width: number, height: number): GrayImage {
  const img = createGray(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) img.data[y * width + x] = Math.round((x / (width - 1)) * 255);
  }
  return img;
}

function pixelAt(bitmap: { width: number; height: number; data: Uint8Array }, x: number, y: number): number {
  const stride = Math.ceil(bitmap.width / 8);
  return (bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
}

describe("conversions", () => {
  it("composites transparency over white and converts luminance", () => {
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255, // pure red -> 76
      0, 0, 0, 0, // transparent black -> white
      0, 0, 0, 255, // black
      255, 255, 255, 255, // white
    ]);
    const gray = fromRGBA(rgba, 4, 1);
    expect(gray.data[0]).toBe(76);
    expect(gray.data[1]).toBe(255);
    expect(gray.data[2]).toBe(0);
    expect(gray.data[3]).toBe(255);
  });

  it("packs MSB-first bits where set = black", () => {
    const img = solid(10, 1, 255);
    img.data[0] = 0; // x=0 black
    img.data[9] = 0; // x=9 black
    const bmp = toBitmap(img, 128);
    expect(bmp.data.length).toBe(2);
    expect(pixelAt(bmp, 0, 0)).toBe(1);
    expect(pixelAt(bmp, 1, 0)).toBe(0);
    expect(pixelAt(bmp, 9, 0)).toBe(1);
    expect(bmp.data[0]).toBe(0b10000000);
    expect(bmp.data[1]).toBe(0b01000000);
  });

  it("round-trips bitmap to gray and reports black coverage", () => {
    const img = solid(8, 2, 255);
    img.data[0] = 0;
    img.data[9] = 0;
    const bmp = toBitmap(img);
    const back = bitmapToGray(bmp);
    expect(back.data[0]).toBe(0);
    expect(back.data[1]).toBe(255);
    expect(back.data[9]).toBe(0);
    expect(countBit(bmp).percent).toBe(12.5);
  });

  it("renders preview RGBA at integer scale", () => {
    const bmp = toBitmap(solid(2, 1, 0));
    const rgba = bitmapToRGBA(bmp, 2);
    expect(rgba.length).toBe(4 * 2 * 4);
    expect(rgba[0]).toBeLessThan(50); // ink
  });

  it("packs 4-bit grayscale with high nibble left and 15 = black", () => {
    const img = createGray(2, 1, 255);
    img.data[1] = 0;
    const packed = packGray4(img);
    expect(packed.rows).toBe(1);
    expect(packed.data[0]).toBe(0x0f);
  });
});

describe("image operations", () => {
  it("applies brightness contrast gamma and exposure", () => {
    const img = solid(1, 1, 100);
    expect(adjustBrightness(img, 0.2).data[0]).toBeGreaterThan(100);
    expect(adjustContrast(img, 2).data[0]).toBeLessThan(100);
    expect(adjustGamma(img, 2).data[0]).toBeGreaterThan(100);
    expect(adjustExposure(img, 1).data[0]).toBeGreaterThan(100);
    expect(img.data[0]).toBe(100); // original untouched
  });

  it("inverts and auto-contrasts", () => {
    expect(invert(solid(1, 1, 10)).data[0]).toBe(245);
    const low = solid(4, 1, 100);
    low.data[1] = 150;
    const stretched = autoContrast(low, 0);
    expect(stretched.data[0]).toBe(0);
    expect(stretched.data[1]).toBe(255);
  });

  it("resizes preserving aspect ratio and nearest sampling", () => {
    const img = gradient(4, 2);
    const scaled = scaleToWidth(img, 8);
    expect(scaled.width).toBe(8);
    expect(scaled.height).toBe(4);
    const nearest = resizeGray(img, 2, 1, "nearest");
    expect(nearest.data[0]).toBe(85); // center-sampled x=1
  });

  it("crops, trims, rotates and flips", () => {
    const img = solid(4, 4, 255);
    img.data[5] = 0; // (1,1)
    expect(cropGray(img, 1, 1, 2, 2).data[0]).toBe(0);
    const trimmed = trimWhitespace(img);
    expect(trimmed.width).toBe(1);
    expect(trimmed.height).toBe(1);
    expect(trimmed.data[0]).toBe(0);

    const marker = solid(3, 2, 255);
    marker.data[0] = 0; // (0,0) top-left
    const rotated = rotateGray(marker, 90);
    expect(rotated.width).toBe(2);
    expect(rotated.height).toBe(3);
    expect(rotated.data[1]).toBe(0); // (0,0) -> top-right (1,0)
    expect(rotateGray(rotated, 270).data[0]).toBe(0);
    expect(flipHorizontal(marker).data[2]).toBe(0);
    const original = marker;
    const vflip = flipVertical(original);
    expect(vflip.data[vflip.width * (vflip.height - 1)]).toBe(0);
  });

  it("sharpens and detects edges", () => {
    const img = createGray(4, 4, 255);
    for (let y = 0; y < 4; y++) {
      img.data[y * 4 + 0] = 0;
      img.data[y * 4 + 1] = 0;
    }
    const sharpened = sharpen(img, 1);
    expect(sharpened.data[4 + 1]).toBeLessThanOrEqual(0);
    expect(sharpened.data[4 + 2]).toBeGreaterThanOrEqual(255);
    const edges = edgeDetect(img);
    expect(edges.data[4 + 1]).toBeLessThan(255);
    expect(edges.data[0]).toBe(255);
  });
});

describe("dithering", () => {
  it("fixed threshold produces deterministic bitmaps", () => {
    const img = gradient(16, 1);
    const bmp = dither(img, { algorithm: "threshold", threshold: 128 });
    for (let x = 0; x < 16; x++) {
      expect(pixelAt(bmp, x, 0)).toBe(img.data[x] < 128 ? 1 : 0);
    }
  });

  it("adaptive threshold copes with uneven illumination", () => {
    // Left half dark background, right half light; black text dot on each.
    const img = solid(32, 8, 220);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 16; x++) img.data[y * 32 + x] = 60;
    img.data[2 * 32 + 5] = 0; // dark dot on dark background (still darkest)
    img.data[2 * 32 + 25] = 0; // dark dot on light background
    const bmp = dither(img, { algorithm: "adaptive", windowSize: 7, adaptiveOffset: 6 });
    expect(pixelAt(bmp, 25, 2)).toBe(1);
  });

  it("Bayer and error diffusion conserve approximate tone density", () => {
    const img = solid(64, 64, 128);
    for (const algorithm of ["floyd-steinberg", "atkinson", "bayer", "jarvis-judice-ninke", "stucki"] as const) {
      const bmp = dither(img, { algorithm, threshold: 128 });
      const percent = countBit(bmp).percent;
      expect(percent).toBeGreaterThan(30);
      expect(percent).toBeLessThan(70);
    }
  });

  it("is deterministic for all algorithms", () => {
    const img = gradient(48, 24);
    for (const algorithm of ["threshold", "adaptive", "bayer", "floyd-steinberg", "atkinson", "jarvis-judice-ninke", "stucki"] as const) {
      const a = dither(img, { algorithm });
      const b = dither(img, { algorithm });
      expect(Array.from(a.data)).toEqual(Array.from(b.data));
    }
  });

  it("intensity 0 collapses ordered dithering to a fixed threshold", () => {
    const img = gradient(32, 4);
    const ordered = dither(img, { algorithm: "bayer", intensity: 0, threshold: 128 });
    const fixed = dither(img, { algorithm: "threshold", threshold: 128 });
    expect(Array.from(ordered.data)).toEqual(Array.from(fixed.data));
  });

  it("threshold bias in diffusion darkens output", () => {
    const img = solid(32, 32, 160);
    const normal = dither(img, { algorithm: "floyd-steinberg", threshold: 128 });
    const light = dither(img, { algorithm: "floyd-steinberg", threshold: 200 });
    expect(countBit(light).percent).toBeLessThan(countBit(normal).percent);
  });
});

describe("pipeline", () => {
  it("runs enhancement then dithering at the printer width", () => {
    const img = gradient(200, 100);
    const result = processGrayImage(img, {
      width: 384,
      autoContrast: true,
      contrast: 1.2,
      algorithm: "atkinson",
    });
    expect(result.gray.width).toBe(384);
    expect(result.gray.height).toBe(192);
    expect(result.bitmap.width).toBe(384);
    expect(result.bitmap.height).toBe(192);
  });
});
