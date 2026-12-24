export type TemplateCategory = "productivity" | "developer" | "personal" | "business" | "creative";

export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  "productivity",
  "developer",
  "personal",
  "business",
  "creative",
];

export interface HeadingBlock {
  type: "heading";
  text: string;
  level?: 1 | 2 | 3;
}

export interface ParagraphBlock {
  type: "paragraph";
  text: string;
  align?: "left" | "center" | "right";
}

export interface MarkdownBlock {
  type: "markdown";
  text: string;
}

export interface ImageBlock {
  type: "image";
  src?: string;
  alt?: string;
  width?: number;
  caption?: string;
}

export interface PdfExcerptBlock {
  type: "pdf_excerpt";
  text: string;
  title?: string;
  page?: number;
}

export interface TableBlock {
  type: "table";
  columns: string[];
  rows: string[][];
  caption?: string;
}

export interface ChartBlock {
  type: "chart";
  values: number[];
  title?: string;
  unit?: string;
}

export interface QrBlock {
  type: "qr";
  content: string;
  label?: string;
}

export interface BarcodeBlock {
  type: "barcode";
  content: string;
  format?: string;
  label?: string;
}

export interface EquationBlock {
  type: "equation";
  expression: string;
  label?: string;
}

export interface CodeBlock {
  type: "code";
  text: string;
  language?: string;
}

export interface TerminalBlock {
  type: "terminal";
  text: string;
  prompt?: string;
}

export interface DividerBlock {
  type: "divider";
  style?: "solid" | "dashed" | "dotted";
}

export interface CheckboxBlock {
  type: "checkbox";
  label: string;
  checked?: boolean;
}

export interface ChecklistItem {
  text: string;
  checked: boolean;
}

export interface ChecklistBlock {
  type: "checklist";
  items: ChecklistItem[];
  title?: string;
}

export interface SignatureBlock {
  type: "signature";
  label: string;
  name?: string;
}

export interface FreehandPoint {
  x: number;
  y: number;
}

export interface FreehandBlock {
  type: "freehand";
  strokes?: FreehandPoint[][];
  label?: string;
}

export interface DatetimeBlock {
  type: "datetime";
  label: string;
  format?: string;
  value?: string;
}

export interface HtmlBlock {
  type: "html";
  html: string;
}

export interface SpacerBlock {
  type: "spacer";
  height: number;
}

export type TemplateBlock =
  | HeadingBlock
  | ParagraphBlock
  | MarkdownBlock
  | ImageBlock
  | PdfExcerptBlock
  | TableBlock
  | ChartBlock
  | QrBlock
  | BarcodeBlock
  | EquationBlock
  | CodeBlock
  | TerminalBlock
  | DividerBlock
  | CheckboxBlock
  | ChecklistBlock
  | SignatureBlock
  | FreehandBlock
  | DatetimeBlock
  | HtmlBlock
  | SpacerBlock;

export type BlockType = TemplateBlock["type"];

export const BLOCK_TYPES: readonly BlockType[] = [
  "heading",
  "paragraph",
  "markdown",
  "image",
  "pdf_excerpt",
  "table",
  "chart",
  "qr",
  "barcode",
  "equation",
  "code",
  "terminal",
  "divider",
  "checkbox",
  "checklist",
  "signature",
  "freehand",
  "datetime",
  "html",
  "spacer",
];

export interface Template {
  id: string;
  name: string;
  category: TemplateCategory;
  description: string;
  blocks: TemplateBlock[];
  placeholderData?: Record<string, string>;
}

export interface CreateTemplateInput {
  id?: string;
  name: string;
  category: TemplateCategory;
  description?: string;
  blocks: TemplateBlock[];
  placeholderData?: Record<string, string>;
}
