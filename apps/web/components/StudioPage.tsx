"use client";

import * as React from "react";
import {
  AlignCenter,
  ArrowRight,
  Barcode,
  CalendarClock,
  ChartColumn,
  CheckSquare,
  Code2,
  Copy,
  Download,
  FileJson,
  FileText,
  FileUp,
  GripVertical,
  Heading,
  Image as ImageIcon,
  ListChecks,
  Minus,
  PenLine,
  Plus,
  Printer,
  QrCode,
  Redo2,
  Save,
  Sigma,
  Space,
  SquareCode,
  Table2,
  Terminal,
  Trash2,
  Type,
  Undo2,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  Divider,
  EmptyState,
  Field,
  Slider,
  Toggle,
  cn,
  inputClass,
  selectClass,
  textareaClass,
} from "@openprint/ui";
import { processGrayImage, type RasterSettings } from "@openprint/raster";
import {
  exportTemplate,
  listTemplates,
  type Template,
  type TemplateBlock,
  type TemplateCategory,
} from "@openprint/templates";
import { usePrinter } from "@/state/PrinterContext";
import { useToast } from "@/state/ToastContext";
import { useWorkspace } from "@/state/WorkspaceContext";
import {
  DEFAULT_TYPOGRAPHY,
  bitmapToPngDataUrl,
  fileToDataUrl,
  renderBlocksToGray,
  type RenderBlock,
} from "@/lib/canvasRender";
import { bitmapToPdfBlob } from "@/lib/pdfExport";
import { fileToStudioBlocks, IngestError, textToBlocks } from "@/lib/ingest";
import { downloadBlob, downloadDataUrl, downloadText, safeFilename } from "@/lib/format";
import { saveCustomTemplate } from "@/lib/idb";
import { PaperPreview, ZoomControls } from "./PaperPreview";
import { PrintPanel } from "./PrintPanel";
import { DEFAULT_RASTER_SETTINGS, RasterControls } from "./RasterControls";
import { SideSection, ThreePanel, type ThreePanelSide } from "./ThreePanel";

const STUDIO_RASTER_DEFAULTS: RasterSettings = {
  ...DEFAULT_RASTER_SETTINGS,
  algorithm: "threshold",
  threshold: 150,
};

const DRAFT_KEY = "openprint-studio-draft-v1";

interface PaletteItem {
  type: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PALETTE: PaletteItem[] = [
  { type: "heading", label: "Heading", icon: Heading },
  { type: "paragraph", label: "Paragraph", icon: Type },
  { type: "markdown", label: "Markdown", icon: FileText },
  { type: "code", label: "Code", icon: Code2 },
  { type: "terminal", label: "Terminal", icon: Terminal },
  { type: "image", label: "Image", icon: ImageIcon },
  { type: "table", label: "Table", icon: Table2 },
  { type: "chart", label: "Chart", icon: ChartColumn },
  { type: "qr", label: "QR code", icon: QrCode },
  { type: "barcode", label: "Barcode", icon: Barcode },
  { type: "equation", label: "Equation", icon: Sigma },
  { type: "divider", label: "Divider", icon: Minus },
  { type: "checkbox", label: "Checkbox", icon: CheckSquare },
  { type: "checklist", label: "Checklist", icon: ListChecks },
  { type: "signature", label: "Signature", icon: PenLine },
  { type: "datetime", label: "Date & time", icon: CalendarClock },
  { type: "html", label: "Custom HTML", icon: SquareCode },
  { type: "spacer", label: "Spacer", icon: Space },
];

function createBlock(type: string): RenderBlock {
  switch (type) {
    case "heading":
      return { type: "heading", text: "New heading", level: 2 };
    case "paragraph":
      return { type: "paragraph", text: "New paragraph text. Edit it in the inspector on the left." };
    case "markdown":
      return { type: "markdown", text: "## Markdown section\n\n- First point\n- Second point with **bold** text" };
    case "code":
      return { type: "code", language: "typescript", text: 'const printer = "openprint";\nconsole.log(printer);' };
    case "terminal":
      return { type: "terminal", prompt: "$", text: "openprint status\nPrinter ready · 384 px · 203 dpi" };
    case "image":
      return { type: "image", alt: "Image — choose a file" };
    case "table":
      return { type: "table", columns: ["Item", "Qty"], rows: [["Thermal paper", "1 roll"], ["Ink", "0 ml"]] };
    case "chart":
      return { type: "chart", title: "Weekly output", values: [3, 7, 5, 9] };
    case "qr":
      return { type: "qr", content: "https://example.com", label: "" };
    case "barcode":
      return { type: "barcode", content: "123456789", label: "" };
    case "equation":
      return { type: "equation", expression: "E = mc^2" };
    case "divider":
      return { type: "divider", style: "solid" };
    case "checkbox":
      return { type: "checkbox", label: "Checklist item", checked: false };
    case "checklist":
      return {
        type: "checklist",
        title: "Checklist",
        items: [
          { text: "First task", checked: false },
          { text: "Second task", checked: true },
        ],
      };
    case "signature":
      return { type: "signature", label: "Authorized by" };
    case "datetime":
      return { type: "datetime", label: "Printed", format: "datetime" };
    case "html":
      return { type: "html", html: "<p>HTML content is converted to plain text for thermal printing.</p>" };
    case "spacer":
      return { type: "spacer", height: 24 };
    default:
      return { type: "paragraph", text: "" };
  }
}

function summarize(block: RenderBlock): string {
  const text = (value: unknown, fallback = "") => (typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ") : fallback);
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "markdown":
    case "code":
    case "terminal":
      return text(block.text, "(empty)").slice(0, 90);
    case "image":
      return text(block.alt, text(block.src ? "image" : "(no image source)"));
    case "table": {
      const cols = Array.isArray(block.columns) ? block.columns : [];
      const rows = Array.isArray(block.rows) ? block.rows : [];
      return `${cols.join(", ") || "(empty table)"} · ${rows.length} row${rows.length === 1 ? "" : "s"}`;
    }
    case "chart":
      return `${text(block.title, "Chart")} · ${Array.isArray(block.values) ? block.values.length : 0} values`;
    case "qr":
      return text(block.content, "(empty QR)");
    case "barcode":
      return text(block.content, "(empty barcode)");
    case "equation":
      return text(block.expression, "(empty equation)");
    case "divider":
      return "Horizontal rule";
    case "checkbox":
      return `${block.checked ? "[x]" : "[ ]"} ${text(block.label, "")}`;
    case "checklist": {
      const items = Array.isArray(block.items) ? block.items : [];
      return `${text(block.title, "Checklist")} · ${items.length} item${items.length === 1 ? "" : "s"}`;
    }
    case "signature":
      return text(block.label, "Signature");
    case "datetime":
      return `${text(block.label, "Date")} · ${text(block.format, "datetime")}`;
    case "html":
      return text(block.html, "(empty HTML)").slice(0, 90);
    case "spacer":
      return `${typeof block.height === "number" ? block.height : 16} px`;
    case "pdf_excerpt":
      return text(block.title, text(block.text, "PDF excerpt"));
    case "freehand":
      return text(block.label, "Freehand drawing");
    default: {
      const fallback = block as RenderBlock;
      return text(fallback.text, text(fallback.content, `(${fallback.type})`));
    }
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function cloneForTemplate(block: RenderBlock): { block: RenderBlock; strippedImage: boolean } {
  const clean: RenderBlock = { type: block.type };
  const copyKey = (key: string) => {
    if (block[key] !== undefined) clean[key] = block[key];
  };
  switch (block.type) {
    case "heading":
      clean.text = typeof block.text === "string" && block.text.trim() ? block.text : "Heading";
      if (typeof block.level === "number") clean.level = Math.max(1, Math.min(3, Math.round(block.level)));
      return { block: clean, strippedImage: false };
    case "paragraph":
      clean.text = typeof block.text === "string" && block.text.trim() ? block.text : " ";
      if (block.align === "center" || block.align === "right") clean.align = block.align;
      return { block: clean, strippedImage: false };
    case "markdown":
      clean.text = typeof block.text === "string" ? block.text : "";
      return { block: clean, strippedImage: false };
    case "code":
      copyKey("text");
      copyKey("language");
      clean.text = typeof clean.text === "string" && clean.text.trim() ? clean.text : " ";
      return { block: clean, strippedImage: false };
    case "terminal":
      copyKey("text");
      copyKey("prompt");
      clean.text = typeof clean.text === "string" && clean.text.trim() ? clean.text : " ";
      return { block: clean, strippedImage: false };
    case "image": {
      const src = typeof block.src === "string" ? block.src : "";
      const isInline = src.startsWith("data:") || src.startsWith("blob:");
      const stripped = isInline && src.length > 2000 ? true : isInline;
      copyKey("alt");
      copyKey("caption");
      if (src && !stripped) clean.src = src;
      return { block: clean, strippedImage: stripped };
    }
    case "table": {
      let cols = Array.isArray(block.columns) ? block.columns.map((c) => String(c)).filter((c) => c.trim()) : [];
      if (!cols.length) cols = ["Column 1"];
      const rows = Array.isArray(block.rows)
        ? block.rows.map((row) => {
            const cells = Array.isArray(row) ? row.map((c) => String(c ?? "")) : [];
            return cols.map((_, i) => cells[i] ?? "");
          })
        : [];
      clean.columns = cols;
      clean.rows = rows;
      return { block: clean, strippedImage: false };
    }
    case "chart": {
      const values = Array.isArray(block.values) ? block.values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : [];
      clean.values = values.length ? values : [1];
      copyKey("title");
      copyKey("unit");
      return { block: clean, strippedImage: false };
    }
    case "qr":
      clean.content = typeof block.content === "string" && block.content ? block.content : "https://example.com";
      copyKey("label");
      return { block: clean, strippedImage: false };
    case "barcode":
      clean.content = typeof block.content === "string" && block.content ? block.content : "123456789";
      copyKey("label");
      return { block: clean, strippedImage: false };
    case "equation":
      clean.expression = typeof block.expression === "string" && block.expression ? block.expression : "E = mc^2";
      copyKey("label");
      return { block: clean, strippedImage: false };
    case "divider":
      if (block.style === "dashed" || block.style === "dotted") clean.style = block.style;
      return { block: clean, strippedImage: false };
    case "checkbox":
      clean.label = typeof block.label === "string" && block.label.trim() ? block.label : "Checklist item";
      clean.checked = Boolean(block.checked);
      return { block: clean, strippedImage: false };
    case "checklist": {
      const items = Array.isArray(block.items)
        ? block.items
            .filter((item): item is { text: string; checked: boolean } => Boolean(item) && typeof item === "object")
            .map((item) => ({
              text: String((item as { text?: unknown }).text ?? "").trim() || "Item",
              checked: Boolean((item as { checked?: unknown }).checked),
            }))
        : [];
      clean.items = items.length ? items.slice(0, 500) : [{ text: "Item", checked: false }];
      copyKey("title");
      return { block: clean, strippedImage: false };
    }
    case "signature":
      clean.label = typeof block.label === "string" && block.label.trim() ? block.label : "Signature";
      copyKey("name");
      return { block: clean, strippedImage: false };
    case "datetime":
      clean.label = typeof block.label === "string" && block.label.trim() ? block.label : "Date";
      copyKey("format");
      copyKey("value");
      return { block: clean, strippedImage: false };
    case "html":
      clean.html = typeof block.html === "string" && block.html.trim() ? block.html : "<p></p>";
      return { block: clean, strippedImage: false };
    case "spacer":
      clean.height = Math.max(0, Math.min(500, typeof block.height === "number" ? Math.round(block.height) : 16));
      return { block: clean, strippedImage: false };
    case "pdf_excerpt":
      clean.text = typeof block.text === "string" && block.text.trim() ? block.text : "Excerpt";
      copyKey("title");
      return { block: clean, strippedImage: false };
    case "freehand":
      copyKey("strokes");
      copyKey("label");
      return { block: clean, strippedImage: false };
    default: {
      const fallback = block as RenderBlock;
      return { block: { type: "paragraph", text: summarize(fallback) || "Imported block" }, strippedImage: false };
    }
  }
}

function BlockInspector({
  block,
  onChange,
  onDelete,
  onDuplicate,
}: {
  block: RenderBlock;
  onChange: (patch: Partial<RenderBlock>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}) {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const numVal = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

  const checklistText = () => {
    const items = Array.isArray(block.items) ? block.items : [];
    return items
      .map((item) => {
        const rec = item as { text?: unknown; checked?: unknown };
        return `${rec.checked ? "[x]" : "[ ]"} ${typeof rec.text === "string" ? rec.text : ""}`;
      })
      .join("\n");
  };
  const parseChecklist = (value: string) =>
    value.split("\n").map((line) => {
      const match = /^\s*\[(x|X| )\]\s*(.*)$/.exec(line);
      if (match) return { text: match[2], checked: match[1].toLowerCase() === "x" };
      return { text: line.replace(/^\s*[-*]\s*/, ""), checked: false };
    });

  const rowsText = () => {
    const rows = Array.isArray(block.rows) ? block.rows : [];
    return rows.map((row) => (Array.isArray(row) ? row.join(" | ") : String(row))).join("\n");
  };
  const parseRows = (value: string, columnCount: number) =>
    value.split("\n").map((line) => {
      const cells = line.split("|").map((c) => c.trim());
      return Array.from({ length: columnCount }, (_, i) => cells[i] ?? "");
    });

  const columns = Array.isArray(block.columns) ? block.columns.map(String) : [];

  const renderFields = () => {
    switch (block.type) {
      case "heading":
        return (
          <>
            <Field label="Text">
              <textarea className={textareaClass} rows={2} value={text(block.text)} onChange={(e) => onChange({ text: e.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Level">
                <select className={selectClass} value={String(numVal(block.level, 2))} onChange={(e) => onChange({ level: Number(e.target.value) })}>
                  <option value="1">H1 · large</option>
                  <option value="2">H2 · medium</option>
                  <option value="3">H3 · small</option>
                </select>
              </Field>
              <Field label="Align">
                <select className={selectClass} value={text(block.align) || "left"} onChange={(e) => onChange({ align: e.target.value })}>
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                </select>
              </Field>
            </div>
          </>
        );
      case "paragraph":
        return (
          <>
            <Field label="Text">
              <textarea className={textareaClass} rows={5} value={text(block.text)} onChange={(e) => onChange({ text: e.target.value })} />
            </Field>
            <div className="flex items-center justify-between gap-2">
              <Field label="Align" className="flex-1">
                <select className={selectClass} value={text(block.align) || "left"} onChange={(e) => onChange({ align: e.target.value })}>
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="right">Right</option>
                </select>
              </Field>
              <div className="pt-4">
                <Toggle checked={block.bold === true} onChange={(v) => onChange({ bold: v })} label="Bold" />
              </div>
            </div>
          </>
        );
      case "markdown":
        return (
          <Field label="Markdown" hint="Headings, lists, tables, code blocks and rules are supported.">
            <textarea className={textareaClass} rows={8} value={text(block.text)} onChange={(e) => onChange({ text: e.target.value })} />
          </Field>
        );
      case "html":
        return (
          <Field label="HTML" hint="Converted to plain text; scripts and styles are dropped. Never inserted into the page DOM.">
            <textarea className={textareaClass} rows={7} value={text(block.html)} onChange={(e) => onChange({ html: e.target.value })} />
          </Field>
        );
      case "code":
      case "terminal":
        return (
          <>
            {block.type === "code" ? (
              <Field label="Language">
                <input className={inputClass} value={text(block.language)} onChange={(e) => onChange({ language: e.target.value })} />
              </Field>
            ) : (
              <Field label="Prompt">
                <input className={inputClass} value={text(block.prompt) || "$"} onChange={(e) => onChange({ prompt: e.target.value })} />
              </Field>
            )}
            <Field label="Text" hint="Whitespace and line breaks are preserved.">
              <textarea className={textareaClass} rows={8} value={text(block.text)} onChange={(e) => onChange({ text: e.target.value })} />
            </Field>
          </>
        );
      case "image":
      case "freehand":
      case "pdf_excerpt": {
        const src = text(block.src);
        return (
          <>
            <Field label="Alt / label">
              <input className={inputClass} value={text(block.alt) || text(block.label) || text(block.title)} onChange={(e) => onChange({ alt: e.target.value })} />
            </Field>
            {block.type === "image" ? (
              <>
                {src ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={src} alt={text(block.alt) || "Selected image"} className="max-h-40 w-full rounded-md border border-border object-contain p-1 checker" />
                ) : null}
                <label className="flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border bg-surface-2 px-2 text-xs font-medium text-fg hover:border-fg/30">
                  <Upload className="h-3.5 w-3.5" />
                  {src ? "Replace image" : "Choose image"}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      try {
                        const dataUrl = await fileToDataUrl(file);
                        onChange({ src: dataUrl, alt: file.name });
                      } catch {
                        /* ignore */
                      }
                      e.target.value = "";
                    }}
                  />
                </label>
              </>
            ) : block.type === "pdf_excerpt" ? (
              <Field label="Excerpt text">
                <textarea className={textareaClass} rows={4} value={text(block.text)} onChange={(e) => onChange({ text: e.target.value })} />
              </Field>
            ) : (
              <p className="text-[11px] leading-4 text-muted">Freehand strokes render only when already rasterized by a template.</p>
            )}
          </>
        );
      }
      case "table":
        return (
          <>
            <Field label="Columns (comma separated)">
              <input
                className={inputClass}
                value={columns.join(", ")}
                onChange={(e) => {
                  const nextCols = e.target.value.split(",").map((c) => c.trim()).filter(Boolean);
                  const cols = nextCols.length ? nextCols : ["Column 1"];
                  const rows = (Array.isArray(block.rows) ? block.rows : []).map((row) => {
                    const cells = Array.isArray(row) ? row : [];
                    return cols.map((_, i) => String(cells[i] ?? ""));
                  });
                  onChange({ columns: cols, rows });
                }}
              />
            </Field>
            <Field label="Rows (one per line, cells separated by |)">
              <textarea
                className={textareaClass}
                rows={6}
                value={rowsText()}
                onChange={(e) => onChange({ rows: parseRows(e.target.value, Math.max(1, columns.length)) })}
              />
            </Field>
          </>
        );
      case "chart":
        return (
          <>
            <Field label="Title">
              <input className={inputClass} value={text(block.title)} onChange={(e) => onChange({ title: e.target.value })} />
            </Field>
            <Field label="Values (comma separated)">
              <input
                className={inputClass}
                value={(Array.isArray(block.values) ? block.values : []).join(", ")}
                onChange={(e) => {
                  const values = e.target.value
                    .split(",")
                    .map((v) => Number(v.trim()))
                    .filter((v) => Number.isFinite(v));
                  onChange({ values });
                }}
              />
            </Field>
          </>
        );
      case "qr":
      case "barcode":
        return (
          <>
            <Field label={block.type === "qr" ? "QR content" : "Code 128B content"} hint={block.type === "barcode" ? "Printable ASCII only." : undefined}>
              <textarea className={textareaClass} rows={3} value={text(block.content)} onChange={(e) => onChange({ content: e.target.value })} />
            </Field>
            <Field label="Label (optional)">
              <input className={inputClass} value={text(block.label)} onChange={(e) => onChange({ label: e.target.value })} />
            </Field>
          </>
        );
      case "equation":
        return (
          <Field label="Expression">
            <input className={inputClass} value={text(block.expression)} onChange={(e) => onChange({ expression: e.target.value })} />
          </Field>
        );
      case "divider":
        return (
          <Field label="Style">
            <select className={selectClass} value={text(block.style) || "solid"} onChange={(e) => onChange({ style: e.target.value })}>
              <option value="solid">Solid</option>
              <option value="dashed">Dashed</option>
              <option value="dotted">Dotted</option>
            </select>
          </Field>
        );
      case "checkbox":
        return (
          <>
            <Field label="Label">
              <input className={inputClass} value={text(block.label)} onChange={(e) => onChange({ label: e.target.value })} />
            </Field>
            <Toggle checked={block.checked === true} onChange={(v) => onChange({ checked: v })} label="Checked" />
          </>
        );
      case "checklist":
        return (
          <>
            <Field label="Title (optional)">
              <input className={inputClass} value={text(block.title)} onChange={(e) => onChange({ title: e.target.value })} />
            </Field>
            <Field label="Items" hint="One per line: [ ] todo or [x] done">
              <textarea className={textareaClass} rows={7} value={checklistText()} onChange={(e) => onChange({ items: parseChecklist(e.target.value) })} />
            </Field>
          </>
        );
      case "signature":
        return (
          <>
            <Field label="Label">
              <input className={inputClass} value={text(block.label)} onChange={(e) => onChange({ label: e.target.value })} />
            </Field>
            <Field label="Name (optional)">
              <input className={inputClass} value={text(block.name)} onChange={(e) => onChange({ name: e.target.value })} />
            </Field>
          </>
        );
      case "datetime":
        return (
          <>
            <Field label="Label">
              <input className={inputClass} value={text(block.label)} onChange={(e) => onChange({ label: e.target.value })} />
            </Field>
            <Field label="Format">
              <select className={selectClass} value={text(block.format) || "datetime"} onChange={(e) => onChange({ format: e.target.value })}>
                <option value="datetime">Date &amp; time</option>
                <option value="date">Date only</option>
                <option value="time">Time only</option>
                <option value="iso">ISO 8601</option>
              </select>
            </Field>
          </>
        );
      case "spacer":
        return (
          <Field label="Height" right={`${numVal(block.height, 16)} px`}>
            <Slider min={0} max={200} step={2} value={Math.min(500, numVal(block.height, 16))} onValueChange={(v) => onChange({ height: v })} />
          </Field>
        );
      default: {
        const fallback = block as RenderBlock;
        return (
          <Field label="Text">
            <textarea
              className={textareaClass}
              rows={4}
              value={text(fallback.text) || text(fallback.content)}
              onChange={(e) => onChange({ text: e.target.value })}
            />
          </Field>
        );
      }
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Badge tone="accent">{block.type}</Badge>
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" onClick={onDuplicate} aria-label="Duplicate block" title="Duplicate">
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={onDelete} aria-label="Delete block" title="Delete">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {renderFields()}
    </div>
  );
}

interface RenderedState {
  bitmap: NonNullable<ReturnType<typeof processGrayImage>["bitmap"]>;
  warnings: string[];
  textPreview: string;
}

export function StudioPage() {
  const {
    blocks,
    setBlocks,
    typography,
    setTypography,
    studioName,
    setStudioName,
    undo,
    redo,
    canUndo,
    canRedo,
    resetStudio,
    setActiveOutput,
  } = useWorkspace();
  const { profile } = usePrinter();
  const { toast } = useToast();

  const [rasterSettings, setRasterSettings] = React.useState<RasterSettings>(STUDIO_RASTER_DEFAULTS);
  const [selectedIndex, setSelectedIndex] = React.useState<number | null>(null);
  const [zoom, setZoom] = React.useState(1.5);
  const [mobileSide, setMobileSide] = React.useState<ThreePanelSide>("center");
  const [rendered, setRendered] = React.useState<RenderedState | null>(null);
  const [rendering, setRendering] = React.useState(true);
  const [renderError, setRenderError] = React.useState<string | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const [draggingIndex, setDraggingIndex] = React.useState<number | null>(null);
  const [templatePick, setTemplatePick] = React.useState("");
  const hydratedRef = React.useRef(false);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);
  const compositionInputRef = React.useRef<HTMLInputElement | null>(null);
  const templates = React.useMemo(() => listTemplates(), []);

  // Hydrate the local draft once.
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          blocks?: unknown;
          name?: unknown;
          typography?: unknown;
          rasterSettings?: unknown;
        };
        if (Array.isArray(parsed.blocks)) {
          resetStudio(parsed.blocks as RenderBlock[], typeof parsed.name === "string" ? parsed.name : undefined);
          if (parsed.typography && typeof parsed.typography === "object") {
            setTypography({ ...DEFAULT_TYPOGRAPHY, ...(parsed.typography as Record<string, unknown>) } as Partial<typeof DEFAULT_TYPOGRAPHY>);
          }
          if (parsed.rasterSettings && typeof parsed.rasterSettings === "object") {
            setRasterSettings({ ...STUDIO_RASTER_DEFAULTS, ...(parsed.rasterSettings as Record<string, unknown>) } as RasterSettings);
          }
        }
      }
    } catch {
      /* ignore corrupt draft */
    }
    hydratedRef.current = true;
  }, [resetStudio, setTypography]);

  // Persist the draft locally (debounced).
  React.useEffect(() => {
    if (!hydratedRef.current) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ blocks, name: studioName, typography, rasterSettings }));
      } catch {
        /* ignore quota errors */
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [blocks, studioName, typography, rasterSettings]);

  // Render the composition to the exact 1-bit bitmap passed to the printer.
  React.useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setRendering(true);
      try {
        const widthPx = profile.widthPx;
        const composed = await renderBlocksToGray(blocks, { widthPx, typography });
        if (cancelled) return;
        const output = processGrayImage(composed.gray, { ...rasterSettings, width: undefined });
        if (cancelled) return;
        const next: RenderedState = { bitmap: output.bitmap, warnings: composed.warnings, textPreview: composed.textPreview };
        setRendered(next);
        setRenderError(null);
        setActiveOutput({
          bitmap: output.bitmap,
          label: studioName,
          source: "studio",
          contentType: "application/x-openprint-composition",
          textPreview: composed.textPreview,
          meta: { blockCount: blocks.length, warnings: composed.warnings },
        });
      } catch (error) {
        if (!cancelled) setRenderError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!cancelled) setRendering(false);
      }
    }, 70);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [blocks, typography, rasterSettings, profile.widthPx, studioName, setActiveOutput]);

  const selectedBlock = selectedIndex !== null && selectedIndex < blocks.length ? blocks[selectedIndex] : null;

  const updateSelected = React.useCallback(
    (patch: Partial<RenderBlock>) => {
      if (selectedIndex === null) return;
      setBlocks((prev) => prev.map((b, i) => (i === selectedIndex ? ({ ...b, ...patch } as RenderBlock) : b)));
    },
    [selectedIndex, setBlocks],
  );

  const addBlock = React.useCallback(
    (type: string) => {
      const block = createBlock(type);
      setBlocks((prev) => {
        const index = selectedIndex !== null && selectedIndex < prev.length ? selectedIndex + 1 : prev.length;
        setSelectedIndex(index);
        return [...prev.slice(0, index), block, ...prev.slice(index)];
      });
    },
    [selectedIndex, setBlocks],
  );

  const deleteBlock = React.useCallback(
    (index: number) => {
      setBlocks((prev) => prev.filter((_, i) => i !== index));
      setSelectedIndex((current) => {
        if (current === null) return null;
        if (current === index) return null;
        return current > index ? current - 1 : current;
      });
    },
    [setBlocks],
  );

  const duplicateBlock = React.useCallback(
    (index: number) => {
      setBlocks((prev) => {
        const source = prev[index];
        if (!source) return prev;
        let copy: RenderBlock;
        try {
          copy = structuredClone(source);
        } catch {
          copy = JSON.parse(JSON.stringify(source)) as RenderBlock;
        }
        const next = [...prev.slice(0, index + 1), copy, ...prev.slice(index + 1)];
        setSelectedIndex(index + 1);
        return next;
      });
    },
    [setBlocks],
  );

  const moveBlock = React.useCallback(
    (from: number, to: number) => {
      if (from === to) return;
      setBlocks((prev) => {
        if (from < 0 || from >= prev.length || to < 0 || to >= prev.length) return prev;
        const next = [...prev];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return next;
      });
      setSelectedIndex((current) => {
        if (current === null) return null;
        if (current === from) return to;
        if (from < current && to >= current) return current - 1;
        if (from > current && to <= current) return current + 1;
        return current;
      });
    },
    [setBlocks],
  );

  const ingestFiles = React.useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const added: RenderBlock[] = [];
      const notes: string[] = [];
      for (const file of files) {
        try {
          const result = await fileToStudioBlocks(file);
          added.push(...result.blocks);
          notes.push(...result.warnings);
          toast(`Added ${result.label} (${result.kind}).`, "success");
        } catch (error) {
          if (error instanceof IngestError) toast(error.message, error.code === "use-documents" ? "info" : "error");
          else toast(error instanceof Error ? error.message : String(error), "error");
        }
      }
      if (added.length) {
        setBlocks((prev) => [...prev, ...added]);
        setSelectedIndex(null);
        setMobileSide("center");
      }
      for (const note of notes) toast(note, "warning");
    },
    [setBlocks, toast],
  );

  // Keyboard shortcuts: undo/redo, duplicate, delete, escape.
  const shortcutRef = React.useRef({ undo, redo, duplicateBlock, deleteBlock, selectedIndex });
  shortcutRef.current = { undo, redo, duplicateBlock, deleteBlock, selectedIndex };
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) shortcutRef.current.redo();
        else shortcutRef.current.undo();
      } else if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        shortcutRef.current.redo();
      } else if (mod && event.key.toLowerCase() === "d") {
        const idx = shortcutRef.current.selectedIndex;
        if (idx !== null) {
          event.preventDefault();
          shortcutRef.current.duplicateBlock(idx);
        }
      } else if ((event.key === "Delete" || event.key === "Backspace") && shortcutRef.current.selectedIndex !== null) {
        event.preventDefault();
        shortcutRef.current.deleteBlock(shortcutRef.current.selectedIndex);
      } else if (event.key === "Escape") {
        setSelectedIndex(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Paste files or text into the composition.
  React.useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const data = event.clipboardData;
      if (!data) return;
      const files = Array.from(data.files ?? []);
      if (files.length) {
        event.preventDefault();
        void ingestFiles(files);
        return;
      }
      const plain = data.getData("text/plain");
      if (plain && plain.trim()) {
        event.preventDefault();
        const newBlocks = textToBlocks(plain);
        setBlocks((prev) => [...prev, ...newBlocks]);
        toast(`Pasted ${newBlocks.length} text block${newBlocks.length === 1 ? "" : "s"}.`, "success");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [ingestFiles, setBlocks, toast]);

  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) {
      await ingestFiles(files);
      return;
    }
    const text = event.dataTransfer.getData("text/plain");
    if (text && text.trim()) {
      const newBlocks = textToBlocks(text);
      setBlocks((prev) => [...prev, ...newBlocks]);
      toast("Dropped text into the composition.", "success");
    }
  };

  const exportPng = () => {
    if (!rendered) return;
    downloadDataUrl(`${safeFilename(studioName)}.png`, bitmapToPngDataUrl(rendered.bitmap, 2));
    toast("Exported PNG.", "success");
  };

  const exportPdf = () => {
    if (!rendered) return;
    downloadBlob(`${safeFilename(studioName)}.pdf`, bitmapToPdfBlob(rendered.bitmap, { title: studioName }));
    toast("Exported PDF.", "success");
  };

  const exportComposition = () => {
    const payload = {
      format: "openprint.composition",
      version: 1,
      name: studioName,
      blocks,
      typography,
      rasterSettings,
      exportedAt: new Date().toISOString(),
    };
    downloadText(`${safeFilename(studioName)}.openprint.json`, JSON.stringify(payload, null, 2));
  };

  const importCompositionFile = async (file: File) => {
    if (file.size > 12_000_000) {
      toast("Composition file is larger than 12 MB.", "error");
      return;
    }
    try {
      const parsed = JSON.parse(await file.text()) as {
        format?: unknown;
        blocks?: unknown;
        name?: unknown;
        typography?: unknown;
        rasterSettings?: unknown;
      };
      if (parsed.format !== "openprint.composition" || !Array.isArray(parsed.blocks)) {
        toast("Not an OpenPrint composition file (missing format or blocks).", "error");
        return;
      }
      const safeBlocks = parsed.blocks.filter((b): b is RenderBlock => Boolean(b) && typeof b === "object" && typeof (b as { type?: unknown }).type === "string").slice(0, 500);
      resetStudio(safeBlocks, typeof parsed.name === "string" ? parsed.name : file.name.replace(/\.openprint\.json$|\.json$/i, ""));
      if (parsed.typography && typeof parsed.typography === "object") {
        setTypography(parsed.typography as Partial<typeof DEFAULT_TYPOGRAPHY>);
      }
      if (parsed.rasterSettings && typeof parsed.rasterSettings === "object") {
        setRasterSettings({ ...STUDIO_RASTER_DEFAULTS, ...(parsed.rasterSettings as Record<string, unknown>) } as RasterSettings);
      }
      toast(`Imported composition (${safeBlocks.length} blocks).`, "success");
    } catch {
      toast("Could not parse the composition JSON file.", "error");
    }
  };

  const saveAsTemplate = async () => {
    let stripped = 0;
    const converted = blocks.map((block) => {
      const result = cloneForTemplate(block);
      if (result.strippedImage) stripped++;
      return result.block;
    });
    const template: Template = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: studioName.trim() || "Untitled composition",
      category: "personal" as TemplateCategory,
      description: "Saved from Studio",
      blocks: converted as unknown as TemplateBlock[],
    };
    try {
      exportTemplate(template); // strict validation
    } catch (error) {
      toast(`Could not save template: ${error instanceof Error ? error.message : String(error)}`, "error");
      return;
    }
    await saveCustomTemplate(template);
    if (stripped > 0) {
      toast(`Saved template "${template.name}". ${stripped} inline image${stripped === 1 ? " was" : "s were"} replaced with a placeholder — use Export JSON to keep embedded images.`, "warning");
    } else {
      toast(`Saved template "${template.name}" to your library.`, "success");
    }
  };

  const loadTemplate = (id: string) => {
    setTemplatePick("");
    const template = templates.find((t) => t.id === id);
    if (!template) return;
    resetStudio(template.blocks as unknown as RenderBlock[], template.name);
    setSelectedIndex(null);
    setRasterSettings(STUDIO_RASTER_DEFAULTS);
    toast(`Loaded template "${template.name}".`, "success");
  };

  return (
    <>
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        data-testid="studio-file-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void ingestFiles(files);
        }}
      />
      <input
        ref={compositionInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importCompositionFile(file);
        }}
      />

      <ThreePanel
        leftLabel="Sources"
        centerLabel="Paper"
        rightLabel="Print"
        mobileSide={mobileSide}
        onMobileSideChange={setMobileSide}
        left={
          <>
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
              <div>
                <div className="text-[13px] font-semibold">Sources</div>
                <div className="text-[11px] text-muted">Upload, palette, inspector</div>
              </div>
              <Button size="sm" variant="outline" onClick={() => uploadInputRef.current?.click()} data-testid="studio-upload">
                <Upload className="h-3.5 w-3.5" /> Upload
              </Button>
            </div>
            <div className="border-b border-border px-3 py-2.5">
              <p className="text-[11px] leading-4 text-muted">
                Tap Upload or drop files on the paper to add pictures, SVG, Markdown, HTML, JSON, CSV or plain text. You can
                also paste from the clipboard. Everything is processed locally.
              </p>
            </div>

            <SideSection title="Add block">
              <div className="grid grid-cols-2 gap-1.5">
                {PALETTE.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => {
                        if (item.type === "image") uploadInputRef.current?.click();
                        else addBlock(item.type);
                      }}
                      title={item.type === "image" ? "Choose a picture to add" : undefined}
                      className="flex h-9 items-center gap-1.5 rounded-md border border-border bg-bg px-2 text-left text-[11px] font-medium text-fg transition-colors hover:border-fg/30 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 sm:h-8"
                      data-testid={`add-block-${item.type}`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </SideSection>

            <SideSection title={selectedBlock ? `Inspector · ${selectedBlock.type}` : "Inspector"}>
              {selectedBlock && selectedIndex !== null ? (
                <BlockInspector
                  block={selectedBlock}
                  onChange={updateSelected}
                  onDelete={() => deleteBlock(selectedIndex)}
                  onDuplicate={() => duplicateBlock(selectedIndex)}
                />
              ) : (
                <p className="text-[11px] leading-4 text-muted">
                  Select a block in the composition list below the paper preview to edit its content. Drag blocks to reorder them.
                </p>
              )}
            </SideSection>

            <SideSection title="Start from template" defaultOpen={false}>
              <Field label="Template library">
                <select className={selectClass} value={templatePick} onChange={(e) => loadTemplate(e.target.value)} data-testid="studio-template-select">
                  <option value="">Choose a template…</option>
                  {templates.slice(0, 40).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.category}
                    </option>
                  ))}
                </select>
              </Field>
              <p className="text-[11px] leading-4 text-muted">Loading a template replaces the current composition. Undo history is cleared.</p>
            </SideSection>
          </>
        }
        center={
          <div
            className={cn("relative flex min-h-0 flex-1 flex-col", dragActive && "drop-active")}
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragActive(false);
            }}
            onDrop={(e) => void onDrop(e)}
            data-testid="studio-dropzone"
          >
            <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-2">
              <input
                className="h-7 min-w-[140px] flex-1 rounded-md border border-transparent bg-transparent px-1 text-[13px] font-semibold text-fg hover:border-border focus:border-accent/60 focus:bg-bg focus:outline-none"
                value={studioName}
                onChange={(e) => setStudioName(e.target.value)}
                aria-label="Composition name"
                data-testid="studio-name"
              />
              <div className="flex items-center gap-0.5">
                <Button size="icon-sm" variant="ghost" onClick={undo} disabled={!canUndo} title="Undo (⌘Z)" aria-label="Undo">
                  <Undo2 className="h-3.5 w-3.5" />
                </Button>
                <Button size="icon-sm" variant="ghost" onClick={redo} disabled={!canRedo} title="Redo (⇧⌘Z)" aria-label="Redo">
                  <Redo2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="hidden sm:block">
                <ZoomControls zoom={zoom} onChange={setZoom} />
              </div>
              <Button size="icon-sm" variant="ghost" className="xl:hidden" onClick={() => uploadInputRef.current?.click()} aria-label="Upload files" title="Upload files">
                <Upload className="h-3.5 w-3.5" />
              </Button>
              <div className="flex items-center gap-0.5">
                <Button size="sm" variant="ghost" onClick={exportPng} disabled={!rendered} title="Export rendered composition as PNG">
                  <Download className="h-3.5 w-3.5" /> PNG
                </Button>
                <Button size="sm" variant="ghost" onClick={exportPdf} disabled={!rendered} title="Export rendered composition as PDF">
                  PDF
                </Button>
                <Button size="sm" variant="ghost" className="hidden sm:inline-flex" onClick={() => compositionInputRef.current?.click()} title="Import composition JSON">
                  <FileUp className="h-3.5 w-3.5" /> Import
                </Button>
                <Button size="sm" variant="ghost" className="hidden sm:inline-flex" onClick={exportComposition} title="Export composition as JSON">
                  <FileJson className="h-3.5 w-3.5" /> JSON
                </Button>
                <Button size="sm" variant="outline" onClick={() => void saveAsTemplate()} disabled={!rendered} title="Save as reusable template" data-testid="studio-save-template">
                  <Save className="h-3.5 w-3.5" /> Template
                </Button>
              </div>
            </div>

            <div className="flex flex-1 flex-col items-center gap-3 overflow-y-auto px-4 py-6">
              {rendering && !rendered ? (
                <div className="flex h-64 w-[240px] items-center justify-center rounded-sm border border-dashed border-border text-[11px] text-muted">
                  Rendering composition…
                </div>
              ) : null}
              {renderError ? (
                <div className="w-full max-w-md rounded-md border border-error/40 bg-error/10 p-3 text-[12px] text-fg">
                  Render error: {renderError}
                </div>
              ) : null}
              {rendered ? (
                <PaperPreview
                  bitmap={rendered.bitmap}
                  zoom={zoom}
                  maxHeightClass="max-h-[calc(100vh-410px)] min-h-[180px]"
                  className={rendering ? "opacity-70 transition-opacity" : "transition-opacity"}
                />
              ) : null}
              {rendered && rendered.warnings.length > 0 ? (
                <div className="w-full max-w-xl rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] leading-4 text-fg">
                  {rendered.warnings.slice(0, 4).map((warning, i) => (
                    <div key={i}>• {warning}</div>
                  ))}
                </div>
              ) : null}
              {dragActive ? (
                <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-accent/5">
                  <div className="rounded-md border border-border bg-surface px-4 py-2 text-[12px] font-medium shadow-panel">
                    Drop files to add them to the composition
                  </div>
                </div>
              ) : null}
            </div>

            <div className="border-t border-border bg-surface">
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-muted">
                    Composition · {blocks.length} block{blocks.length === 1 ? "" : "s"}
                  </span>
                  <span className="hidden font-mono text-[10px] text-muted/70 sm:inline">Drag to reorder · ⌘Z undo · Del remove</span>
                </div>
                <Button size="xs" variant="ghost" onClick={() => addBlock("paragraph")}>
                  <Plus className="h-3 w-3" /> Paragraph
                </Button>
              </div>
              {blocks.length === 0 ? (
                <div className="px-3 pb-3">
                  <EmptyState
                    title="Empty composition"
                    description="Add a block from the palette, drop a file on the paper, or paste text."
                    action={
                      <Button size="sm" variant="outline" onClick={() => uploadInputRef.current?.click()}>
                        <Upload className="h-3.5 w-3.5" /> Upload a file
                      </Button>
                    }
                  />
                </div>
              ) : (
                <ul className="max-h-[32vh] space-y-1 overflow-y-auto px-2 pb-2" data-testid="composition-list">
                  {blocks.map((block, index) => (
                    <li
                      key={index}
                      draggable
                      onDragStart={(e) => {
                        setDraggingIndex(index);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(index));
                      }}
                      onDragOver={(e) => {
                        if (draggingIndex !== null) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const from = draggingIndex ?? Number(e.dataTransfer.getData("text/plain"));
                        setDraggingIndex(null);
                        if (Number.isInteger(from) && from !== index) moveBlock(from, index);
                      }}
                      onDragEnd={() => setDraggingIndex(null)}
                      className={cn(
                        "flex items-center gap-1.5 rounded-md border px-2 py-1.5 transition-colors",
                        selectedIndex === index
                          ? "border-accent/60 bg-accent/5"
                          : draggingIndex === index
                            ? "border-border bg-surface-2 opacity-60"
                            : "border-border bg-bg hover:border-fg/25",
                      )}
                      data-testid={`composition-block-${index}`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedIndex(selectedIndex === index ? null : index)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
                        aria-label={`Select ${block.type} block ${index + 1}`}
                        aria-pressed={selectedIndex === index}
                      >
                        <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-muted" aria-hidden />
                        <Badge tone={selectedIndex === index ? "accent" : "neutral"} className="shrink-0">
                          {block.type}
                        </Badge>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-fg">{summarize(block)}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          aria-label="Move block up"
                          title="Move up"
                          disabled={index === 0}
                          onClick={() => moveBlock(index, index - 1)}
                          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30"
                        >
                          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M6 2.5 10 8H2z" fill="currentColor" /></svg>
                        </button>
                        <button
                          type="button"
                          aria-label="Move block down"
                          title="Move down"
                          disabled={index === blocks.length - 1}
                          onClick={() => moveBlock(index, index + 1)}
                          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30"
                        >
                          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M6 9.5 2 4h8z" fill="currentColor" /></svg>
                        </button>
                        <button
                          type="button"
                          aria-label="Duplicate block"
                          title="Duplicate"
                          onClick={() => duplicateBlock(index)}
                          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label="Delete block"
                          title="Delete"
                          onClick={() => deleteBlock(index)}
                          className="rounded p-1 text-muted hover:bg-surface-2 hover:text-error"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {rendered ? (
              <div className="sticky bottom-0 z-10 border-t border-border bg-surface/95 px-3 py-2.5 backdrop-blur xl:hidden">
                <Button
                  variant="accent"
                  size="md"
                  className="w-full justify-between"
                  onClick={() => setMobileSide("right")}
                  data-testid="studio-continue-print"
                >
                  <span className="flex items-center gap-2">
                    <Printer className="h-4 w-4" /> Continue to print
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </div>
            ) : null}
          </div>
        }
        right={
          <PrintPanel
            bitmap={rendered?.bitmap ?? null}
            label={studioName}
            source="studio"
            contentType="application/x-openprint-composition"
            textPreview={rendered?.textPreview}
            rasterSettings={rasterSettings}
            extraControlsTitle="Typography & raster"
            extraControls={
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Font" htmlFor="studio-font">
                    <select
                      id="studio-font"
                      className={selectClass}
                      value={typography.font}
                      onChange={(e) => setTypography({ font: e.target.value as typeof typography.font })}
                    >
                      <option value="sans">Sans</option>
                      <option value="mono">Monospace</option>
                      <option value="serif">Serif</option>
                    </select>
                  </Field>
                  <Field label="Font size" htmlFor="studio-fontsize" right={`${typography.fontSize} px`}>
                    <Slider
                      id="studio-fontsize"
                      min={10}
                      max={24}
                      value={typography.fontSize}
                      onValueChange={(v) => setTypography({ fontSize: v })}
                    />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Line height" htmlFor="studio-lineheight" right={typography.lineHeight.toFixed(2)}>
                    <Slider
                      id="studio-lineheight"
                      min={1.1}
                      max={2}
                      step={0.05}
                      value={typography.lineHeight}
                      onValueChange={(v) => setTypography({ lineHeight: v })}
                    />
                  </Field>
                  <Field label="Margin" htmlFor="studio-margin" right={`${typography.margin} px`}>
                    <Slider
                      id="studio-margin"
                      min={4}
                      max={30}
                      value={typography.margin}
                      onValueChange={(v) => setTypography({ margin: v })}
                    />
                  </Field>
                </div>
                <Field label="Footer" htmlFor="studio-footer">
                  <input
                    id="studio-footer"
                    className={inputClass}
                    placeholder="Optional footer printed at the bottom"
                    value={typography.footer}
                    onChange={(e) => setTypography({ footer: e.target.value })}
                  />
                </Field>
                <Divider />
                <RasterControls settings={rasterSettings} onChange={(patch) => setRasterSettings((prev) => ({ ...prev, ...patch }))} />
              </div>
            }
          />
        }
      />
    </>
  );
}
