import {
  BLOCK_TYPES,
  TEMPLATE_CATEGORIES,
  type Template,
  type TemplateBlock,
  type TemplateCategory,
} from "./types";

export class TemplateValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateValidationError";
  }
}

export const MAX_TEMPLATE_BYTES = 256 * 1024;
const MAX_TEMPLATE_JSON_CHARS = 4 * 1024 * 1024;

const DANGEROUS_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];
const CATEGORY_VALUES = TEMPLATE_CATEGORIES;

interface StringRule {
  max: number;
  required?: boolean;
}

interface NumberRule {
  min: number;
  max: number;
  integer?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoDangerousKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoDangerousKeys(item, `${path}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.includes(key)) {
      throw new TemplateValidationError(`Disallowed key "${key}" at ${path}`);
    }
    assertNoDangerousKeys(value[key], `${path}.${key}`);
  }
}

function checkKeys(obj: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new TemplateValidationError(`Unknown field "${key}" at ${path}`);
    }
  }
}

function stringField(value: unknown, path: string, rule: StringRule): string | undefined {
  if (value === undefined) {
    if (rule.required) throw new TemplateValidationError(`${path} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new TemplateValidationError(`${path} must be a string`);
  if (value.length > rule.max) throw new TemplateValidationError(`${path} exceeds ${rule.max} characters`);
  if (rule.required && value.trim().length === 0) throw new TemplateValidationError(`${path} is required`);
  return value;
}

function numberField(value: unknown, path: string, rule: NumberRule, required: boolean): number | undefined {
  if (value === undefined) {
    if (required) throw new TemplateValidationError(`${path} is required`);
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TemplateValidationError(`${path} must be a finite number`);
  }
  if (rule.integer && !Number.isInteger(value)) {
    throw new TemplateValidationError(`${path} must be an integer`);
  }
  if (value < rule.min || value > rule.max) {
    throw new TemplateValidationError(`${path} must be between ${rule.min} and ${rule.max}`);
  }
  return value;
}

function booleanField(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new TemplateValidationError(`${path} must be a boolean`);
  return value;
}

function validateStringArray(value: unknown, path: string, maxItems: number, maxLength: number, minItems = 0): void {
  if (!Array.isArray(value)) throw new TemplateValidationError(`${path} must be an array`);
  if (value.length < minItems) throw new TemplateValidationError(`${path} must have at least ${minItems} item(s)`);
  if (value.length > maxItems) throw new TemplateValidationError(`${path} has too many items (max ${maxItems})`);
  value.forEach((item, index) => {
    if (typeof item !== "string") throw new TemplateValidationError(`${path}[${index}] must be a string`);
    if (item.length > maxLength) throw new TemplateValidationError(`${path}[${index}] exceeds ${maxLength} characters`);
  });
}

function validateChecklistItems(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new TemplateValidationError(`${path} must be an array`);
  if (value.length === 0) throw new TemplateValidationError(`${path} must have at least 1 item`);
  if (value.length > 500) throw new TemplateValidationError(`${path} has too many items (max 500)`);
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) throw new TemplateValidationError(`${itemPath} must be an object`);
    checkKeys(item, ["text", "checked"], itemPath);
    stringField(item.text, `${itemPath}.text`, { max: 500, required: true });
    if (typeof item.checked !== "boolean") throw new TemplateValidationError(`${itemPath}.checked must be a boolean`);
  });
}

function validateFreehandStrokes(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new TemplateValidationError(`${path} must be an array`);
  if (value.length > 300) throw new TemplateValidationError(`${path} has too many strokes (max 300)`);
  value.forEach((stroke, sIndex) => {
    const strokePath = `${path}[${sIndex}]`;
    if (!Array.isArray(stroke)) throw new TemplateValidationError(`${strokePath} must be an array`);
    if (stroke.length > 2000) throw new TemplateValidationError(`${strokePath} has too many points (max 2000)`);
    stroke.forEach((point, pIndex) => {
      const pointPath = `${strokePath}[${pIndex}]`;
      if (!isRecord(point)) throw new TemplateValidationError(`${pointPath} must be an object`);
      checkKeys(point, ["x", "y"], pointPath);
      numberField(point.x, `${pointPath}.x`, { min: -10000, max: 10000 }, true);
      numberField(point.y, `${pointPath}.y`, { min: -10000, max: 10000 }, true);
    });
  });
}

function validateBlock(value: unknown, path: string): TemplateBlock {
  if (!isRecord(value)) throw new TemplateValidationError(`${path} must be an object`);
  const type = value.type;
  if (typeof type !== "string" || !(BLOCK_TYPES as readonly string[]).includes(type)) {
    throw new TemplateValidationError(`Unknown block type "${String(type)}" at ${path}`);
  }

  switch (type) {
    case "heading": {
      checkKeys(value, ["type", "text", "level"], path);
      stringField(value.text, `${path}.text`, { max: 2000, required: true });
      if (value.level !== undefined && value.level !== 1 && value.level !== 2 && value.level !== 3) {
        throw new TemplateValidationError(`${path}.level must be 1, 2, or 3`);
      }
      break;
    }
    case "paragraph": {
      checkKeys(value, ["type", "text", "align"], path);
      stringField(value.text, `${path}.text`, { max: 20000, required: true });
      if (value.align !== undefined && value.align !== "left" && value.align !== "center" && value.align !== "right") {
        throw new TemplateValidationError(`${path}.align must be left, center, or right`);
      }
      break;
    }
    case "markdown": {
      checkKeys(value, ["type", "text"], path);
      stringField(value.text, `${path}.text`, { max: 20000, required: true });
      break;
    }
    case "image": {
      checkKeys(value, ["type", "src", "alt", "width", "caption"], path);
      stringField(value.src, `${path}.src`, { max: 2048 });
      stringField(value.alt, `${path}.alt`, { max: 300 });
      stringField(value.caption, `${path}.caption`, { max: 500 });
      numberField(value.width, `${path}.width`, { min: 1, max: 2000 }, false);
      break;
    }
    case "pdf_excerpt": {
      checkKeys(value, ["type", "text", "title", "page"], path);
      stringField(value.text, `${path}.text`, { max: 20000, required: true });
      stringField(value.title, `${path}.title`, { max: 300 });
      numberField(value.page, `${path}.page`, { min: 1, max: 10000, integer: true }, false);
      break;
    }
    case "table": {
      checkKeys(value, ["type", "columns", "rows", "caption"], path);
      validateStringArray(value.columns, `${path}.columns`, 40, 500, 1);
      if (!Array.isArray(value.rows)) throw new TemplateValidationError(`${path}.rows must be an array`);
      if (value.rows.length > 500) throw new TemplateValidationError(`${path}.rows has too many rows (max 500)`);
      const columnCount = (value.columns as unknown[]).length;
      value.rows.forEach((row, rIndex) => {
        const rowPath = `${path}.rows[${rIndex}]`;
        if (!Array.isArray(row)) throw new TemplateValidationError(`${rowPath} must be an array`);
        if (row.length !== columnCount) {
          throw new TemplateValidationError(`${rowPath} must have ${columnCount} cells to match columns`);
        }
        row.forEach((cell, cIndex) => {
          stringField(cell, `${rowPath}[${cIndex}]`, { max: 500, required: false });
        });
      });
      stringField(value.caption, `${path}.caption`, { max: 500 });
      break;
    }
    case "chart": {
      checkKeys(value, ["type", "values", "title", "unit"], path);
      if (!Array.isArray(value.values)) throw new TemplateValidationError(`${path}.values must be an array`);
      if (value.values.length === 0) throw new TemplateValidationError(`${path}.values must have at least 1 value`);
      if (value.values.length > 1000) throw new TemplateValidationError(`${path}.values has too many values (max 1000)`);
      value.values.forEach((v, index) => {
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new TemplateValidationError(`${path}.values[${index}] must be a finite number`);
        }
      });
      stringField(value.title, `${path}.title`, { max: 200 });
      stringField(value.unit, `${path}.unit`, { max: 40 });
      break;
    }
    case "qr": {
      checkKeys(value, ["type", "content", "label"], path);
      stringField(value.content, `${path}.content`, { max: 2000, required: true });
      stringField(value.label, `${path}.label`, { max: 200 });
      break;
    }
    case "barcode": {
      checkKeys(value, ["type", "content", "format", "label"], path);
      stringField(value.content, `${path}.content`, { max: 200, required: true });
      stringField(value.format, `${path}.format`, { max: 40 });
      stringField(value.label, `${path}.label`, { max: 200 });
      break;
    }
    case "equation": {
      checkKeys(value, ["type", "expression", "label"], path);
      stringField(value.expression, `${path}.expression`, { max: 1000, required: true });
      stringField(value.label, `${path}.label`, { max: 200 });
      break;
    }
    case "code": {
      checkKeys(value, ["type", "text", "language"], path);
      stringField(value.text, `${path}.text`, { max: 20000, required: true });
      stringField(value.language, `${path}.language`, { max: 40 });
      break;
    }
    case "terminal": {
      checkKeys(value, ["type", "text", "prompt"], path);
      stringField(value.text, `${path}.text`, { max: 20000, required: true });
      stringField(value.prompt, `${path}.prompt`, { max: 100 });
      break;
    }
    case "divider": {
      checkKeys(value, ["type", "style"], path);
      if (value.style !== undefined && value.style !== "solid" && value.style !== "dashed" && value.style !== "dotted") {
        throw new TemplateValidationError(`${path}.style must be solid, dashed, or dotted`);
      }
      break;
    }
    case "checkbox": {
      checkKeys(value, ["type", "label", "checked"], path);
      stringField(value.label, `${path}.label`, { max: 500, required: true });
      booleanField(value.checked, `${path}.checked`);
      break;
    }
    case "checklist": {
      checkKeys(value, ["type", "items", "title"], path);
      validateChecklistItems(value.items, `${path}.items`);
      stringField(value.title, `${path}.title`, { max: 200 });
      break;
    }
    case "signature": {
      checkKeys(value, ["type", "label", "name"], path);
      stringField(value.label, `${path}.label`, { max: 300, required: true });
      stringField(value.name, `${path}.name`, { max: 200 });
      break;
    }
    case "freehand": {
      checkKeys(value, ["type", "strokes", "label"], path);
      if (value.strokes !== undefined) validateFreehandStrokes(value.strokes, `${path}.strokes`);
      stringField(value.label, `${path}.label`, { max: 300 });
      break;
    }
    case "datetime": {
      checkKeys(value, ["type", "label", "format", "value"], path);
      stringField(value.label, `${path}.label`, { max: 200, required: true });
      stringField(value.format, `${path}.format`, { max: 80 });
      stringField(value.value, `${path}.value`, { max: 500 });
      break;
    }
    case "html": {
      checkKeys(value, ["type", "html"], path);
      stringField(value.html, `${path}.html`, { max: 20000, required: true });
      break;
    }
    case "spacer": {
      checkKeys(value, ["type", "height"], path);
      numberField(value.height, `${path}.height`, { min: 0, max: 500 }, true);
      break;
    }
    default:
      throw new TemplateValidationError(`Unknown block type "${type}" at ${path}`);
  }
  return value as unknown as TemplateBlock;
}

function validatePlaceholderData(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TemplateValidationError(`${path} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > 100) throw new TemplateValidationError(`${path} has too many entries (max 100)`);
  for (const [key, entryValue] of entries) {
    if (key.length === 0 || key.length > 80) {
      throw new TemplateValidationError(`${path} keys must be 1-80 characters`);
    }
    if (typeof entryValue !== "string") throw new TemplateValidationError(`${path}.${key} must be a string`);
    if (entryValue.length > 1000) throw new TemplateValidationError(`${path}.${key} exceeds 1000 characters`);
  }
  return value as Record<string, string>;
}

/** Validate an already-parsed value and return it as a Template. Throws TemplateValidationError. */
export function validateTemplate(value: unknown): Template {
  if (!isRecord(value)) throw new TemplateValidationError("Template must be a JSON object");
  assertNoDangerousKeys(value);
  checkKeys(value, ["id", "name", "category", "description", "blocks", "placeholderData"], "$");

  stringField(value.id, "$.id", { max: 120, required: true });
  stringField(value.name, "$.name", { max: 160, required: true });
  if (typeof value.category !== "string" || !CATEGORY_VALUES.includes(value.category as TemplateCategory)) {
    throw new TemplateValidationError(`$.category must be one of: ${CATEGORY_VALUES.join(", ")}`);
  }
  stringField(value.description, "$.description", { max: 2000, required: true });
  if (!Array.isArray(value.blocks)) throw new TemplateValidationError("$.blocks must be an array");
  if (value.blocks.length === 0) throw new TemplateValidationError("$.blocks must contain at least 1 block");
  if (value.blocks.length > 200) throw new TemplateValidationError("$.blocks has too many blocks (max 200)");
  value.blocks.forEach((item, index) => validateBlock(item, `$.blocks[${index}]`));
  validatePlaceholderData(value.placeholderData, "$.placeholderData");
  return value as unknown as Template;
}

/** Strictly parse and validate a template JSON string. */
export function importTemplate(json: string): Template {
  if (typeof json !== "string") throw new TemplateValidationError("Template JSON must be a string");
  if (json.length > MAX_TEMPLATE_JSON_CHARS) {
    throw new TemplateValidationError(`Template JSON exceeds ${MAX_TEMPLATE_BYTES} bytes`);
  }
  const byteLength = new TextEncoder().encode(json).length;
  if (byteLength > MAX_TEMPLATE_BYTES) {
    throw new TemplateValidationError(`Template JSON exceeds ${MAX_TEMPLATE_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    throw new TemplateValidationError(`Invalid template JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  return validateTemplate(parsed);
}
