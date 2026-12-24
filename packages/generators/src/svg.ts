export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface SvgDocOptions {
  width: number;
  height: number;
  body: string;
  footer: string;
}

/** Self-contained SVG on a white background with a subtle footer. */
export function svgDocument(opts: SvgDocOptions): string {
  const { width, height, body, footer } = opts;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">` +
    `<rect width="${width}" height="${height}" fill="#ffffff"/>` +
    body +
    `<text x="${width - 8}" y="${height - 6}" font-family="monospace" font-size="9" fill="#666666" text-anchor="end">${escapeXml(footer)}</text>` +
    `</svg>`
  );
}

/** Greedy word wrap preserving explicit newlines. */
export function wrapText(text: string, width = 42): string {
  const out: string[] = [];
  for (const rawLine of String(text).split("\n")) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      if (word.length > width) {
        if (line) {
          out.push(line);
          line = "";
        }
        for (let i = 0; i < word.length; i += width) {
          out.push(word.slice(i, i + width));
        }
        continue;
      }
      if (!line) {
        line = word;
      } else if (line.length + 1 + word.length <= width) {
        line += " " + word;
      } else {
        out.push(line);
        line = word;
      }
    }
    if (line) out.push(line);
  }
  return out.join("\n");
}
