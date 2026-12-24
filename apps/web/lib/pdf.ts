import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { createGray, fromRGBA, type GrayImage, resizeGray, trimWhitespace } from "@openprint/raster";

export type PdfMode = "original" | "reflow" | "poster" | "section";

export interface PdfPageInfo {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  widthMm: number;
  heightMm: number;
  rotation: number;
  hasText: boolean;
}

export interface PdfCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class PdfPasswordRequiredError extends Error {
  constructor() {
    super("This PDF is password protected. Enter the password to open it locally.");
    this.name = "PdfPasswordRequiredError";
  }
}

let pdfjsModule: Promise<typeof import("pdfjs-dist")> | null = null;

async function loadPdfjs(): Promise<typeof import("pdfjs-dist")> {
  if (!pdfjsModule) {
    pdfjsModule = import("pdfjs-dist").then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
      return mod;
    });
  }
  return pdfjsModule;
}

/** Parse a PDF locally with PDF.js. No bytes leave the browser. */
export async function loadPdfDocument(data: ArrayBuffer, password?: string): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  // getDocument transfers the buffer to the worker; always hand it a fresh copy so retries work.
  const copy = new Uint8Array(data.slice(0));
  const params: Record<string, unknown> = { data: copy, disableAutoFetch: false, isEvalSupported: false };
  if (password !== undefined) params.password = password;
  try {
    return await pdfjs.getDocument(params).promise;
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException") throw new PdfPasswordRequiredError();
    throw new Error(error instanceof Error ? error.message : "Could not open PDF");
  }
}

export async function getPdfPageInfos(doc: PDFDocumentProxy): Promise<PdfPageInfo[]> {
  const infos: PdfPageInfo[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const widthPt = viewport.width;
    const heightPt = viewport.height;
    infos.push({
      pageNumber: n,
      widthPt,
      heightPt,
      widthMm: Math.round((widthPt / 72) * 25.4),
      heightMm: Math.round((heightPt / 72) * 25.4),
      rotation: page.rotate,
      hasText: false,
    });
  }
  return infos;
}

export async function renderPdfThumbnail(doc: PDFDocumentProxy, pageNumber: number, maxWidth = 96): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.max(0.1, maxWidth / base.width);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toDataURL("image/jpeg", 0.72);
}

function normalizeRotation(page: PDFPageProxy, userRotation: number): number {
  return (((page.rotate ?? 0) + userRotation) % 360 + 360) % 360;
}

export interface PdfPageRenderOptions {
  /** Final printable width in pixels. */
  widthPx: number;
  /** Extra clockwise rotation in degrees (0/90/180/270). */
  rotate?: number;
  /** Crop fractions relative to the rendered (rotated) page. */
  crop?: PdfCrop;
  /** Automatically render to this multiple of target resolution before downscaling for sharper text. */
  supersample?: number;
}

/** Render one PDF page to grayscale at printable width, honouring rotation, crop, and whitespace removal. */
export async function renderPdfPageToGray(
  doc: PDFDocumentProxy,
  pageNumber: number,
  options: PdfPageRenderOptions,
): Promise<GrayImage> {
  const page = await doc.getPage(pageNumber);
  const rotation = normalizeRotation(page, options.rotate ?? 0);
  const crop = options.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const cx = Math.min(0.95, Math.max(0, crop.x));
  const cy = Math.min(0.95, Math.max(0, crop.y));
  const cw = Math.max(0.05, Math.min(1 - cx, crop.w));
  const ch = Math.max(0.05, Math.min(1 - cy, crop.h));
  const base = page.getViewport({ scale: 1, rotation });
  // Render enough source pixels that the cropped region is at least widthPx wide.
  const desiredFullWidth = Math.min(4200, Math.max(64, Math.round((options.widthPx * (options.supersample ?? 2)) / cw)));
  const scale = desiredFullWidth / base.width;
  const viewport = page.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is not available");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  const sx = Math.max(0, Math.min(canvas.width - 1, Math.round(cx * canvas.width)));
  const sy = Math.max(0, Math.min(canvas.height - 1, Math.round(cy * canvas.height)));
  const sw = Math.max(1, Math.min(canvas.width - sx, Math.round(cw * canvas.width)));
  const sh = Math.max(1, Math.min(canvas.height - sy, Math.round(ch * canvas.height)));
  const imageData = ctx.getImageData(sx, sy, sw, sh);
  const gray = fromRGBA(imageData.data, sw, sh);
  const targetW = options.widthPx;
  const targetH = Math.max(1, Math.round((sh * targetW) / sw));
  const scaled = resizeGray(gray, targetW, targetH, "bilinear");
  return scaled;
}

/** Group PDF text items into lines using their transforms. */
export async function extractPdfPageText(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  interface TextItemLike {
    str: string;
    transform: number[];
    width: number;
    height: number;
  }
  const items = content.items.filter((item): item is typeof item & TextItemLike => typeof (item as { str?: unknown }).str === "string" && Array.isArray((item as { transform?: unknown }).transform)) as unknown as TextItemLike[];
  const lines: Array<{ y: number; items: Array<{ x: number; str: string; w: number }> }> = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    let line = lines.find((l) => Math.abs(l.y - y) <= Math.max(2.5, (item.height || 8) * 0.35));
    if (!line) {
      line = { y, items: [] };
      lines.push(line);
    }
    line.items.push({ x, str: item.str, w: item.width });
  }
  lines.sort((a, b) => b.y - a.y);
  const out: string[] = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    let text = "";
    let lastEnd = 0;
    for (const item of line.items) {
      if (text && item.x - lastEnd > Math.min(6, item.w * 0.4)) text += " ";
      text += item.str;
      lastEnd = item.x + item.w;
    }
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (cleaned) out.push(cleaned);
  }
  return out.join("\n");
}

export interface PosterTilesOptions {
  columns: number;
  tileWidthPx: number;
}

/** Split one rendered page into printable poster tiles (columns × rows of tileWidthPx squares). */
export function splitPosterTiles(page: GrayImage, options: PosterTilesOptions): GrayImage[] {
  const cols = Math.max(1, Math.min(4, Math.floor(options.columns)));
  const tile = Math.max(64, Math.floor(options.tileWidthPx));
  const fullWidth = cols * tile;
  const scaledHeight = Math.max(1, Math.round((page.height * fullWidth) / page.width));
  const full = resizeGray(page, fullWidth, scaledHeight, "bilinear");
  const rows = Math.max(1, Math.ceil(scaledHeight / tile));
  const tiles: GrayImage[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const t = createGray(tile, tile, 255);
      const x0 = c * tile;
      const y0 = r * tile;
      for (let yy = 0; yy < tile; yy++) {
        const sy = y0 + yy;
        if (sy >= full.height) break;
        const copyW = Math.min(tile, full.width - x0);
        t.data.set(full.data.subarray(sy * full.width + x0, sy * full.width + x0 + copyW), yy * tile);
      }
      tiles.push(trimWhitespace(t, 2));
    }
  }
  return tiles;
}

export function pageNeedsLegibilityWarning(info: PdfPageInfo, mode: PdfMode): boolean {
  if (mode === "reflow") return false;
  // Full-size A4/Letter pages are ~210 mm wide; scaled to 48 mm, 8 pt text becomes unreadable.
  return info.widthMm > 110;
}

export async function closePdfDocument(doc: PDFDocumentProxy | null): Promise<void> {
  if (!doc) return;
  try {
    await doc.destroy();
  } catch {
    /* ignore */
  }
}
