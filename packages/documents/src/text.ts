import type { PackedBitmap } from "@openprint/protocol";
import { BitmapCanvas, type TextAlign } from "./canvas";
import { UNICODE_FALLBACK } from "./font";

export interface TextOptions {
  widthPx?: number;
  margin?: number;
  scale?: number;
  lineGap?: number;
  align?: TextAlign;
  bold?: boolean;
  preserveWhitespace?: boolean;
}

/** Replace typographic characters and unsupported code points with readable ASCII glyphs. */
export function normalizeText(text: string): string {
  let out = "";
  for (const char of text.replace(/\r\n?/g, "\n")) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09) {
      out += "    ";
    } else if (code === 0x0a) {
      out += "\n";
    } else if (code >= 0x20 && code < 0x7f) {
      out += char;
    } else if (code < 0x20 || code === 0x7f) {
      // drop other control characters
    } else {
      out += UNICODE_FALLBACK[char] ?? "?";
    }
  }
  return out;
}

/**
 * Word-wrap text to at most maxChars monospace characters per line.
 * Preserves explicit newlines and blank lines; splits overlong words by character.
 */
export function wrapText(text: string, maxChars: number, preserveWhitespace = false): string[] {
  const width = Math.max(1, Math.floor(maxChars));
  const normalized = normalizeText(text);
  const lines: string[] = [];
  for (const rawLine of normalized.split("\n")) {
    if (preserveWhitespace) {
      if (rawLine.length === 0) {
        lines.push("");
        continue;
      }
      for (let i = 0; i < rawLine.length; i += width) lines.push(rawLine.slice(i, i + width));
      continue;
    }
    const trimmed = rawLine.trim();
    if (!trimmed) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of trimmed.split(/\s+/)) {
      if (!word) continue;
      if (!current) {
        if (word.length <= width) {
          current = word;
        } else {
          let rest = word;
          while (rest.length > width) {
            lines.push(rest.slice(0, width));
            rest = rest.slice(width);
          }
          current = rest;
        }
      } else if (current.length + 1 + word.length <= width) {
        current += " " + word;
      } else {
        lines.push(current);
        if (word.length <= width) {
          current = word;
        } else {
          let rest = word;
          while (rest.length > width) {
            lines.push(rest.slice(0, width));
            rest = rest.slice(width);
          }
          current = rest;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export function textWidthPx(text: string, scale = 2): number {
  return normalizeText(text).length * 8 * scale;
}

export function renderText(text: string, options: TextOptions = {}): PackedBitmap {
  const widthPx = options.widthPx ?? 384;
  const margin = options.margin ?? 8;
  const scale = Math.max(1, Math.floor(options.scale ?? 2));
  const lineGap = options.lineGap ?? 4;
  const contentWidth = Math.max(8, widthPx - margin * 2);
  const maxChars = Math.max(1, Math.floor(contentWidth / (8 * scale)));
  const lines = wrapText(text, maxChars, options.preserveWhitespace);
  const lineHeight = 8 * scale + lineGap;
  const canvas = new BitmapCanvas(widthPx);
  let y = margin;
  for (const line of lines) {
    if (line.length > 0) {
      const align: TextAlign = options.align ?? "left";
      const x = align === "left" ? margin : align === "center" ? widthPx / 2 : widthPx - margin;
      canvas.drawText(line, x, y, { scale, bold: options.bold, align });
    }
    y += lineHeight;
  }
  canvas.padBottom(margin);
  return canvas.toBitmap();
}
