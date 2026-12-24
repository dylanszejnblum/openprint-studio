import { decompressFrames, parseGIF } from "gifuct-js";

export interface DecodedGifFrame {
  index: number;
  delayMs: number;
  imageData: ImageData;
  dataUrl: string;
}

export interface DecodedGif {
  width: number;
  height: number;
  frames: DecodedGifFrame[];
}

/**
 * Decode all GIF frames locally with gifuct-js, honouring frame disposal and transparency.
 * Limits: first 120 frames, 1024x1024 output, to keep memory bounded.
 */
export function decodeGif(buffer: ArrayBuffer): DecodedGif {
  const gif = parseGIF(buffer);
  const rawFrames = decompressFrames(gif, true);
  const width = Math.max(1, Math.min(1024, gif.lsd.width));
  const height = Math.max(1, Math.min(1024, gif.lsd.height));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is not available");

  const working = new Uint8ClampedArray(width * height * 4);
  // Start with a white background so transparent GIF regions print as paper white.
  for (let i = 0; i < working.length; i += 4) {
    working[i] = 255;
    working[i + 1] = 255;
    working[i + 2] = 255;
    working[i + 3] = 255;
  }
  let savedBeforeDispose: Uint8ClampedArray | null = null;
  let previousRect: { x: number; y: number; w: number; h: number; disposal: number } | null = null;
  const frames: DecodedGifFrame[] = [];

  rawFrames.slice(0, 120).forEach((frame, index) => {
    // Apply the previous frame's disposal method before drawing this one.
    if (previousRect) {
      if (previousRect.disposal === 2) {
        for (let y = previousRect.y; y < previousRect.y + previousRect.h && y < height; y++) {
          for (let x = previousRect.x; x < previousRect.x + previousRect.w && x < width; x++) {
            const p = (y * width + x) * 4;
            working[p] = 255;
            working[p + 1] = 255;
            working[p + 2] = 255;
            working[p + 3] = 255;
          }
        }
      } else if (previousRect.disposal === 3 && savedBeforeDispose) {
        working.set(savedBeforeDispose);
      }
    }
    const preserveForNext = frame.disposalType === 3 ? working.slice() : null;
    const { top, left, width: fw, height: fh } = frame.dims;
    const patch = frame.patch;
    for (let y = 0; y < fh; y++) {
      const dy = top + y;
      if (dy < 0 || dy >= height) continue;
      for (let x = 0; x < fw; x++) {
        const dx = left + x;
        if (dx < 0 || dx >= width) continue;
        const sp = (y * fw + x) * 4;
        if (patch[sp + 3] === 0) continue; // transparent patch pixel
        const dp = (dy * width + dx) * 4;
        working[dp] = patch[sp];
        working[dp + 1] = patch[sp + 1];
        working[dp + 2] = patch[sp + 2];
        working[dp + 3] = 255;
      }
    }
    const imageData = new ImageData(new Uint8ClampedArray(working), width, height);
    ctx.putImageData(imageData, 0, 0);
    frames.push({
      index,
      delayMs: Math.max(20, Math.round((frame.delay || 10) * 10)),
      imageData,
      dataUrl: canvas.toDataURL("image/png"),
    });
    savedBeforeDispose = preserveForNext;
    previousRect = { x: left, y: top, w: fw, h: fh, disposal: frame.disposalType };
  });

  return { width, height, frames };
}

export function isGifFile(file: File): boolean {
  return file.type === "image/gif" || /\.gif$/i.test(file.name);
}
