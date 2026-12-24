import type { Template, TemplateBlock } from "./types";

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function renderBlockText(block: TemplateBlock): string {
  switch (block.type) {
    case "heading":
      return `${"#".repeat(block.level ?? 1)} ${block.text}`;
    case "paragraph":
      return block.text;
    case "markdown":
      return block.text;
    case "image": {
      const parts = [`[Image: ${block.alt ?? "Untitled"}]`];
      if (block.src) parts.push(block.src);
      if (block.caption) parts.push(block.caption);
      return parts.join(" ");
    }
    case "pdf_excerpt": {
      const header = `[PDF Excerpt${block.page ? ` p.${block.page}` : ""}] ${block.title ?? "Untitled"}`;
      return `${header}\n${block.text}`;
    }
    case "table": {
      const header = block.columns.join(" | ");
      const separator = block.columns.map(() => "---").join(" | ");
      const rows = block.rows.map((row) => row.join(" | "));
      const table = [header, separator, ...rows].join("\n");
      return block.caption ? `${table}\n${block.caption}` : table;
    }
    case "chart": {
      const title = block.title ? `Chart: ${block.title}` : "Chart";
      const unit = block.unit ? ` (${block.unit})` : "";
      const bars = block.values.map((value, index) => `${index + 1}:${"#".repeat(Math.min(20, Math.max(0, Math.round(value))))}`).join(" ");
      return `${title}${unit}\nValues: ${block.values.join(", ")}\n${bars}`;
    }
    case "qr": {
      const label = block.label ? ` — ${block.label}` : "";
      return `[QR] ${block.content}${label}`;
    }
    case "barcode": {
      const format = block.format ? ` ${block.format}` : "";
      const label = block.label ? ` — ${block.label}` : "";
      return `[Barcode${format}] ${block.content}${label}`;
    }
    case "equation": {
      const label = block.label ? `${block.label}: ` : "";
      return `${label}${block.expression}`;
    }
    case "code": {
      const language = block.language ?? "";
      return `\`\`\`${language}\n${block.text}\n\`\`\``;
    }
    case "terminal": {
      const prompt = block.prompt ?? "$";
      return block.text
        .split("\n")
        .map((line) => `${prompt} ${line}`)
        .join("\n");
    }
    case "divider":
      return "----------------------------------------";
    case "checkbox":
      return `[${block.checked ? "x" : " "}] ${block.label}`;
    case "checklist": {
      const title = block.title ? `${block.title}\n` : "";
      const items = block.items.map((item) => `[${item.checked ? "x" : " "}] ${item.text}`).join("\n");
      return `${title}${items}`;
    }
    case "signature":
      return `Signature (${block.label}): ${block.name ?? "________________"}`;
    case "freehand": {
      const strokeCount = block.strokes?.length ?? 0;
      const label = block.label ? ` — ${block.label}` : "";
      return `[Freehand drawing${label}] ${strokeCount ? `${strokeCount} stroke(s)` : "blank canvas"}`;
    }
    case "datetime": {
      const shown = block.value ?? block.format ?? "YYYY-MM-DD HH:mm";
      return `${block.label}: ${shown}`;
    }
    case "html": {
      const text = stripHtml(block.html);
      return text.length > 0 ? text : "[HTML content]";
    }
    case "spacer":
      return "";
    default: {
      const exhaustive: never = block;
      return String(exhaustive);
    }
  }
}

/** Plain-text fallback summary for tests and CLI-style usage. */
export function renderTemplateText(template: Template): string {
  const lines: string[] = [template.name, "=".repeat(Math.min(42, Math.max(1, template.name.length))), ""];
  for (const block of template.blocks) {
    const rendered = renderBlockText(block);
    if (rendered.length > 0) {
      lines.push(rendered, "");
    }
  }
  if (template.placeholderData && Object.keys(template.placeholderData).length > 0) {
    lines.push("Placeholders:");
    for (const [key, value] of Object.entries(template.placeholderData)) {
      lines.push(`  ${key}: ${value}`);
    }
  }
  return lines.join("\n").trimEnd();
}
