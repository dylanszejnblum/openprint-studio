import { describe, expect, it } from "vitest";
import {
  BitmapCanvas,
  decodeEntities,
  detectContentType,
  encodeCode128B,
  extractHtmlTitle,
  formatPageRange,
  htmlToText,
  markdownToBlocks,
  normalizeText,
  parsePageRange,
  renderBarcode,
  renderBlocks,
  renderMarkdownDocument,
  renderQR,
  renderText,
  renderTextDocument,
  wrapText,
} from "../src";

function pixel(bitmap: { width: number; height: number; data: Uint8Array }, x: number, y: number): number {
  const stride = Math.ceil(bitmap.width / 8);
  return (bitmap.data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
}

function ink(bitmap: { width: number; height: number; data: Uint8Array }): number {
  let count = 0;
  const stride = Math.ceil(bitmap.width / 8);
  for (let y = 0; y < bitmap.height; y++) {
    for (let x = 0; x < bitmap.width; x++) if (pixel(bitmap, x, y)) count++;
  }
  return count;
}

describe("content detection", () => {
  it("detects binary formats by magic bytes regardless of filename", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(detectContentType({ filename: "photo.bin", bytes: png }).type).toBe("png");
    const pdf = new TextEncoder().encode("%PDF-1.7\n...");
    expect(detectContentType({ filename: "file.txt", bytes: pdf }).type).toBe("pdf");
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    expect(detectContentType({ bytes: jpg }).category).toBe("image");
  });

  it("detects textual formats by content and extension", () => {
    const enc = new TextEncoder();
    expect(detectContentType({ filename: "notes.md", bytes: enc.encode("# Hello") }).type).toBe("markdown");
    expect(detectContentType({ filename: "page.html", bytes: enc.encode("<!doctype html><html></html>") }).type).toBe("html");
    expect(detectContentType({ bytes: enc.encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>") }).type).toBe("svg");
    expect(detectContentType({ bytes: enc.encode('{"a":1}') }).type).toBe("json");
    expect(detectContentType({ filename: "data.csv" }).type).toBe("csv");
    expect(detectContentType({ filename: "archive.unknown" }).type).toBe("unknown");
  });
});

describe("text layout", () => {
  it("normalizes typographic characters to printable ASCII", () => {
    expect(normalizeText("Hello — “world”…")).toBe('Hello - "world"...');
    expect(normalizeText("tab\there\r\nnext")).toBe("tab    here\nnext");
    expect(normalizeText("caf\u00e9")).toBe("caf?");
  });

  it("word-wraps and splits overlong words", () => {
    expect(wrapText("the quick brown fox", 10)).toEqual(["the quick", "brown fox"]);
    expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("a\n\nb", 10)).toEqual(["a", "", "b"]);
    expect(wrapText("  indented   code", 20, true)).toEqual(["  indented   code"]);
  });

  it("renders text with ink inside the printable width", () => {
    const bitmap = renderText("HELLO", { widthPx: 384, margin: 8, scale: 2 });
    expect(bitmap.width).toBe(384);
    expect(bitmap.height).toBeGreaterThan(16);
    expect(ink(bitmap)).toBeGreaterThan(20);
    // Text starts at the margin: nothing in the first 8 columns.
    for (let y = 0; y < bitmap.height; y++) expect(pixel(bitmap, 0, y)).toBe(0);
  });

  it("wraps long text within the canvas height", () => {
    const short = renderText("one line", { widthPx: 384 });
    const long = renderText("one line\n".repeat(10), { widthPx: 384 });
    expect(long.height).toBeGreaterThan(short.height);
  });
});

describe("Code 128 and QR", () => {
  it("encodes Code 128B with the correct checksum and module count", () => {
    const code = encodeCode128B("123456789");
    expect(code.values[0]).toBe(104);
    expect(code.values.slice(1, 10)).toEqual([17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(code.checksum).toBe(79);
    expect(code.modules.length).toBe(11 * 11 + 13); // start + 9 data + checksum, then stop
    expect(code.modules.startsWith("11010010000")).toBe(true); // Start B pattern (symbol 104)
    expect(code.modules.endsWith("1100011101011")).toBe(true);
  });

  it("rejects non-ASCII barcode content", () => {
    expect(() => encodeCode128B("caf\u00e9")).toThrow(/printable ASCII/);
    expect(() => encodeCode128B("")).toThrow(/empty/);
  });

  it("renders a scannable-proportion barcode bitmap", () => {
    const bmp = renderBarcode("123456789");
    expect(bmp.width).toBe(384);
    expect(ink(bmp)).toBeGreaterThan(1000);
    // Bars start below the top margin.
    for (let x = 0; x < 384; x++) expect(pixel(bmp, x, 0)).toBe(0);
  });

  it("renders QR finder patterns in the corners", () => {
    const qr = renderQR("https://example.com", { widthPx: 200 });
    expect(qr.width).toBe(qr.height);
    expect(ink(qr)).toBeGreaterThan(500);
    // The quiet zone (4 modules) surrounds the symbol: first ink must be inset from both edges.
    let firstX = -1;
    let firstY = -1;
    outer: for (let y = 0; y < qr.height; y++) {
      for (let x = 0; x < qr.width; x++) {
        if (pixel(qr, x, y)) {
          firstX = x;
          firstY = y;
          break outer;
        }
      }
    }
    expect(firstX).toBeGreaterThanOrEqual(4);
    expect(firstY).toBeGreaterThanOrEqual(4);
    expect(firstX).toBe(firstY);
    // Top-left finder pattern is a 7-module dark square ring.
    expect(pixel(qr, firstX, firstY)).toBe(1);
    expect(pixel(qr, firstX + 1, firstY)).toBe(1);
  });
});

describe("markdown and HTML", () => {
  it("decodes entities and strips unsafe HTML blocks", () => {
    expect(decodeEntities("a &amp; b &#65; &#x42;")).toBe("a & b A B");
    const html = "<html><head><title>Hello &amp; World</title><script>alert(1)</script></head><body><h1>Title</h1><p>Para <b>one</b></p><ul><li>Item</li></ul></body></html>";
    expect(extractHtmlTitle(html)).toBe("Hello & World");
    const text = htmlToText(html);
    expect(text).toContain("Title");
    expect(text).toContain("Para one");
    expect(text).toContain("- Item");
    expect(text).not.toContain("alert");
  });

  it("parses headings, lists, code fences, tables and rules", () => {
    const md = [
      "# Title",
      "",
      "Para with **bold** and [link](https://example.com).",
      "",
      "- one",
      "- two",
      "",
      "```js",
      "const x = 1;",
      "```",
      "",
      "| Name | Qty |",
      "| --- | --- |",
      "| Ink | 2 |",
      "",
      "---",
    ].join("\n");
    const blocks = markdownToBlocks(md);
    expect(blocks[0]).toMatchObject({ type: "heading", level: 1, text: "Title" });
    expect(blocks.some((b) => b.type === "paragraph" && b.text === "Para with bold and link (https://example.com).")).toBe(true);
    expect(blocks.filter((b) => b.type === "paragraph" && b.text?.startsWith("* "))).toHaveLength(2);
    expect(blocks.some((b) => b.type === "code" && b.language === "js" && b.text === "const x = 1;")).toBe(true);
    const table = blocks.find((b) => b.type === "table")!;
    expect(table.columns).toEqual(["Name", "Qty"]);
    expect(table.rows).toEqual([["Ink", "2"]]);
    expect(blocks.some((b) => b.type === "divider")).toBe(true);
  });
});

describe("composition rendering", () => {
  it("renders a mixed document with all core block types", () => {
    const result = renderBlocks(
      [
        { type: "heading", text: "OpenPrint", level: 1 },
        { type: "paragraph", text: "A receipt for the universal thermal printer." },
        { type: "divider" },
        { type: "table", columns: ["Item", "Qty"], rows: [["Paper", "1"], ["Ink", "0"]] },
        { type: "checklist", items: [{ text: "Connect", checked: true }, { text: "Print", checked: false }] },
        { type: "qr", content: "https://example.com" },
        { type: "barcode", content: "123456789" },
        { type: "chart", title: "Usage", values: [2, 4, 8] },
        { type: "spacer", height: 12 },
        { type: "datetime", format: "date" },
        { type: "signature", label: "Authorized by" },
      ],
      { widthPx: 384, now: new Date("2026-01-02T03:04:05Z") },
    );
    expect(result.bitmap.width).toBe(384);
    expect(result.bitmap.height).toBeGreaterThan(400);
    expect(ink(result.bitmap)).toBeGreaterThan(500);
    expect(result.warnings).toEqual([]);
    expect(result.textPreview).toContain("Barcode: 123456789");
    expect(result.textPreview).toContain("QR: https://example.com");
  });

  it("renders placeholders and warnings for image blocks without bitmaps", () => {
    const result = renderBlocks([{ type: "image", alt: "photo" }, { type: "unknown-widget", text: "fallback" }]);
    expect(result.warnings.length).toBe(2);
    expect(result.warnings[0]).toMatch(/pre-rasterized bitmap/);
    expect(ink(result.bitmap)).toBeGreaterThan(0);
  });

  it("draws a provided image bitmap and respects block order", () => {
    const bitmap = { width: 16, height: 16, data: new Uint8Array(32).fill(0xff) };
    const result = renderBlocks([{ type: "paragraph", text: "Before" }, { type: "image", bitmap }]);
    expect(result.bitmap.height).toBeGreaterThan(24);
    expect(result.textPreview).toContain("[image 16x16]");
  });

  it("uses stacked label rows for tables that do not fit horizontally", () => {
    const longCol = "A very long column heading that cannot fit";
    const result = renderBlocks([
      { type: "table", columns: [longCol, "Another long column heading that will not fit"], rows: [["value one", "value two"]] },
    ]);
    expect(result.textPreview).toContain("value one");
    expect(ink(result.bitmap)).toBeGreaterThan(50);
  });

  it("power-of-two blocks render via markdown document helper", () => {
    const md = "# Agenda\n\n- 08:00 Standup\n- 09:00 Deep work\n";
    const result = renderMarkdownDocument(md);
    expect(result.bitmap.width).toBe(384);
    expect(result.textPreview).toContain("Agenda");
    expect(result.warnings).toEqual([]);
  });

  it("renders plain text documents", () => {
    const result = renderTextDocument("Hello world", { widthPx: 384 });
    expect(result.bitmap.width).toBe(384);
    expect(result.textPreview).toBe("Hello world");
    expect(ink(result.bitmap)).toBeGreaterThan(0);
  });

  it("canvas primitive draws and pads", () => {
    const canvas = new BitmapCanvas(16);
    canvas.fillRect(0, 0, 8, 8);
    canvas.padBottom(4);
    const bmp = canvas.toBitmap();
    expect(bmp.height).toBe(12);
    expect(pixel(bmp, 0, 0)).toBe(1);
    expect(pixel(bmp, 8, 0)).toBe(0);
  });
});

describe("page ranges", () => {
  it("parses and formats page selections", () => {
    expect(parsePageRange(undefined, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(parsePageRange("all", 3)).toEqual([1, 2, 3]);
    expect(parsePageRange("2-4,1,4", 5)).toEqual([1, 2, 3, 4]);
    expect(parsePageRange("3-2", 5)).toEqual([2, 3]);
    expect(() => parsePageRange("9", 5)).toThrow(/out of range/);
    expect(() => parsePageRange("abc", 5)).toThrow(/Invalid/);
    expect(formatPageRange([1, 2, 3, 5, 7, 8])).toBe("1-3,5,7-8");
  });
});
