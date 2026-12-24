import type { PackedBitmap } from "@openprint/protocol";
import { type DitherAlgorithm, type DitherOptions, dither } from "./dither";
import type { GrayImage } from "./gray";
import {
  adjustBrightness,
  adjustContrast,
  adjustExposure,
  adjustGamma,
  autoContrast,
  invert,
  resizeGray,
  sharpen,
  trimWhitespace,
} from "./ops";

export interface RasterSettings extends DitherOptions {
  /** Target width in dots; image is resized preserving aspect ratio. */
  width?: number;
  brightness?: number;
  contrast?: number;
  gamma?: number;
  exposure?: number;
  sharpness?: number;
  autoContrast?: boolean;
  invert?: boolean;
  trim?: boolean;
}

export interface RasterResult {
  gray: GrayImage;
  bitmap: PackedBitmap;
}

/**
 * Shared enhancement -> dither pipeline. The returned bitmap is exactly what the
 * protocol encoder transmits (the UI preview is rendered from this same bitmap).
 */
export function processGrayImage(source: GrayImage, settings: RasterSettings = {}): RasterResult {
  let gray = source;
  if (settings.width && settings.width !== gray.width) {
    const height = Math.max(1, Math.round((gray.height * settings.width) / gray.width));
    gray = resizeGray(gray, settings.width, height, "bilinear");
  }
  if (settings.trim) gray = trimWhitespace(gray);
  if (settings.autoContrast) gray = autoContrast(gray);
  if (settings.brightness) gray = adjustBrightness(gray, settings.brightness);
  if (settings.contrast !== undefined && settings.contrast !== 1) gray = adjustContrast(gray, settings.contrast);
  if (settings.gamma !== undefined && settings.gamma !== 1) gray = adjustGamma(gray, settings.gamma);
  if (settings.exposure) gray = adjustExposure(gray, settings.exposure);
  if (settings.sharpness) gray = sharpen(gray, settings.sharpness);
  if (settings.invert) gray = invert(gray);
  const bitmap = dither(gray, {
    algorithm: settings.algorithm ?? "atkinson",
    threshold: settings.threshold,
    intensity: settings.intensity,
    windowSize: settings.windowSize,
    adaptiveOffset: settings.adaptiveOffset,
    serpentine: settings.serpentine,
  });
  return { gray, bitmap };
}

export function defaultRasterSettings(): Required<
  Pick<RasterSettings, "algorithm" | "threshold" | "intensity" | "brightness" | "contrast" | "gamma" | "exposure" | "sharpness">
> {
  return {
    algorithm: "atkinson" as DitherAlgorithm,
    threshold: 128,
    intensity: 1,
    brightness: 0,
    contrast: 1,
    gamma: 1,
    exposure: 0,
    sharpness: 0,
  };
}
