import type { DetectedContent } from "./types";

const EXTENSIONS: Record<string, DetectedContent> = {
  png: { type: "png", mime: "image/png", label: "PNG image", category: "image" },
  jpg: { type: "jpeg", mime: "image/jpeg", label: "JPEG image", category: "image" },
  jpeg: { type: "jpeg", mime: "image/jpeg", label: "JPEG image", category: "image" },
  gif: { type: "gif", mime: "image/gif", label: "GIF image", category: "image" },
  webp: { type: "webp", mime: "image/webp", label: "WebP image", category: "image" },
  bmp: { type: "bmp", mime: "image/bmp", label: "BMP image", category: "image" },
  tif: { type: "tiff", mime: "image/tiff", label: "TIFF image", category: "image" },
  tiff: { type: "tiff", mime: "image/tiff", label: "TIFF image", category: "image" },
  svg: { type: "svg", mime: "image/svg+xml", label: "SVG vector image", category: "image" },
  pdf: { type: "pdf", mime: "application/pdf", label: "PDF document", category: "document" },
  docx: { type: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word document", category: "document" },
  xlsx: { type: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: "Excel spreadsheet", category: "spreadsheet" },
  rtf: { type: "rtf", mime: "application/rtf", label: "RTF document", category: "document" },
  html: { type: "html", mime: "text/html", label: "HTML document", category: "web" },
  htm: { type: "html", mime: "text/html", label: "HTML document", category: "web" },
  md: { type: "markdown", mime: "text/markdown", label: "Markdown document", category: "document" },
  markdown: { type: "markdown", mime: "text/markdown", label: "Markdown document", category: "document" },
  csv: { type: "csv", mime: "text/csv", label: "CSV spreadsheet", category: "spreadsheet" },
  tsv: { type: "tsv", mime: "text/tab-separated-values", label: "TSV spreadsheet", category: "spreadsheet" },
  json: { type: "json", mime: "application/json", label: "JSON data", category: "developer" },
  xml: { type: "code", mime: "application/xml", label: "XML data", category: "developer" },
  yaml: { type: "code", mime: "application/yaml", label: "YAML data", category: "developer" },
  yml: { type: "code", mime: "application/yaml", label: "YAML data", category: "developer" },
  txt: { type: "text", mime: "text/plain", label: "Plain text", category: "document" },
  log: { type: "text", mime: "text/plain", label: "Log file", category: "developer" },
  diff: { type: "text", mime: "text/x-diff", label: "Diff", category: "developer" },
  patch: { type: "text", mime: "text/x-diff", label: "Patch", category: "developer" },
  ts: { type: "code", mime: "text/typescript", label: "TypeScript source", category: "developer" },
  tsx: { type: "code", mime: "text/typescript", label: "TypeScript source", category: "developer" },
  js: { type: "code", mime: "text/javascript", label: "JavaScript source", category: "developer" },
  jsx: { type: "code", mime: "text/javascript", label: "JavaScript source", category: "developer" },
  py: { type: "code", mime: "text/x-python", label: "Python source", category: "developer" },
  rs: { type: "code", mime: "text/x-rust", label: "Rust source", category: "developer" },
  go: { type: "code", mime: "text/x-go", label: "Go source", category: "developer" },
  c: { type: "code", mime: "text/x-c", label: "C source", category: "developer" },
  h: { type: "code", mime: "text/x-c", label: "C header", category: "developer" },
  cpp: { type: "code", mime: "text/x-c++", label: "C++ source", category: "developer" },
  java: { type: "code", mime: "text/x-java", label: "Java source", category: "developer" },
  sh: { type: "code", mime: "text/x-shellscript", label: "Shell script", category: "developer" },
  bash: { type: "code", mime: "text/x-shellscript", label: "Shell script", category: "developer" },
  zsh: { type: "code", mime: "text/x-shellscript", label: "Shell script", category: "developer" },
  css: { type: "code", mime: "text/css", label: "CSS source", category: "developer" },
  sql: { type: "code", mime: "application/sql", label: "SQL", category: "developer" },
  toml: { type: "code", mime: "application/toml", label: "TOML", category: "developer" },
  ini: { type: "code", mime: "text/plain", label: "INI config", category: "developer" },
  conf: { type: "code", mime: "text/plain", label: "Config file", category: "developer" },
};

const MIME_MAP: Record<string, DetectedContent["type"]> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/html": "html",
  "text/markdown": "markdown",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "text/plain": "text",
};

const FALLBACK: DetectedContent = { type: "unknown", mime: "application/octet-stream", label: "Unknown file", category: "other" };

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i++) if (bytes[offset + i] !== signature[i]) return false;
  return true;
}

function asciiAt(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));
}

function sniff(bytes: Uint8Array | undefined, filename?: string, mime?: string): DetectedContent {
  if (bytes && bytes.length > 0) {
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return EXTENSIONS.png;
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) return EXTENSIONS.jpeg;
    if (asciiAt(bytes, 0, 6) === "GIF87a" || asciiAt(bytes, 0, 6) === "GIF89a") return EXTENSIONS.gif;
    if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 12) === "WEBP") return EXTENSIONS.webp;
    if (startsWith(bytes, [0x42, 0x4d])) return EXTENSIONS.bmp;
    if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return EXTENSIONS.tiff;
    if (asciiAt(bytes, 0, 5) === "%PDF-") return EXTENSIONS.pdf;
    if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
      const ext = (filename ?? "").toLowerCase().split(".").pop() ?? "";
      if (ext === "docx") return EXTENSIONS.docx;
      if (ext === "xlsx") return EXTENSIONS.xlsx;
    }
    // Textual sniffing, only after binary formats.
    const head = asciiAt(bytes, 0, Math.min(bytes.length, 1024)).trimStart().toLowerCase();
    if (head.startsWith("{\\rtf")) return EXTENSIONS.rtf;
    if (/^\s*(<\?xml\b[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg\b/.test(head)) return EXTENSIONS.svg;
    if (/^\s*(<!doctype\s+html|<html\b)/.test(head)) return EXTENSIONS.html;
    if ((head.startsWith("{") || head.startsWith("[")) && looksLikeJson(bytes)) return EXTENSIONS.json;
  }
  const ext = (filename ?? "").toLowerCase().split("?")[0].split(".").pop() ?? "";
  if (ext && EXTENSIONS[ext]) return EXTENSIONS[ext];
  // Content-based fallbacks for text without an extension.
  if (bytes && bytes.length) {
    const sample = asciiAt(bytes, 0, Math.min(bytes.length, 2048));
    if (/^\s*</.test(sample) && /<svg\b/i.test(sample)) return EXTENSIONS.svg;
    if (/^\s*(<!doctype\s+html|<html\b)/i.test(sample)) return EXTENSIONS.html;
    if (/^\s*#{1,6}\s+\S/m.test(sample) || /^\s*[-*]\s+\S/m.test(sample)) return EXTENSIONS.md;
  }
  if (mime) {
    const normalized = mime.toLowerCase().split(";")[0].trim();
    const type = MIME_MAP[normalized];
    if (type) {
      for (const entry of Object.values(EXTENSIONS)) if (entry.type === type) return entry;
    }
    if (normalized.startsWith("image/")) return { ...EXTENSIONS.png, mime: normalized, label: `${normalized} image` } as DetectedContent;
  }
  return FALLBACK;
}

function looksLikeJson(bytes: Uint8Array): boolean {
  const text = asciiAt(bytes, 0, Math.min(bytes.length, 4096));
  try {
    JSON.parse(text);
    return true;
  } catch {
    // Large JSON may be truncated; accept obvious balanced-looking starts.
    return /^\s*[{[]/.test(text) && /[}\]]\s*$/.test(text);
  }
}

export interface DetectInput {
  filename?: string;
  mime?: string;
  bytes?: Uint8Array;
}

export function detectContentType(input: DetectInput): DetectedContent {
  return sniff(input.bytes, input.filename, input.mime);
}

export function extensionOf(filename: string): string {
  const base = filename.split("?")[0].split("/").pop() ?? "";
  const idx = base.lastIndexOf(".");
  return idx > 0 ? base.slice(idx + 1).toLowerCase() : "";
}
