import type { PackedBitmap } from "@openprint/protocol";
import qrcode from "qrcode-generator";
import { BitmapCanvas } from "./canvas";
import { CODE128_PATTERNS } from "./code128-patterns";

export const CODE128_START_B = 104;
export const CODE128_STOP = "1100011101011"; // 13 modules, 2 termination bars

export interface Code128Result {
  text: string;
  values: number[];
  checksum: number;
  modules: string;
}

/**
 * Encode printable ASCII (0x20-0x7E) as Code 128B.
 * Rejects anything outside the Code Set B range instead of silently dropping characters.
 */
export function encodeCode128B(text: string): Code128Result {
  if (!text) throw new Error("Barcode text cannot be empty");
  const codes: number[] = [];
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 32 || code > 126) {
      throw new Error(`Code 128B supports printable ASCII only (character U+${code.toString(16).toUpperCase()} is not supported)`);
    }
    codes.push(code - 32);
  }
  let sum = CODE128_START_B;
  codes.forEach((value, index) => {
    sum += value * (index + 1);
  });
  const checksum = sum % 103;
  const values = [CODE128_START_B, ...codes, checksum];
  let modules = "";
  for (const value of values) {
    const pattern = CODE128_PATTERNS[value];
    if (!pattern) throw new Error(`Missing Code 128 pattern for value ${value}`);
    modules += pattern;
  }
  modules += CODE128_STOP;
  return { text, values, checksum, modules };
}

export interface BarcodeOptions {
  widthPx?: number;
  margin?: number;
  barHeight?: number;
  showText?: boolean;
  textScale?: number;
}

/** Render a Code 128B barcode into an MSB-first 1-bit bitmap. */
export function renderBarcode(text: string, options: BarcodeOptions = {}): PackedBitmap {
  const widthPx = options.widthPx ?? 384;
  const margin = options.margin ?? 8;
  const barHeight = options.barHeight ?? 64;
  const showText = options.showText ?? true;
  const textScale = options.textScale ?? 2;
  const { modules } = encodeCode128B(text);
  const available = widthPx - margin * 2;
  const moduleWidth = Math.floor(available / modules.length);
  if (moduleWidth < 1) {
    throw new Error(`Barcode data is too long for ${widthPx}px at 1px per module (${modules.length} modules needed)`);
  }
  const barcodeWidth = modules.length * moduleWidth;
  const startX = margin + Math.floor((available - barcodeWidth) / 2);
  const canvas = new BitmapCanvas(widthPx);
  let y = margin;
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] === "1") canvas.fillRect(startX + i * moduleWidth, y, moduleWidth, barHeight, true);
  }
  y += barHeight + 8;
  if (showText) {
    const label = text.length * 8 * textScale <= available ? text : text.slice(0, Math.floor(available / (8 * textScale)));
    canvas.drawText(label, widthPx / 2, y, { scale: textScale, align: "center" });
    y += 8 * textScale;
  }
  canvas.padBottom(margin);
  void y;
  return canvas.toBitmap();
}

export interface QROptions {
  widthPx?: number;
  errorCorrection?: "L" | "M" | "Q" | "H";
  /** Quiet zone in modules (default 4, required by the QR spec). */
  quietModules?: number;
}

/** Encode text as a QR code and return a square 1-bit bitmap. */
export function renderQR(text: string, options: QROptions = {}): PackedBitmap {
  if (!text) throw new Error("QR content cannot be empty");
  const targetWidth = options.widthPx ?? 280;
  const quiet = Math.max(0, options.quietModules ?? 4);
  const qr = qrcode(0, options.errorCorrection ?? "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const total = n + quiet * 2;
  const scale = Math.max(1, Math.floor(targetWidth / total));
  const size = total * scale;
  const canvas = new BitmapCanvas(size);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (qr.isDark(row, col)) {
        canvas.fillRect((col + quiet) * scale, (row + quiet) * scale, scale, scale, true);
      }
    }
  }
  // Ensure the full square exists even when the bottom edge is white.
  canvas.padBottom(size - canvas.height);
  return canvas.toBitmap();
}
