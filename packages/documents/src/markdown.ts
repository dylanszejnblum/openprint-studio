import type { DocumentBlock } from "./types";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  bull: "•",
  times: "×",
  deg: "°",
  euro: "€",
  pound: "£",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/**
 * Convert HTML to readable plain text. Scripts, styles, templates and embedded objects are
 * removed completely; block elements become line breaks. This is a text extraction helper, not
 * an HTML sanitizer for DOM insertion — the web app never inserts imported HTML into the DOM.
 */
export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  s = s.replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed)\b[\s\S]*?<\/\1\s*>/gi, " ");
  s = s.replace(/<(script|style|noscript|template|svg|canvas|iframe|object|embed)\b[^>]*\/?>/gi, " ");
  s = s.replace(/<\s*br\s*\/?>/gi, "\n");
  s = s.replace(/<\s*\/\s*(p|div|section|article|header|footer|main|aside|h[1-6]|li|tr|blockquote|pre|table|ul|ol|dl|dt|dd|figure|figcaption)\s*>/gi, "\n");
  s = s.replace(/<\s*li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<\s*(td|th)\b[^>]*>/gi, " | ");
  s = s.replace(/<[^>]+>/g, " ");
  s = decodeEntities(s);
  return s
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").replace(/\s+\|\s+/g, " | ").trim())
    .filter((line, index, arr) => line.length > 0 || (index > 0 && arr[index - 1].length > 0))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return null;
  const title = decodeEntities(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  return title || null;
}

/** Strip inline markdown syntax for narrow thermal text. Links keep their URL in parentheses. */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt: string, url: string) => `[image: ${alt || "untitled"}${url ? ` ${url}` : ""}]`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, label: string, url: string) => `${label} (${url})`)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/\\([\\`*_{}\[\]()#+\-.!])/g, "$1");
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && trimmed[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells.map(stripInlineMarkdown);
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

/** Parse a useful subset of Markdown into composition blocks (headings, paragraphs, lists, code, tables, rules). */
export function markdownToBlocks(markdown: string): DocumentBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocumentBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = /^\s*(```+|~~~+)(.*)$/.exec(line);
    if (fence) {
      const marker = fence[1];
      const language = fence[2].trim() || undefined;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // closing fence (tolerate EOF)
      blocks.push({ type: "code", text: codeLines.join("\n"), language });
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: "divider" });
      i++;
      continue;
    }

    // ATX heading
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", text: stripInlineMarkdown(heading[2]), level: heading[1].length });
      i++;
      continue;
    }

    // Setext heading (underlined with === or ---)
    if (i + 1 < lines.length && line.trim() && /^\s*(={3,}|-{3,})\s*$/.test(lines[i + 1]) && !line.trim().startsWith("-")) {
      const level = lines[i + 1].trim().startsWith("=") ? 1 : 2;
      blocks.push({ type: "heading", text: stripInlineMarkdown(line.trim()), level });
      i += 2;
      continue;
    }

    // Pipe table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const columns = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", columns, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(stripInlineMarkdown(lines[i].replace(/^\s*>\s?/, "")));
        i++;
      }
      blocks.push({ type: "paragraph", text: quote.join("\n") });
      continue;
    }

    // Lists (keep the marker; nested indentation becomes leading spaces)
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i])!;
        const marker = /^\d/.test(item[1]) ? item[1] : "*";
        const indent = /^\s*/.exec(lines[i])![0].length >= 2 ? "  " : "";
        blocks.push({ type: "paragraph", text: `${indent}${marker} ${stripInlineMarkdown(item[2])}` });
        i++;
        // Continuation lines indented under the list item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          blocks.push({ type: "paragraph", text: `    ${stripInlineMarkdown(lines[i].trim())}` });
          i++;
        }
      }
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Paragraph: consume until blank line or the start of another block.
    const para: string[] = [];
    while (i < lines.length) {
      const current = lines[i];
      if (!current.trim()) break;
      if (/^\s*(```+|~~~+)/.test(current)) break;
      if (/^\s*#{1,6}\s+/.test(current)) break;
      if (/^\s*([-*+]|\d+[.)])\s+/.test(current)) break;
      if (/^\s*>\s?/.test(current)) break;
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(current)) break;
      if (current.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
      para.push(stripInlineMarkdown(current.trim()));
      i++;
    }
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" ") });
  }
  return blocks;
}
