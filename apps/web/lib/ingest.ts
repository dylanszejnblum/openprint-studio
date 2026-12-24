import { detectContentType } from "@openprint/documents";
import { fileToDataUrl, type RenderBlock } from "./canvasRender";
import { sanitizeSvgText } from "./svg";

export class IngestError extends Error {
  constructor(
    message: string,
    readonly code: "use-documents" | "unsupported" | "too-large" | "invalid" = "unsupported",
  ) {
    super(message);
    this.name = "IngestError";
  }
}

const MAX_TEXT_BYTES = 2_000_000;
const MAX_IMAGE_BYTES = 25_000_000;

const CODE_EXTENSIONS: Record<string, true> = {
  ts: true, tsx: true, js: true, jsx: true, py: true, rs: true, go: true, c: true, h: true, cpp: true, hpp: true,
  java: true, kt: true, swift: true, sh: true, bash: true, zsh: true, sql: true, css: true, scss: true, xml: true,
  yaml: true, yml: true, toml: true, ini: true, conf: true, diff: true, patch: true, log: true, txt: true, lock: true,
  gradle: true,
};

/** Parse CSV/TSV text into a table block with bounded rows/columns. */
export function parseDelimited(text: string, delimiter: string, maxRows = 500): { columns: string[]; rows: string[][] } {
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  const input = text.replace(/\r\n?/g, "\n");
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim() !== "")) records.push(row);
      row = [];
      if (records.length >= maxRows + 1) break;
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) records.push(row);
  }
  if (!records.length) return { columns: [], rows: [] };
  const columns = records[0].map((c, i) => c.trim() || `Column ${i + 1}`).slice(0, 24);
  const rows = records.slice(1).map((r) => columns.map((_, i) => (r[i] ?? "").trim().slice(0, 400)));
  return { columns, rows };
}

/** Split plain text into paragraph blocks, preserving short lines and paragraph breaks. */
export function textToBlocks(text: string): RenderBlock[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [{ type: "paragraph", text: "" }];
  const paragraphs = normalized.split(/\n{2,}/).slice(0, 200);
  const blocks: RenderBlock[] = [];
  for (const paragraph of paragraphs) {
    const lines = paragraph.split("\n").slice(0, 200);
    const blockText = lines.join("\n").slice(0, 20_000);
    blocks.push({ type: "paragraph", text: blockText });
  }
  return blocks;
}

export interface StudioIngestResult {
  blocks: RenderBlock[];
  label: string;
  kind: string;
  warnings: string[];
}

/**
 * Convert a browser File into composition blocks for Studio. Formats that need native decoders
 * fail with an explicit message instead of silently producing wrong output.
 */
export async function fileToStudioBlocks(file: File): Promise<StudioIngestResult> {
  const filename = file.name || "untitled";
  if (file.size > MAX_IMAGE_BYTES) throw new IngestError(`${filename} is larger than the 25 MB limit`, "too-large");
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const head = new Uint8Array(await file.slice(0, Math.min(file.size, 2048)).arrayBuffer());
  const detected = detectContentType({ filename, mime: file.type, bytes: head });

  if (ext === "heic" || ext === "heif" || file.type.includes("heic") || file.type.includes("heif")) {
    throw new IngestError(
      "HEIC/HEIF images cannot be decoded by this browser build. Export the photo as JPEG or PNG, or use the native CLI/daemon where the system decoder is available.",
      "unsupported",
    );
  }
  if (detected.type === "pdf") {
    throw new IngestError("PDF files print through the Documents tab with page selection and reflow. Open it there.", "use-documents");
  }
  if (detected.type === "docx" || detected.type === "xlsx" || detected.type === "rtf") {
    throw new IngestError(
      `${detected.label} files are decoded by the native Rust CLI/daemon (openprint print ${filename}). The browser build supports TXT, Markdown, HTML, JSON, CSV, SVG, PDF and images.`,
      "unsupported",
    );
  }

  if (detected.category === "image") {
    if (file.size > 15_000_000) throw new IngestError(`${filename} is too large for browser image editing (15 MB limit)`, "too-large");
    const dataUrl = await fileToDataUrl(file);
    if (detected.type === "svg") {
      const svgText = await file.text();
      const clean = sanitizeSvgText(svgText);
      if (clean.length > 2_000_000) throw new IngestError("SVG is too large", "too-large");
      const cleanUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
      return {
        blocks: [{ type: "image", src: cleanUrl, alt: filename }],
        label: filename,
        kind: "svg",
        warnings: [],
      };
    }
    return {
      blocks: [{ type: "image", src: dataUrl, alt: filename }],
      label: filename,
      kind: detected.type,
      warnings: detected.type === "tiff" ? ["Browser TIFF decoding depends on the browser; convert to PNG if the preview is blank."] : [],
    };
  }

  if (file.size > MAX_TEXT_BYTES) throw new IngestError(`${filename} is larger than the 2 MB text limit`, "too-large");

  if (detected.type === "markdown") {
    const text = await file.text();
    return { blocks: [{ type: "markdown", text }], label: filename, kind: "markdown", warnings: [] };
  }
  if (detected.type === "html") {
    const html = await file.text();
    return { blocks: [{ type: "html", html }], label: filename, kind: "html", warnings: [] };
  }
  if (detected.type === "json") {
    const text = await file.text();
    let pretty = text;
    try {
      pretty = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      /* keep raw */
    }
    return {
      blocks: [{ type: "code", language: "json", text: pretty.slice(0, 60_000) }],
      label: filename,
      kind: "json",
      warnings: pretty.length > 60_000 ? ["JSON was truncated to 60,000 characters."] : [],
    };
  }
  if (detected.type === "csv" || detected.type === "tsv") {
    const text = await file.text();
    const table = parseDelimited(text, detected.type === "tsv" ? "\t" : ",");
    if (!table.columns.length) {
      return { blocks: [{ type: "code", text: text.slice(0, 40_000) }], label: filename, kind: detected.type, warnings: ["No table rows detected; inserted as code."] };
    }
    return { blocks: [{ type: "table", columns: table.columns, rows: table.rows }], label: filename, kind: detected.type, warnings: [] };
  }
  if (CODE_EXTENSIONS[ext] || detected.category === "developer") {
    const text = await file.text();
    if (ext === "txt" && !filename.includes("log") && !filename.includes("diff")) {
      // Plain prose vs. source code: prose stays paragraphs; code-like files keep whitespace.
      const codeish = /[{};=<>]|^\s{2,}\S/m.test(text.slice(0, 2000));
      if (!codeish) return { blocks: textToBlocks(text), label: filename, kind: "text", warnings: [] };
    }
    return {
      blocks: [{ type: "code", language: ext || undefined, text: text.slice(0, 60_000) }],
      label: filename,
      kind: "code",
      warnings: text.length > 60_000 ? ["File was truncated to 60,000 characters."] : [],
    };
  }
  if (detected.type === "text" || file.type.startsWith("text/") || ext === "") {
    const text = await file.text();
    return { blocks: textToBlocks(text), label: filename, kind: "text", warnings: [] };
  }
  throw new IngestError(
    `${filename} (${detected.label}) is not supported in the browser composer. Use the Documents tab for PDFs, or the native CLI/daemon for DOCX/RTF/XLSX files.`,
    "unsupported",
  );
}
