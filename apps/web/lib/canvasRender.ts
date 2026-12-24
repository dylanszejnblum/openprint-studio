import type { PackedBitmap } from "@openprint/protocol";
import {
  bitmapToRGBA,
  createGray,
  fromRGBA,
  type GrayImage,
  resizeGray,
  trimWhitespace,
} from "@openprint/raster";
import { htmlToText, markdownToBlocks, renderBarcode, renderQR } from "@openprint/documents";
import type { TemplateBlock } from "@openprint/templates";

export type FontChoice = "sans" | "mono" | "serif";

export interface TypographySettings {
  font: FontChoice;
  /** Body font size in raster pixels at 384 px width. */
  fontSize: number;
  /** Line height multiplier. */
  lineHeight: number;
  /** Horizontal margin in raster pixels. */
  margin: number;
  /** Optional footer printed at the end of every composition. */
  footer: string;
}

export const DEFAULT_TYPOGRAPHY: TypographySettings = {
  font: "sans",
  fontSize: 15,
  lineHeight: 1.45,
  margin: 14,
  footer: "",
};

export const FONT_STACKS: Record<FontChoice, string> = {
  sans: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
};

/** Blocks arrive from templates, generators, imports and the composer; fields are read defensively. */
export type RenderBlock = Partial<TemplateBlock> & {
  type: string;
  [key: string]: unknown;
};

export interface ComposeResult {
  gray: GrayImage;
  warnings: string[];
  textPreview: string;
}

function fieldText(block: RenderBlock, ...keys: string[]): string {
  for (const key of keys) {
    const value = block[key];
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
  }
  return "";
}

function fieldNumber(block: RenderBlock, key: string, fallback: number): number {
  const value = block[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function alignOf(block: RenderBlock): CanvasTextAlign {
  const align = block.align;
  return align === "center" || align === "right" ? align : "left";
}

function fontString(size: number, family: FontChoice, weight: number | string = 400, italic = false): string {
  return `${italic ? "italic " : ""}${weight} ${size}px ${FONT_STACKS[family]}`;
}

const imageCache = new Map<string, Promise<HTMLImageElement>>();

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => {
      imageCache.delete(src);
      reject(new Error("Could not load image"));
    };
    img.src = src;
  });
  imageCache.set(src, promise);
  return promise;
}

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<\s*script[\s\S]*?<\s*\/\s*script\s*>/gi, "")
    .replace(/<\s*foreignObject[\s\S]*?<\s*\/\s*foreignObject\s*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, "")
    .replace(/(href|xlink:href)\s*=\s*("\s*(?:javascript|data:text\/html)[^"]*"|'\s*(?:javascript|data:text\/html)[^']*')/gi, "");
}

function parseSvgAspect(svg: string): { width: number; height: number } | null {
  const viewBox = /viewBox\s*=\s*["']\s*([-\d.]+)[ ,]+([-\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)\s*["']/i.exec(svg);
  if (viewBox) {
    const w = parseFloat(viewBox[3]);
    const h = parseFloat(viewBox[4]);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  const width = /\bwidth\s*=\s*["']([\d.]+)(px)?["']/i.exec(svg);
  const height = /\bheight\s*=\s*["']([\d.]+)(px)?["']/i.exec(svg);
  if (width && height) {
    const w = parseFloat(width[1]);
    const h = parseFloat(height[1]);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

/** Rasterize an SVG string to grayscale at the target width. Scripts and inline event handlers are stripped first. */
export async function renderSvgToGray(svg: string, widthPx = 384): Promise<GrayImage> {
  if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg\b/i.test(svg)) {
    throw new Error("Input is not an SVG document");
  }
  if (svg.length > 4_000_000) throw new Error("SVG is too large");
  const clean = sanitizeSvg(svg);
  const blob = new Blob([clean], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode SVG"));
      el.src = url;
    });
    const aspect = parseSvgAspect(svg);
    const naturalW = img.naturalWidth || aspect?.width || 300;
    const naturalH = img.naturalHeight || aspect?.height || 150;
    const width = Math.max(8, Math.round(widthPx));
    const height = Math.max(8, Math.round((naturalH / naturalW) * width));
    if (height > 12000) throw new Error("SVG is too tall to print");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas is not available");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return fromRGBA(imageData.data, width, height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Load an image (data URL, blob URL, or same-origin URL) into gray + original ImageData. */
export async function loadImageSource(source: string | Blob): Promise<{ gray: GrayImage; imageData: ImageData; width: number; height: number }> {
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  const shouldRevoke = typeof source !== "string";
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = url;
    });
    const maxDim = 4096;
    let w = img.naturalWidth || 1;
    let h = img.naturalHeight || 1;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas is not available");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    return { gray: fromRGBA(imageData.data, w, h), imageData, width: w, height: h };
  } finally {
    if (shouldRevoke) URL.revokeObjectURL(url);
  }
}

interface LayoutOp {
  kind: "text" | "line" | "rect" | "image" | "bitmap";
  x: number;
  y: number;
  text?: string;
  font?: string;
  color?: string;
  align?: CanvasTextAlign;
  x2?: number;
  y2?: number;
  w?: number;
  h?: number;
  lineWidth?: number;
  img?: HTMLImageElement;
  bitmap?: PackedBitmap;
}

class CanvasLayout {
  ops: LayoutOp[] = [];
  warnings: string[] = [];
  preview: string[] = [];
  y: number;

  constructor(
    private readonly scratch: CanvasRenderingContext2D,
    readonly width: number,
    private readonly typography: TypographySettings,
    private readonly images: Map<string, HTMLImageElement | null>,
    private readonly now: Date,
  ) {
    this.y = typography.margin;
  }

  get contentWidth(): number {
    return this.width - this.typography.margin * 2;
  }

  private measure(text: string, font: string): number {
    this.scratch.font = font;
    return this.scratch.measureText(text).width;
  }

  private wrap(text: string, font: string, maxWidth: number, preserveWhitespace: boolean): string[] {
    this.scratch.font = font;
    const normalized = text
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "    ")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    const lines: string[] = [];
    for (const raw of normalized.split("\n")) {
      if (preserveWhitespace) {
        if (!raw) {
          lines.push("");
          continue;
        }
        let current = "";
        for (const ch of raw) {
          const test = current + ch;
          if (current && this.scratch.measureText(test).width > maxWidth) {
            lines.push(current);
            current = ch;
          } else {
            current = test;
          }
        }
        lines.push(current);
        continue;
      }
      const trimmed = raw.trim();
      if (!trimmed) {
        lines.push("");
        continue;
      }
      let current = "";
      for (const word of trimmed.split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word;
        if (this.scratch.measureText(candidate).width <= maxWidth) {
          current = candidate;
          continue;
        }
        if (current) {
          lines.push(current);
          current = "";
        }
        if (this.scratch.measureText(word).width <= maxWidth) {
          current = word;
          continue;
        }
        let piece = "";
        for (const ch of word) {
          const test = piece + ch;
          if (piece && this.scratch.measureText(test).width > maxWidth) {
            lines.push(piece);
            piece = ch;
          } else {
            piece = test;
          }
        }
        current = piece;
      }
      if (current) lines.push(current);
    }
    return lines;
  }

  addTextBlock(
    text: string,
    options: {
      size?: number;
      family?: FontChoice;
      weight?: number | string;
      italic?: boolean;
      align?: CanvasTextAlign;
      x?: number;
      width?: number;
      preserveWhitespace?: boolean;
      lineHeight?: number;
      gapAfter?: number;
      color?: string;
    } = {},
  ): number {
    const size = Math.max(7, options.size ?? this.typography.fontSize);
    const family = options.family ?? this.typography.font;
    const font = fontString(size, family, options.weight ?? 400, options.italic ?? false);
    const x = options.x ?? this.typography.margin;
    const width = options.width ?? this.contentWidth;
    const align = options.align ?? "left";
    const lineHeight = Math.round(size * (options.lineHeight ?? this.typography.lineHeight));
    const lines = this.wrap(text, font, width, options.preserveWhitespace ?? false);
    const startY = this.y;
    for (const line of lines) {
      if (line.length > 0) {
        const drawX = align === "left" ? x : align === "center" ? x + width / 2 : x + width;
        this.ops.push({ kind: "text", text: line, x: drawX, y: this.y, font, color: options.color ?? "#000", align });
      }
      this.y += lineHeight;
    }
    this.y += options.gapAfter ?? 0;
    if (text.trim()) this.preview.push(text);
    return this.y - startY;
  }

  addLine(x1: number, y1: number, x2: number, y2: number, lineWidth = 1, color = "#000") {
    this.ops.push({ kind: "line", x: x1, y: y1, x2, y2, lineWidth, color });
  }

  addRect(x: number, y: number, w: number, h: number, color = "#000") {
    this.ops.push({ kind: "rect", x, y, w, h, color });
  }

  addBitmap(bitmap: PackedBitmap, x: number, y: number, gapAfter = 10) {
    this.ops.push({ kind: "bitmap", bitmap, x, y });
    this.y = y + bitmap.height + gapAfter;
  }

  private drawChecklistRow(label: string, checked: boolean) {
    const box = Math.max(12, Math.round(this.typography.fontSize * 0.95));
    const top = this.y + 2;
    const x = this.typography.margin;
    const t = 1.6;
    this.addRect(x, top, box, t);
    this.addRect(x, top + box - t, box, t);
    this.addRect(x, top, t, box);
    this.addRect(x + box - t, top, t, box);
    if (checked) {
      this.addLine(x + box * 0.22, top + box * 0.52, x + box * 0.44, top + box * 0.75, 1.8);
      this.addLine(x + box * 0.44, top + box * 0.75, x + box * 0.8, top + box * 0.22, 1.8);
    }
    const startY = this.y;
    const used = this.addTextBlock(label, {
      x: x + box + 9,
      width: this.contentWidth - box - 9,
      gapAfter: 2,
    });
    if (used < box + 5) this.y = startY + box + 5;
    this.preview.push(`${checked ? "[x]" : "[ ]"} ${label}`);
  }

  private placeholderBlock(label: string) {
    const h = 48;
    const top = this.y;
    const x = this.typography.margin;
    const w = this.contentWidth;
    this.addRect(x, top, w, 1.5);
    this.addRect(x, top + h - 1.5, w, 1.5);
    this.addRect(x, top, 1.5, h);
    this.addRect(x + w - 1.5, top, 1.5, h);
    this.addTextBlock(label, {
      size: Math.max(10, this.typography.fontSize * 0.8),
      align: "center",
      gapAfter: 0,
    });
    this.y = Math.max(this.y, top + h) + 10;
    this.preview.push(label);
  }

  layoutBlocks(blocks: RenderBlock[]) {
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      this.layoutBlock(block);
    }
  }

  private layoutBlock(block: RenderBlock) {
    const type = block.type;
    const body = this.typography.fontSize;
    switch (type) {
      case "heading": {
        const level = Math.max(1, Math.min(6, Math.floor(fieldNumber(block, "level", 2))));
        const factor = level <= 1 ? 1.85 : level === 2 ? 1.5 : 1.25;
        const size = Math.min(body * 2.4, body * factor);
        this.addTextBlock(fieldText(block, "text", "content"), {
          size,
          weight: 700,
          align: alignOf(block),
          lineHeight: Math.min(this.typography.lineHeight, 1.25),
          gapAfter: Math.round(body * 0.6),
        });
        break;
      }
      case "paragraph": {
        this.addTextBlock(fieldText(block, "text", "content"), {
          align: alignOf(block),
          weight: block.bold === true ? 700 : 400,
          gapAfter: Math.round(body * 0.55),
        });
        break;
      }
      case "markdown": {
        const blocks = markdownToBlocks(fieldText(block, "text", "markdown", "content")) as RenderBlock[];
        this.layoutBlocks(blocks);
        this.y += 3;
        break;
      }
      case "html": {
        const text = htmlToText(fieldText(block, "html", "text", "content"));
        this.addTextBlock(text, { gapAfter: Math.round(body * 0.55) });
        break;
      }
      case "code":
      case "terminal": {
        const text = fieldText(block, "text", "content");
        const language = fieldText(block, "language");
        const prompt = fieldText(block, "prompt");
        const label = type === "terminal" ? "TERMINAL" : language ? language.toUpperCase() : "CODE";
        this.addTextBlock(label, {
          family: "mono",
          size: Math.max(9, body * 0.66),
          weight: 700,
          gapAfter: 2,
        });
        const startY = this.y;
        const bodyText = type === "terminal" && prompt ? `${prompt} ${text}` : text;
        this.addTextBlock(bodyText, {
          family: "mono",
          size: Math.max(9, body * 0.8),
          x: this.typography.margin + 10,
          width: this.contentWidth - 10,
          preserveWhitespace: true,
          lineHeight: 1.5,
          gapAfter: 0,
        });
        this.addRect(this.typography.margin, startY, 2, Math.max(2, this.y - startY - Math.round(body * 0.5)));
        this.y += Math.round(body * 0.65);
        break;
      }
      case "table": {
        this.layoutTable(block);
        break;
      }
      case "chart": {
        const title = fieldText(block, "title");
        if (title) this.addTextBlock(title, { weight: 700, gapAfter: Math.round(body * 0.3) });
        const values = Array.isArray(block.values) ? block.values.map((v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0)) : [];
        const labels = Array.isArray(block.labels) ? block.labels.map(String) : [];
        if (!values.length) {
          this.addTextBlock("(empty chart)", { gapAfter: Math.round(body * 0.5) });
          break;
        }
        const max = Math.max(...values, 1);
        const labelW = Math.min(this.contentWidth * 0.34, 110);
        const valueW = 44;
        const barW = Math.max(10, this.contentWidth - labelW - valueW - 12);
        const size = Math.max(10, body * 0.82);
        const rowH = Math.round(size * 1.7);
        for (let i = 0; i < values.length; i++) {
          const label = labels[i] ?? `${i + 1}`;
          const y = this.y;
          this.ops.push({
            kind: "text",
            text: label.slice(0, 24),
            x: this.typography.margin,
            y: y + (rowH - size) / 2,
            font: fontString(size, "sans", 500),
            color: "#000",
            align: "left",
          });
          const h = Math.max(4, Math.round(size * 0.85));
          const by = y + Math.round((rowH - h) / 2);
          this.addRect(this.typography.margin + labelW, by, Math.max(2, (values[i] / max) * barW), h);
          this.ops.push({
            kind: "text",
            text: String(values[i]),
            x: this.typography.margin + labelW + barW + 10,
            y: y + (rowH - size) / 2,
            font: fontString(size, "mono", 500),
            color: "#000",
            align: "left",
          });
          this.y += rowH;
        }
        this.y += Math.round(body * 0.5);
        this.preview.push(title ? `${title}: ${values.join(", ")}` : values.join(", "));
        break;
      }
      case "qr": {
        const content = fieldText(block, "content", "text", "value");
        if (!content) break;
        const size = Math.max(80, Math.min(this.contentWidth, Math.round(fieldNumber(block, "size", 210))));
        try {
          const qr = renderQR(content, { widthPx: size, errorCorrection: "M" });
          const x = this.typography.margin + Math.floor((this.contentWidth - qr.width) / 2);
          this.addBitmap(qr, x, this.y, 6);
          const label = fieldText(block, "label");
          if (label) {
            this.addTextBlock(label, { align: "center", size: Math.max(10, body * 0.72), gapAfter: Math.round(body * 0.5) });
          }
          this.preview.push(`[QR] ${content}`);
        } catch (error) {
          this.warnings.push(`QR code failed: ${error instanceof Error ? error.message : String(error)}`);
          this.addTextBlock(content, { gapAfter: Math.round(body * 0.5) });
        }
        break;
      }
      case "barcode": {
        const content = fieldText(block, "content", "text", "value");
        if (!content) break;
        try {
          const barcode = renderBarcode(content, {
            widthPx: this.width,
            margin: this.typography.margin,
            barHeight: Math.max(28, Math.min(140, Math.round(fieldNumber(block, "height", 62)))),
            textScale: 2,
          });
          this.addBitmap(barcode, 0, this.y, 6);
          const label = fieldText(block, "label");
          if (label) this.addTextBlock(label, { align: "center", size: Math.max(10, body * 0.72), gapAfter: Math.round(body * 0.5) });
          this.preview.push(`[Barcode] ${content}`);
        } catch (error) {
          this.warnings.push(`Barcode failed: ${error instanceof Error ? error.message : String(error)}`);
          this.addTextBlock(content, { gapAfter: Math.round(body * 0.5) });
        }
        break;
      }
      case "divider": {
        this.y += 4;
        this.addLine(this.typography.margin, this.y, this.width - this.typography.margin, this.y, 1.5);
        this.y += Math.max(10, Math.round(body * 0.75));
        this.preview.push("────────");
        break;
      }
      case "checkbox": {
        this.drawChecklistRow(fieldText(block, "label", "text", "content"), block.checked === true);
        break;
      }
      case "checklist": {
        const title = fieldText(block, "title");
        if (title) this.addTextBlock(title, { weight: 700, gapAfter: Math.round(body * 0.35) });
        const items = Array.isArray(block.items) ? block.items : [];
        if (!items.length) this.warnings.push("Checklist has no items");
        for (const raw of items) {
          if (!raw || typeof raw !== "object") continue;
          const item = raw as { text?: unknown; label?: unknown; checked?: unknown };
          const label = typeof item.text === "string" ? item.text : typeof item.label === "string" ? item.label : "";
          this.drawChecklistRow(label, item.checked === true);
        }
        this.y += 3;
        break;
      }
      case "signature": {
        const label = fieldText(block, "label", "name") || "Signature";
        const name = fieldText(block, "name");
        this.addTextBlock(label, { size: Math.max(10, body * 0.8), gapAfter: 4 });
        this.y += Math.round(body * 1.2);
        this.addLine(this.typography.margin, this.y, this.typography.margin + Math.min(this.contentWidth, 240), this.y, 1);
        this.y += 8;
        this.addTextBlock(name, { size: Math.max(10, body * 0.8), gapAfter: Math.round(body * 0.6) });
        this.preview.push(`[Signature] ${label}`);
        break;
      }
      case "datetime": {
        const pad = (n: number) => String(n).padStart(2, "0");
        const d = this.now;
        const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const fmt = fieldText(block, "format") || "datetime";
        const value = fieldText(block, "value") || (fmt === "date" ? date : fmt === "time" ? time : fmt === "iso" ? `${date}T${time}` : `${date} ${time}`);
        const label = fieldText(block, "label");
        if (label) this.addTextBlock(label, { size: Math.max(10, body * 0.72), gapAfter: 1 });
        this.addTextBlock(value, { align: alignOf(block), gapAfter: Math.round(body * 0.55) });
        break;
      }
      case "equation": {
        const expr = fieldText(block, "expression", "text", "content", "value").replace(/^\$+|\$+$/g, "").trim();
        this.addTextBlock(expr, {
          align: "center",
          family: this.typography.font === "mono" ? "mono" : "serif",
          italic: true,
          size: body * 1.15,
          gapAfter: Math.round(body * 0.6),
        });
        break;
      }
      case "spacer": {
        this.y += Math.max(0, Math.min(3000, Math.round(fieldNumber(block, "height", 16))));
        break;
      }
      case "image":
      case "pdf_excerpt":
      case "freehand": {
        const bitmap = block.bitmap;
        if (bitmap && typeof bitmap === "object" && Array.isArray(bitmap) === false) {
          const bmp = bitmap as PackedBitmap;
          if (bmp.width > 0 && bmp.height > 0 && bmp.data && bmp.data.length >= Math.ceil(bmp.width / 8) * bmp.height) {
            const x = this.typography.margin + Math.max(0, Math.floor((this.contentWidth - bmp.width) / 2));
            this.addBitmap(bmp, x, this.y, 10);
            this.preview.push(`[${type} ${bmp.width}x${bmp.height}]`);
            break;
          }
        }
        const src = fieldText(block, "src");
        if (src) {
          const img = this.images.get(src);
          if (img && img.naturalWidth > 0) {
            const w = Math.min(this.contentWidth, img.naturalWidth);
            const h = (img.naturalHeight / img.naturalWidth) * w;
            const x = this.typography.margin + Math.floor((this.contentWidth - w) / 2);
            this.ops.push({ kind: "image", img, x, y: this.y, w, h });
            this.y += h + 10;
            this.preview.push(`[image ${Math.round(w)}x${Math.round(h)}]`);
            break;
          }
        }
        const label = fieldText(block, "alt", "label", "text", "title", "src") || type;
        this.warnings.push(`${type} block has no renderable bitmap or image source; rendered a placeholder`);
        this.placeholderBlock(`[${type}: ${label}]`);
        break;
      }
      default: {
        const text = fieldText(block, "text", "content", "html");
        this.warnings.push(`Unsupported block type "${type}"${text ? " rendered as text" : " skipped"}`);
        if (text) this.addTextBlock(text, { gapAfter: Math.round(body * 0.55) });
      }
    }
  }

  private layoutTable(block: RenderBlock) {
    const body = Math.max(10, this.typography.fontSize * 0.88);
    const font = fontString(body, "sans", 400);
    const boldFont = fontString(body, "sans", 650);
    let columns = Array.isArray(block.columns) ? block.columns.map((c) => String(c)) : [];
    const rows = Array.isArray(block.rows) ? block.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : [])) : [];
    if (!columns.length && rows.length) columns = rows[0].map((_, i) => `Column ${i + 1}`);
    if (!columns.length) return;
    const pad = 10;
    const widths = columns.map((col, i) => {
      let max = this.measure(col, boldFont);
      for (const row of rows) max = Math.max(max, this.measure(row[i] ?? "", font));
      return Math.ceil(max) + pad;
    });
    const total = widths.reduce((a, b) => a + b, 0) + 1;
    const lineH = Math.round(body * 1.55);
    const startY = this.y;

    if (total <= this.contentWidth) {
      let x = this.typography.margin;
      for (let c = 0; c < columns.length; c++) {
        this.ops.push({ kind: "text", text: columns[c], x, y: this.y, font: boldFont, color: "#000", align: "left" });
        x += widths[c];
      }
      this.y += lineH;
      this.addLine(this.typography.margin, this.y - 2, this.typography.margin + Math.min(this.contentWidth, total), this.y - 2, 1);
      for (const row of rows) {
        x = this.typography.margin;
        for (let c = 0; c < columns.length; c++) {
          const text = row[c] ?? "";
          const maxW = widths[c] - pad;
          let display = text;
          while (display.length > 1 && this.measure(display, font) > maxW) display = display.slice(0, -2) + "…";
          this.ops.push({ kind: "text", text: display, x, y: this.y, font, color: "#000", align: "left" });
          x += widths[c];
        }
        this.y += lineH;
      }
      this.y += 4;
      this.preview.push(`${columns.join(" | ")}\n${rows.map((r) => r.join(" | ")).join("\n")}`);
      return;
    }

    // Narrow paper fallback: key/value rows.
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < columns.length; c++) {
        this.addTextBlock(`${columns[c]}: ${rows[r][c] ?? ""}`, { size: body, gapAfter: 1 });
      }
      if (r < rows.length - 1) {
        this.addLine(this.typography.margin, this.y, this.width - this.typography.margin, this.y, 0.8);
        this.y += 6;
      }
    }
    this.y += 4;
    this.preview.push(`${columns.join(" | ")}\n${rows.map((r) => r.join(" | ")).join("\n")}`);
    void startY;
  }

  paint(ctx: CanvasRenderingContext2D) {
    const bitmapCanvases = new WeakMap<PackedBitmap, HTMLCanvasElement>();
    const bitmapCanvas = (bitmap: PackedBitmap): HTMLCanvasElement => {
      let cached = bitmapCanvases.get(bitmap);
      if (cached) return cached;
      cached = drawableFromPackedBitmap(bitmap);
      bitmapCanvases.set(bitmap, cached);
      return cached;
    };
    for (const op of this.ops) {
      if (op.kind === "text") {
        ctx.font = op.font ?? "14px sans-serif";
        ctx.fillStyle = op.color ?? "#000";
        ctx.textAlign = op.align ?? "left";
        ctx.textBaseline = "top";
        ctx.fillText(op.text ?? "", op.x, op.y);
      } else if (op.kind === "line") {
        ctx.strokeStyle = op.color ?? "#000";
        ctx.lineWidth = op.lineWidth ?? 1;
        ctx.beginPath();
        ctx.moveTo(op.x, op.y);
        ctx.lineTo(op.x2 ?? op.x, op.y2 ?? op.y);
        ctx.stroke();
      } else if (op.kind === "rect") {
        ctx.fillStyle = op.color ?? "#000";
        ctx.fillRect(op.x, op.y, op.w ?? 0, op.h ?? 0);
      } else if (op.kind === "image" && op.img) {
        ctx.drawImage(op.img, op.x, op.y, op.w ?? 0, op.h ?? 0);
      } else if (op.kind === "bitmap" && op.bitmap) {
        ctx.drawImage(bitmapCanvas(op.bitmap), op.x, op.y);
      }
    }
  }
}

/** Convert an MSB-first 1-bit bitmap to a canvas (black ink on white). */
export function drawableFromPackedBitmap(bitmap: PackedBitmap): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, bitmap.width);
  canvas.height = Math.max(1, bitmap.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const imageData = ctx.createImageData(canvas.width, canvas.height);
  const stride = Math.ceil(bitmap.width / 8);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) {
      const black = (bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
      const p = (y * bitmap.width + x) * 4;
      const v = black ? 0 : 255;
      imageData.data[p] = v;
      imageData.data[p + 1] = v;
      imageData.data[p + 2] = v;
      imageData.data[p + 3] = 255;
    }
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

async function preloadBlockImages(blocks: RenderBlock[]): Promise<Map<string, HTMLImageElement | null>> {
  const map = new Map<string, HTMLImageElement | null>();
  const collect = async (list: RenderBlock[]): Promise<void> => {
    for (const block of list) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "markdown") {
        const nested = markdownToBlocks(fieldText(block, "text", "markdown", "content")) as RenderBlock[];
        await collect(nested);
      }
      const src = fieldText(block, "src");
      if (src && (block.type === "image" || block.type === "pdf_excerpt" || block.type === "freehand")) {
        if (!map.has(src)) map.set(src, null);
        try {
          const img = await loadImageElement(src);
          map.set(src, img);
        } catch {
          map.set(src, null);
        }
      }
    }
  };
  await collect(blocks);
  return map;
}

export interface RenderBlocksOptions {
  widthPx?: number;
  typography?: Partial<TypographySettings>;
  now?: Date;
}

/** Render composition blocks to grayscale using Canvas typography, ready for enhancement + dithering. */
export async function renderBlocksToGray(blocks: RenderBlock[], options: RenderBlocksOptions = {}): Promise<ComposeResult> {
  const width = Math.max(64, Math.min(1024, Math.round(options.widthPx ?? 384)));
  const typography: TypographySettings = { ...DEFAULT_TYPOGRAPHY, ...options.typography };
  typography.margin = Math.max(4, Math.min(Math.floor(width / 3), Math.round(typography.margin)));
  typography.fontSize = Math.max(10, Math.min(28, typography.fontSize));
  const images = await preloadBlockImages(blocks);
  const scratchCanvas = document.createElement("canvas");
  scratchCanvas.width = 8;
  scratchCanvas.height = 8;
  const scratch = scratchCanvas.getContext("2d");
  if (!scratch) throw new Error("Canvas 2D is not available in this browser");
  const layout = new CanvasLayout(scratch, width, typography, images, options.now ?? new Date());
  layout.layoutBlocks(blocks);
  if (typography.footer.trim()) {
    layout.y += 4;
    layout.addLine(typography.margin, layout.y, width - typography.margin, layout.y, 1);
    layout.y += 8;
    layout.addTextBlock(typography.footer, { align: "center", size: Math.max(9, typography.fontSize * 0.72), gapAfter: 0 });
  }
  const height = Math.max(1, Math.min(16000, Math.ceil(layout.y + typography.margin)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is not available in this browser");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  layout.paint(ctx);
  const imageData = ctx.getImageData(0, 0, width, height);
  return {
    gray: fromRGBA(imageData.data, width, height),
    warnings: layout.warnings,
    textPreview: layout.preview.join("\n"),
  };
}

/** Render plain text to grayscale with typography (no markdown parsing). */
export async function renderPlainTextToGray(
  text: string,
  options: RenderBlocksOptions & { align?: "left" | "center" | "right"; bold?: boolean } = {},
): Promise<ComposeResult> {
  const blocks: RenderBlock[] = [
    {
      type: "paragraph",
      text,
      align: options.align ?? "left",
      bold: options.bold ?? false,
      ...(options.align === undefined && options.bold === undefined ? {} : {}),
    },
  ];
  const result = await renderBlocksToGray(blocks, options);
  result.textPreview = text;
  return result;
}

/** Drawable preview of the final 1-bit raster as a PNG data URL (ink on warm paper). */
export function bitmapToPngDataUrl(bitmap: PackedBitmap, scale = 1): string {
  const rgba = bitmapToRGBA(bitmap, scale, [22, 22, 24], [251, 250, 245]);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width * scale;
  canvas.height = bitmap.height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const imageData = new ImageData(new Uint8ClampedArray(rgba), canvas.width, canvas.height);
  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Thumbnail data URL at a bounded width. */
export function bitmapThumbnail(bitmap: PackedBitmap, targetWidth = 160): string {
  const scale = Math.max(1, Math.floor(targetWidth / bitmap.width));
  const png = bitmapToPngDataUrl(bitmap, scale);
  // Downscale if still wide.
  if (bitmap.width * scale <= targetWidth || typeof document === "undefined") return png;
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = Math.max(1, Math.round((bitmap.height / bitmap.width) * targetWidth));
  const ctx = canvas.getContext("2d");
  if (!ctx) return png;
  const img = new Image();
  img.src = png;
  // Synchronous draw is not possible for a not-yet-decoded data URL; return full-size thumbnail instead.
  return png;
}

/** Render a small text label using Canvas (used for page numbers and separators). */
export function renderLabelGray(text: string, widthPx: number, fontSize = 11): GrayImage {
  const height = Math.round(fontSize * 1.9);
  const canvas = document.createElement("canvas");
  canvas.width = widthPx;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return createGray(widthPx, height, 255);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, widthPx, height);
  ctx.fillStyle = "#000";
  ctx.font = `500 ${fontSize}px ${FONT_STACKS.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, widthPx / 2, height / 2);
  const data = ctx.getImageData(0, 0, widthPx, height);
  return fromRGBA(data.data, widthPx, height);
}

export interface ComposePagesOptions {
  widthPx: number;
  /** Add "Page N of M" labels. */
  pageNumbers?: boolean;
  /** Add dashed cut separators between pages. */
  separators?: boolean;
  trim?: boolean;
  gap?: number;
}

/** Stack rendered pages vertically on a continuous roll with optional separators and numbering. */
export function composeGrayPages(pages: GrayImage[], options: ComposePagesOptions): GrayImage {
  const width = options.widthPx;
  const parts: GrayImage[] = [];
  const gap = options.gap ?? 14;
  pages.forEach((page, index) => {
    let p = page.width === width ? page : resizeGray(page, width, Math.max(1, Math.round((page.height * width) / page.width)), "bilinear");
    if (options.trim) p = trimWhitespace(p, 4);
    parts.push(p);
    if (options.pageNumbers) {
      parts.push(renderLabelGray(`Page ${index + 1} of ${pages.length}`, width));
    }
    if (options.separators && index < pages.length - 1) {
      // Dashed cut line made of short black dashes on white.
      const line = createGray(width, 10, 255);
      for (let x = 8; x < width - 8; x++) {
        if (Math.floor(x / 8) % 2 === 0) {
          for (let y = 4; y < 6; y++) line.data[y * width + x] = 0;
        }
      }
      parts.push(line);
    }
  });
  const heights = parts.map((p) => p.height);
  const totalHeight = Math.max(1, heights.reduce((a, b) => a + b, 0) + gap * Math.max(0, parts.length - 1));
  const out = createGray(width, totalHeight, 255);
  let y = 0;
  for (const part of parts) {
    for (let yy = 0; yy < part.height; yy++) {
      out.data.set(part.data.subarray(yy * width, (yy + 1) * width), (y + yy) * width);
    }
    y += part.height + gap;
  }
  return out;
}

/** Convert GrayImage to ImageData for preview canvases. */
export function grayToImageData(gray: GrayImage): ImageData {
  const rgba = new Uint8ClampedArray(gray.width * gray.height * 4);
  for (let i = 0, p = 0; i < gray.data.length; i++, p += 4) {
    const v = gray.data[i];
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  return new ImageData(rgba, gray.width, gray.height);
}
