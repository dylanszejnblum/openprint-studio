import type { PackedBitmap } from "@openprint/protocol";

export type BlockAlign = "left" | "center" | "right";

/**
 * Composition block. Field names are intentionally permissive because templates, generators
 * and imported JSON all produce plain JSON objects; helpers below read known fields defensively.
 */
export interface DocumentBlock {
  type: string;
  text?: string;
  content?: string;
  html?: string;
  markdown?: string;
  level?: number;
  align?: BlockAlign;
  scale?: number;
  bold?: boolean;
  columns?: string[];
  rows?: string[][];
  items?: Array<{ text?: string; label?: string; checked?: boolean }>;
  label?: string;
  checked?: boolean;
  height?: number;
  title?: string;
  values?: number[];
  language?: string;
  format?: string;
  name?: string;
  src?: string;
  /** Pre-rasterized 1-bit bitmap (used for images / PDF excerpts). */
  bitmap?: PackedBitmap;
  [key: string]: unknown;
}

export interface RenderOptions {
  /** Printable width in dots (default 384). */
  widthPx?: number;
  /** Horizontal margin in dots (default 8). */
  margin?: number;
  /** Body glyph scale (default 2 => 16x16 px glyphs). */
  scale?: number;
  /** Gap between text lines in dots (default 4). */
  lineGap?: number;
  /** Optional footer text printed at the bottom. */
  footer?: string;
  /** Timestamp used by datetime blocks (defaults to now). */
  now?: Date;
}

export interface RenderResult {
  bitmap: PackedBitmap;
  textPreview: string;
  warnings: string[];
}

export type ContentCategory = "image" | "document" | "spreadsheet" | "web" | "developer" | "other";

export interface DetectedContent {
  type:
    | "png"
    | "jpeg"
    | "gif"
    | "webp"
    | "bmp"
    | "tiff"
    | "svg"
    | "pdf"
    | "docx"
    | "xlsx"
    | "rtf"
    | "html"
    | "markdown"
    | "csv"
    | "tsv"
    | "json"
    | "code"
    | "text"
    | "unknown";
  mime: string;
  label: string;
  category: ContentCategory;
}
