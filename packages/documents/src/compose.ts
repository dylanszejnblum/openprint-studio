import type { PackedBitmap } from "@openprint/protocol";
import { BitmapCanvas, type TextAlign } from "./canvas";
import { renderBarcode, renderQR } from "./barcode";
import { htmlToText, markdownToBlocks } from "./markdown";
import { normalizeText, renderText, wrapText } from "./text";
import type { DocumentBlock, RenderOptions, RenderResult } from "./types";

interface RenderContext {
  canvas: BitmapCanvas;
  width: number;
  margin: number;
  contentWidth: number;
  scale: number;
  lineGap: number;
  y: number;
  now: Date;
  warnings: string[];
  preview: string[];
}

const MAX_BLOCKS = 500;
const MAX_BLOCK_TEXT = 100_000;

function str(block: DocumentBlock, ...keys: string[]): string {
  for (const key of keys) {
    const value = block[key];
    if (typeof value === "string") return value;
    if (typeof value === "number") return String(value);
  }
  return "";
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function lineHeight(scale: number, gap: number): number {
  return 8 * scale + gap;
}

interface WrappedOptions {
  x?: number;
  width?: number;
  scale?: number;
  bold?: boolean;
  align?: TextAlign;
  preserveWhitespace?: boolean;
}

/** Draw wrapped text and return the vertical distance consumed. */
function drawWrapped(ctx: RenderContext, text: string, options: WrappedOptions = {}): number {
  const scale = Math.max(1, Math.min(8, Math.floor(options.scale ?? ctx.scale)));
  const x = options.x ?? ctx.margin;
  const width = options.width ?? ctx.contentWidth;
  const maxChars = Math.max(1, Math.floor(width / (8 * scale)));
  const lines = wrapText(text, maxChars, options.preserveWhitespace);
  const step = lineHeight(scale, ctx.lineGap);
  let consumed = 0;
  for (const line of lines) {
    if (line.length > 0) {
      const align = options.align ?? "left";
      const drawX = align === "left" ? x : align === "center" ? x + width / 2 : x + width;
      ctx.canvas.drawText(line, drawX, ctx.y, { scale, bold: options.bold, align });
    }
    ctx.y += step;
    consumed += step;
  }
  return consumed;
}

function drawChecklistRow(ctx: RenderContext, label: string, checked: boolean): number {
  const box = 16;
  const x = ctx.margin;
  const top = ctx.y + 3;
  // Box outline
  ctx.canvas.fillRect(x, top, box, 2, true);
  ctx.canvas.fillRect(x, top + box - 2, box, 2, true);
  ctx.canvas.fillRect(x, top, 2, box, true);
  ctx.canvas.fillRect(x + box - 2, top, 2, box, true);
  if (checked) {
    for (let i = 3; i < box - 3; i++) {
      ctx.canvas.setPixel(x + i, top + i, true);
      ctx.canvas.setPixel(x + box - 1 - i, top + i, true);
    }
  }
  const startY = ctx.y;
  drawWrapped(ctx, label, { x: x + box + 8, width: ctx.contentWidth - box - 8 });
  const used = ctx.y - startY;
  if (used < box + 4) ctx.y = startY + box + 4;
  return ctx.y - startY;
}

function drawPlaceholder(ctx: RenderContext, label: string) {
  const h = 48;
  const top = ctx.y;
  ctx.canvas.fillRect(ctx.margin, top, ctx.contentWidth, 2, true);
  ctx.canvas.fillRect(ctx.margin, top + h - 2, ctx.contentWidth, 2, true);
  ctx.canvas.fillRect(ctx.margin, top, 2, h, true);
  ctx.canvas.fillRect(ctx.margin + ctx.contentWidth - 2, top, 2, h, true);
  const scale = 2;
  const maxChars = Math.max(1, Math.floor((ctx.contentWidth - 12) / (8 * scale)));
  const text = wrapText(label, maxChars)[0] ?? label;
  ctx.canvas.drawText(text, ctx.width / 2, top + Math.floor((h - 8 * scale) / 2), { scale, align: "center" });
  ctx.y = top + h + 8;
  ctx.preview.push(label);
}

function drawBitmapBlock(ctx: RenderContext, bitmap: PackedBitmap, label: string) {
  const x = ctx.margin + Math.max(0, Math.floor((ctx.contentWidth - bitmap.width) / 2));
  ctx.canvas.drawBitmap(bitmap, Math.max(0, x), ctx.y);
  ctx.y += bitmap.height + 8;
  ctx.preview.push(`[${label} ${bitmap.width}x${bitmap.height}]`);
}

function drawTable(ctx: RenderContext, block: DocumentBlock) {
  const scale = 2;
  const maxChars = Math.max(1, Math.floor(ctx.contentWidth / (8 * scale)));
  let columns = Array.isArray(block.columns) ? block.columns.map((c) => normalizeText(String(c))) : [];
  const rawRows = Array.isArray(block.rows) ? block.rows : [];
  const rows = rawRows.map((r) => (Array.isArray(r) ? r.map((c) => normalizeText(String(c ?? ""))) : []));
  if (!columns.length && rows.length) columns = rows[0].map((_, i) => `Column ${i + 1}`);
  if (!columns.length) return;

  const widths = columns.map((col, i) => Math.max(col.length, ...rows.map((r) => (r[i] ?? "").length), 1));
  const separator = "  ";
  const totalChars = widths.reduce((a, b) => a + b, 0) + separator.length * (columns.length - 1);

  if (totalChars <= maxChars) {
    const header = columns.map((c, i) => c.padEnd(widths[i])).join(separator).trimEnd();
    drawWrapped(ctx, header, { scale, bold: true });
    ctx.canvas.horizontalRule(ctx.y - 2, ctx.margin, ctx.margin + ctx.contentWidth, 1);
    ctx.y += 2;
    for (const row of rows) {
      const line = columns.map((_, i) => (row[i] ?? "").padEnd(widths[i])).join(separator).trimEnd();
      drawWrapped(ctx, line, { scale });
    }
    ctx.preview.push(`${columns.join(" | ")}\n${rows.map((r) => r.join(" | ")).join("\n")}`);
    ctx.y += 4;
    return;
  }

  // Narrow paper: render each row as "Column: value" lines.
  rows.forEach((row, rowIndex) => {
    for (let i = 0; i < columns.length; i++) {
      drawWrapped(ctx, `${columns[i]}: ${row[i] ?? ""}`, { scale });
    }
    if (rowIndex < rows.length - 1) {
      ctx.canvas.horizontalRule(ctx.y, ctx.margin, ctx.margin + ctx.contentWidth, 1);
      ctx.y += 8;
    }
  });
  ctx.preview.push(`${columns.join(" | ")}\n${rows.map((r) => r.join(" | ")).join("\n")}`);
  ctx.y += 4;
}

function drawChart(ctx: RenderContext, block: DocumentBlock) {
  const title = str(block, "title");
  if (title) drawWrapped(ctx, title, { scale: 2, bold: true });
  const values = Array.isArray(block.values)
    ? block.values.map((v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0))
    : [];
  const labels = Array.isArray(block.labels) ? block.labels.map(String) : [];
  if (!values.length) {
    drawWrapped(ctx, "(empty chart)", { scale: 2 });
    return;
  }
  const max = Math.max(...values, 1);
  const barMax = Math.max(4, Math.min(18, Math.floor(ctx.contentWidth / 16) - 8));
  values.forEach((value, index) => {
    const bar = "#".repeat(Math.max(1, Math.round((value / max) * barMax)));
    const label = labels[index] ?? `${index + 1}`;
    drawWrapped(ctx, `${label}: ${bar} ${value}`, { scale: 2 });
  });
  ctx.y += 4;
  ctx.preview.push(`${title ? title + "\n" : ""}${values.join(", ")}`);
}

function renderBlock(ctx: RenderContext, block: DocumentBlock): void {
  const type = typeof block.type === "string" ? block.type : "paragraph";
  switch (type) {
    case "heading": {
      const level = Math.max(1, Math.min(6, Math.floor(num(block.level, 2))));
      const scale = Math.min(4, Math.max(1, Math.floor(num(block.scale, level <= 1 ? 3 : 2))));
      drawWrapped(ctx, str(block, "text", "content"), { scale, bold: true });
      ctx.y += 4;
      break;
    }
    case "paragraph": {
      const scale = Math.max(1, Math.min(6, Math.floor(num(block.scale, ctx.scale))));
      const align = (block.align === "center" || block.align === "right" ? block.align : "left") as TextAlign;
      drawWrapped(ctx, str(block, "text", "content"), { scale, align, bold: block.bold === true });
      break;
    }
    case "markdown": {
      const md = str(block, "text", "markdown", "content");
      for (const nested of markdownToBlocks(md)) renderBlock(ctx, nested);
      break;
    }
    case "html": {
      const text = htmlToText(str(block, "html", "text", "content"));
      drawWrapped(ctx, text, {});
      break;
    }
    case "code":
    case "terminal": {
      const text = str(block, "text", "content");
      const language = str(block, "language");
      if (type === "terminal" || language) {
        const tag = type === "terminal" ? "$ terminal" : `# ${language}`;
        drawWrapped(ctx, tag, { scale: 2, bold: true });
      }
      const startY = ctx.y;
      const textHeight = drawWrapped(ctx, text, { x: ctx.margin + 10, width: ctx.contentWidth - 10, scale: 2, preserveWhitespace: true });
      ctx.canvas.fillRect(ctx.margin, startY, 2, Math.max(2, textHeight), true);
      ctx.y += 6;
      break;
    }
    case "table":
      drawTable(ctx, block);
      break;
    case "chart":
      drawChart(ctx, block);
      break;
    case "qr": {
      const content = str(block, "content", "text", "value", "data");
      if (!content) {
        ctx.warnings.push("QR block has no content");
        break;
      }
      try {
        const qrWidth = Math.min(Math.max(96, num(block.size, 260)), ctx.contentWidth);
        const qr = renderQR(content, { widthPx: qrWidth, errorCorrection: "M" });
        const x = ctx.margin + Math.floor((ctx.contentWidth - qr.width) / 2);
        ctx.canvas.drawBitmap(qr, x, ctx.y);
        ctx.y += qr.height + 8;
        ctx.preview.push(`[QR: ${content}]`);
      } catch (error) {
        ctx.warnings.push(`QR generation failed: ${error instanceof Error ? error.message : String(error)}`);
        drawWrapped(ctx, `QR: ${content}`, {});
      }
      break;
    }
    case "barcode": {
      const content = str(block, "content", "text", "value", "data");
      if (!content) {
        ctx.warnings.push("Barcode block has no content");
        break;
      }
      try {
        const barcode = renderBarcode(content, {
          widthPx: ctx.width,
          margin: ctx.margin,
          barHeight: Math.max(24, num(block.height, 64)),
        });
        ctx.canvas.drawBitmap(barcode, 0, ctx.y);
        ctx.y += barcode.height + 6;
        ctx.preview.push(`[Barcode: ${content}]`);
      } catch (error) {
        ctx.warnings.push(`Barcode generation failed: ${error instanceof Error ? error.message : String(error)}`);
        drawWrapped(ctx, content, {});
      }
      break;
    }
    case "divider": {
      ctx.y += 4;
      ctx.canvas.horizontalRule(ctx.y, ctx.margin, ctx.margin + ctx.contentWidth, 2);
      ctx.y += 12;
      ctx.preview.push("--------------------");
      break;
    }
    case "checkbox": {
      drawChecklistRow(ctx, str(block, "label", "text", "content"), block.checked === true);
      break;
    }
    case "checklist": {
      const items = Array.isArray(block.items) ? block.items : [];
      if (!items.length) {
        ctx.warnings.push("Checklist block has no items");
        break;
      }
      for (const raw of items) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as { text?: unknown; label?: unknown; checked?: unknown };
        const label = typeof item.text === "string" ? item.text : typeof item.label === "string" ? item.label : "";
        drawChecklistRow(ctx, label, item.checked === true);
      }
      break;
    }
    case "signature": {
      const label = str(block, "label", "name") || "Signature";
      drawWrapped(ctx, label, { scale: 2 });
      ctx.y += 12;
      ctx.canvas.horizontalRule(ctx.y, ctx.margin, ctx.margin + ctx.contentWidth, 1);
      ctx.y += 14;
      ctx.preview.push(`[Signature line: ${label}]`);
      break;
    }
    case "datetime": {
      const format = str(block, "format") || "datetime";
      const iso = ctx.now.toISOString();
      const pad = (n: number) => String(n).padStart(2, "0");
      const date = `${ctx.now.getFullYear()}-${pad(ctx.now.getMonth() + 1)}-${pad(ctx.now.getDate())}`;
      const time = `${pad(ctx.now.getHours())}:${pad(ctx.now.getMinutes())}`;
      const text =
        format === "date" ? date : format === "time" ? time : format === "iso" ? `${date}T${time}` : `${date} ${time}`;
      drawWrapped(ctx, text, { align: "center" });
      break;
    }
    case "equation": {
      const text = str(block, "text", "content", "value").replace(/^\$+|\$+$/g, "").trim();
      drawWrapped(ctx, text, { align: "center" });
      ctx.y += 4;
      break;
    }
    case "spacer": {
      ctx.y += Math.max(0, Math.min(2000, Math.round(num(block.height, 16))));
      break;
    }
    case "image":
    case "pdf_excerpt":
    case "freehand": {
      const bitmap = block.bitmap;
      if (bitmap && bitmap.width > 0 && bitmap.height > 0 && bitmap.data && bitmap.data.length >= Math.ceil(bitmap.width / 8) * bitmap.height) {
        drawBitmapBlock(ctx, bitmap, type);
      } else {
        const label = str(block, "alt", "label", "text", "src") || type;
        ctx.warnings.push(`${type} block needs a pre-rasterized bitmap; rendered a placeholder instead`);
        drawPlaceholder(ctx, `[${type}: ${label}]`);
      }
      break;
    }
    default: {
      const text = str(block, "text", "content");
      ctx.warnings.push(`Unsupported block type "${type}"${text ? " rendered as text" : " skipped"}`);
      if (text) drawWrapped(ctx, text, {});
      break;
    }
  }
}

/**
 * Render a composition to the final 1-bit printer bitmap. This pure-JS renderer uses the
 * embedded 8x8 font and works identically in browsers and Node; the web app uses the same
 * block schema with a Canvas typography renderer for font selection.
 */
export function renderBlocks(blocks: DocumentBlock[], options: RenderOptions = {}): RenderResult {
  const width = Math.max(64, Math.min(4096, Math.floor(options.widthPx ?? 384)));
  const margin = Math.max(0, Math.min(Math.floor(width / 2) - 1, Math.floor(options.margin ?? 8)));
  const scale = Math.max(1, Math.min(6, Math.floor(options.scale ?? 2)));
  const lineGap = Math.max(0, Math.min(64, Math.floor(options.lineGap ?? 4)));
  const ctx: RenderContext = {
    canvas: new BitmapCanvas(width),
    width,
    margin,
    contentWidth: width - margin * 2,
    scale,
    lineGap,
    y: margin,
    now: options.now ?? new Date(),
    warnings: [],
    preview: [],
  };

  const list = Array.isArray(blocks) ? blocks : [];
  if (list.length > MAX_BLOCKS) ctx.warnings.push(`Composition truncated to ${MAX_BLOCKS} blocks`);
  for (const block of list.slice(0, MAX_BLOCKS)) {
    if (!block || typeof block !== "object") continue;
    const safe: DocumentBlock = { ...block };
    // Cap per-block text to avoid unbounded raster growth.
    for (const key of ["text", "content", "markdown", "html"]) {
      if (typeof safe[key] === "string" && (safe[key] as string).length > MAX_BLOCK_TEXT) {
        ctx.warnings.push(`Block "${String(safe.type)}" text truncated to ${MAX_BLOCK_TEXT} characters`);
        safe[key] = (safe[key] as string).slice(0, MAX_BLOCK_TEXT);
      }
    }
    renderBlock(ctx, safe);
  }

  if (options.footer) {
    ctx.y += 4;
    ctx.canvas.horizontalRule(ctx.y, margin, width - margin, 1);
    ctx.y += 10;
    drawWrapped(ctx, options.footer, { align: "center", scale: 2 });
  }
  ctx.canvas.padBottom(margin);
  return { bitmap: ctx.canvas.toBitmap(), textPreview: ctx.preview.join("\n"), warnings: ctx.warnings };
}

export function renderMarkdownDocument(markdown: string, options: RenderOptions = {}): RenderResult {
  const blocks = markdownToBlocks(markdown);
  const result = renderBlocks(blocks, options);
  result.textPreview = `${markdown.slice(0, 2000)}${result.textPreview ? "\n" + result.textPreview : ""}`;
  return result;
}

export function renderTextDocument(text: string, options: RenderOptions = {}): RenderResult {
  const bitmap = renderText(text, {
    widthPx: options.widthPx,
    margin: options.margin,
    scale: options.scale,
    lineGap: options.lineGap,
  });
  return { bitmap, textPreview: text.slice(0, 2000), warnings: [] };
}
