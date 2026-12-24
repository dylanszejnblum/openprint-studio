import { cloneGray, createGray, type GrayImage } from "./gray";

function mapPixels(image: GrayImage, fn: (v: number) => number, inPlace = false): GrayImage {
  const out = inPlace ? image : cloneGray(image);
  for (let i = 0; i < out.data.length; i++) out.data[i] = fn(out.data[i]);
  return out;
}

/** brightness delta in [-1, 1]. */
export function adjustBrightness(image: GrayImage, delta: number, inPlace = false): GrayImage {
  const d = delta * 255;
  return mapPixels(image, (v) => v + d, inPlace);
}

/** contrast factor, 1 = unchanged. */
export function adjustContrast(image: GrayImage, factor: number, inPlace = false): GrayImage {
  return mapPixels(image, (v) => (v - 128) * factor + 128, inPlace);
}

/** gamma > 1 brightens midtones, < 1 darkens. */
export function adjustGamma(image: GrayImage, gamma: number, inPlace = false): GrayImage {
  if (!(gamma > 0)) throw new RangeError("gamma must be positive");
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = 255 * Math.pow(i / 255, 1 / gamma);
  return mapPixels(image, (v) => lut[v], inPlace);
}

/** exposure in stops: positive brightens. */
export function adjustExposure(image: GrayImage, stops: number, inPlace = false): GrayImage {
  const factor = Math.pow(2, stops);
  return mapPixels(image, (v) => v * factor, inPlace);
}

export function invert(image: GrayImage, inPlace = false): GrayImage {
  return mapPixels(image, (v) => 255 - v, inPlace);
}

/** Remove transparent/white borders or stretch levels using histogram percentiles. */
export function autoContrast(image: GrayImage, cutoff = 0.005, inPlace = false): GrayImage {
  const hist = new Uint32Array(256);
  for (let i = 0; i < image.data.length; i++) hist[image.data[i]]++;
  const total = image.data.length;
  if (!total) return inPlace ? image : cloneGray(image);
  const lowTarget = total * cutoff;
  const highTarget = total * (1 - cutoff);
  let acc = 0;
  let low = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowTarget && hist[v] > 0) {
      low = v;
      break;
    }
  }
  acc = 0;
  let high = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highTarget && hist[v] > 0) {
      high = v;
      break;
    }
  }
  if (high <= low) return inPlace ? image : cloneGray(image);
  const scale = 255 / (high - low);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = (v - low) * scale;
  return mapPixels(image, (v) => lut[v], inPlace);
}

/** Simple 3x3 box blur. */
export function blur(image: GrayImage, passes = 1): GrayImage {
  const { width, height } = image;
  let src: Uint8ClampedArray = image.data;
  let dst: Uint8ClampedArray = new Uint8ClampedArray(src.length);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            sum += src[yy * width + xx];
            count++;
          }
        }
        dst[y * width + x] = sum / count;
      }
    }
    [src, dst] = [dst, src];
  }
  return { width, height, data: new Uint8ClampedArray(src) };
}

/** Unsharp mask style sharpening; amount 0 = no change, typical 0.5..2. */
export function sharpen(image: GrayImage, amount = 1): GrayImage {
  if (amount === 0) return cloneGray(image);
  const blurred = blur(image, 1);
  const out = createGray(image.width, image.height);
  for (let i = 0; i < out.data.length; i++) {
    out.data[i] = image.data[i] + amount * (image.data[i] - blurred.data[i]);
  }
  return out;
}

/** Sobel edge magnitude. */
export function edgeDetect(image: GrayImage): GrayImage {
  const { width, height } = image;
  const out = createGray(width, height, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        out.data[y * width + x] = 255;
        continue;
      }
      const at = (xx: number, yy: number) => image.data[yy * width + xx];
      const gx =
        -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1) +
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
      const gy =
        -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1) +
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
      const magnitude = Math.hypot(gx, gy);
      out.data[y * width + x] = 255 - Math.min(255, magnitude);
    }
  }
  return out;
}

export type ResampleMode = "bilinear" | "nearest" | "box";

export function resizeGray(
  image: GrayImage,
  width: number,
  height: number,
  mode: ResampleMode = "bilinear",
): GrayImage {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Invalid resize target ${width}x${height}`);
  }
  if (image.width === width && image.height === height) return cloneGray(image);
  const out = createGray(width, height);
  const sx = image.width / width;
  const sy = image.height / height;

  if (mode === "nearest") {
    for (let y = 0; y < height; y++) {
      const srcY = Math.min(image.height - 1, Math.floor((y + 0.5) * sy));
      for (let x = 0; x < width; x++) {
        const srcX = Math.min(image.width - 1, Math.floor((x + 0.5) * sx));
        out.data[y * width + x] = image.data[srcY * image.width + srcX];
      }
    }
    return out;
  }

  if (mode === "box" && sx >= 1 && sy >= 1) {
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        let sum = 0;
        let count = 0;
        for (let yy = y0; yy < y1 && yy < image.height; yy++) {
          for (let xx = x0; xx < x1 && xx < image.width; xx++) {
            sum += image.data[yy * image.width + xx];
            count++;
          }
        }
        out.data[y * width + x] = count ? sum / count : 255;
      }
    }
    return out;
  }

  // Bilinear with pixel-center mapping.
  for (let y = 0; y < height; y++) {
    const fy = Math.min(image.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(image.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(image.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(image.width - 1, x0 + 1);
      const wx = fx - x0;
      const p00 = image.data[y0 * image.width + x0];
      const p10 = image.data[y0 * image.width + x1];
      const p01 = image.data[y1 * image.width + x0];
      const p11 = image.data[y1 * image.width + x1];
      const top = p00 * (1 - wx) + p10 * wx;
      const bottom = p01 * (1 - wx) + p11 * wx;
      out.data[y * width + x] = top * (1 - wy) + bottom * wy;
    }
  }
  return out;
}

/** Scale to a target width, preserving aspect ratio. Returns GrayImage. */
export function scaleToWidth(image: GrayImage, width: number, mode: ResampleMode = "bilinear"): GrayImage {
  const height = Math.max(1, Math.round((image.height * width) / image.width));
  return resizeGray(image, width, height, mode);
}

export function cropGray(image: GrayImage, x: number, y: number, width: number, height: number): GrayImage {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const w = Math.max(1, Math.min(image.width - x0, Math.floor(width)));
  const h = Math.max(1, Math.min(image.height - y0, Math.floor(height)));
  const out = createGray(w, h);
  for (let yy = 0; yy < h; yy++) {
    out.data.set(image.data.subarray((y0 + yy) * image.width + x0, (y0 + yy) * image.width + x0 + w), yy * w);
  }
  return out;
}

/** Remove uniform white borders. */
export function trimWhitespace(image: GrayImage, padding = 0, threshold = 250): GrayImage {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[y * image.width + x] < threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return cloneGray(image);
  const x = Math.max(0, minX - padding);
  const y = Math.max(0, minY - padding);
  const w = Math.min(image.width, maxX + 1 + padding) - x;
  const h = Math.min(image.height, maxY + 1 + padding) - y;
  return cropGray(image, x, y, w, h);
}

/** Rotate clockwise by 0/90/180/270 degrees. */
export function rotateGray(image: GrayImage, degrees: number): GrayImage {
  const deg = ((degrees % 360) + 360) % 360;
  const { width, height, data } = image;
  if (deg === 0) return cloneGray(image);
  if (deg === 180) {
    const out = createGray(width, height);
    for (let i = 0; i < data.length; i++) out.data[i] = data[data.length - 1 - i];
    return out;
  }
  if (deg === 90) {
    const out = createGray(height, width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // (x,y) -> (height-1-y, x)
        out.data[x * height + (height - 1 - y)] = data[y * width + x];
      }
    }
    return out;
  }
  if (deg === 270) {
    const out = createGray(height, width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // (x,y) -> (y, width-1-x)
        out.data[(width - 1 - x) * height + y] = data[y * width + x];
      }
    }
    return out;
  }
  throw new RangeError("Rotation must be a multiple of 90 degrees");
}

export function flipHorizontal(image: GrayImage): GrayImage {
  const out = createGray(image.width, image.height);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      out.data[y * image.width + x] = image.data[y * image.width + (image.width - 1 - x)];
    }
  }
  return out;
}

export function flipVertical(image: GrayImage): GrayImage {
  const out = createGray(image.width, image.height);
  for (let y = 0; y < image.height; y++) {
    out.data.set(image.data.subarray((image.height - 1 - y) * image.width, (image.height - y) * image.width), y * image.width);
  }
  return out;
}

/** Stack images vertically, centered, on a white canvas of the given width. */
export function composeVertical(images: GrayImage[], width: number, gap = 16, background = 255): GrayImage {
  const usable = images.map((img) => (img.width === width ? img : scaleToWidth(img, width, "box")));
  const height = usable.reduce((n, img) => n + img.height, 0) + Math.max(0, usable.length - 1) * gap;
  const out = createGray(width, Math.max(1, height), background);
  let y = 0;
  for (const img of usable) {
    for (let yy = 0; yy < img.height; yy++) {
      out.data.set(img.data.subarray(yy * img.width, (yy + 1) * img.width), (y + yy) * width);
    }
    y += img.height + gap;
  }
  return out;
}

/** Reduce to a limited palette using nearest level, used by pixel-art conversion. */
export function posterize(image: GrayImage, levels: number): GrayImage {
  const n = Math.max(2, Math.min(256, Math.floor(levels)));
  return mapPixels(image, (v) => Math.round((Math.round((v / 255) * (n - 1)) / (n - 1)) * 255));
}
