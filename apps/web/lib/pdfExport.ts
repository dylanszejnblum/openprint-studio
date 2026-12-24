import type { PackedBitmap } from "@openprint/protocol";
import { bitmapToRGBA } from "@openprint/raster";

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function jpegBytesFromBitmap(bitmap: PackedBitmap): { bytes: Uint8Array; width: number; height: number } {
  // Render at 2x for a cleaner JPEG in PDF viewers, capped at 1600 px wide.
  const scale = Math.max(1, Math.min(4, Math.floor(1600 / bitmap.width)));
  const rgba = bitmapToRGBA(bitmap, scale, [20, 20, 22], [252, 250, 244]);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width * scale;
  canvas.height = bitmap.height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), canvas.width, canvas.height), 0, 0);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, width: canvas.width, height: canvas.height };
}

/**
 * Build a single-page PDF embedding the raster as a JPEG (DCTDecode). Page width defaults to
 * 48 mm (the printable width of a 384-dot/203-dpi head); page height follows the bitmap ratio.
 */
export function bitmapToPdfBlob(bitmap: PackedBitmap, options: { widthMm?: number; title?: string } = {}): Blob {
  const widthMm = options.widthMm ?? 48;
  const pageW = (widthMm / 25.4) * 72;
  const pageH = Math.max(1, (bitmap.height / bitmap.width) * pageW);
  const jpeg = jpegBytesFromBitmap(bitmap);
  const encoder = new TextEncoder();
  const safeTitle = (options.title ?? "OpenPrint").replace(/[()\\]/g, "");
  const content = `q\n${pageW.toFixed(3)} 0 0 ${pageH.toFixed(3)} 0 0 cm\n/Im0 Do\nQ\n`;
  const header = `%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n`;
  const objects: Array<{ id: number; head: string; body?: Uint8Array; tail?: string }> = [
    {
      id: 1,
      head: "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    },
    {
      id: 2,
      head: "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    },
    {
      id: 3,
      head: `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(3)} ${pageH.toFixed(3)}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
    },
    {
      id: 4,
      head: `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${jpeg.width} /Height ${jpeg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.bytes.length} >>\nstream\n`,
      body: jpeg.bytes,
      tail: "\nendstream\nendobj\n",
    },
    {
      id: 5,
      head: `5 0 obj\n<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`,
    },
    {
      id: 6,
      head: `6 0 obj\n<< /Title (${safeTitle}) /Producer (OpenPrint Studio) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z) >>\nendobj\n`,
    },
  ];

  const chunks: Uint8Array[] = [encoder.encode(header)];
  let offset = chunks[0].length;
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets[obj.id] = offset;
    const headBytes = encoder.encode(obj.head);
    chunks.push(headBytes);
    offset += headBytes.length;
    if (obj.body) {
      chunks.push(obj.body);
      offset += obj.body.length;
    }
    if (obj.tail) {
      const tailBytes = encoder.encode(obj.tail);
      chunks.push(tailBytes);
      offset += tailBytes.length;
    }
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const obj of objects) {
    xref += `${String(offsets[obj.id]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(encoder.encode(xref));
  const bytes = concat(chunks);
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Blob([copy], { type: "application/pdf" });
}
