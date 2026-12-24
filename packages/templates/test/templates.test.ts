import { describe, expect, it } from "vitest";
import {
  BLOCK_TYPES,
  TEMPLATES,
  TEMPLATE_CATEGORIES,
  TemplateValidationError,
  block,
  createTemplate,
  duplicateTemplate,
  exportTemplate,
  getTemplate,
  importTemplate,
  listTemplates,
  renderTemplateText,
  searchTemplates,
  type Template,
} from "../src";

const INITIAL: Template[] = JSON.parse(JSON.stringify(TEMPLATES)) as Template[];

describe("template catalog", () => {
  it("ships at least 30 templates across all five categories", () => {
    expect(INITIAL.length).toBeGreaterThanOrEqual(30);
    for (const category of TEMPLATE_CATEGORIES) {
      const inCategory = INITIAL.filter((template) => template.category === category);
      expect(inCategory.length, `category ${category}`).toBeGreaterThan(0);
    }
    const categories = new Set(INITIAL.map((template) => template.category));
    expect(categories.size).toBe(5);
  });

  it("has unique ids, meaningful metadata, and at least one valid block each", () => {
    const ids = INITIAL.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of INITIAL) {
      expect(template.name.trim().length).toBeGreaterThan(0);
      expect(template.description.trim().length).toBeGreaterThan(0);
      expect(template.blocks.length).toBeGreaterThanOrEqual(1);
      for (const blockItem of template.blocks) {
        expect(BLOCK_TYPES).toContain(blockItem.type);
      }
      if (template.placeholderData) {
        for (const value of Object.values(template.placeholderData)) {
          expect(typeof value).toBe("string");
        }
      }
    }
  });

  it("covers every supported block type", () => {
    const used = new Set(INITIAL.flatMap((template) => template.blocks.map((item) => item.type)));
    for (const type of BLOCK_TYPES) {
      expect(used.has(type), `block type ${type} is used by at least one template`).toBe(true);
    }
  });

  it("labels sample and fictional templates clearly", () => {
    const receipt = getTemplate("receipt");
    expect(receipt).toBeDefined();
    expect(JSON.stringify(receipt?.blocks)).toContain("FICTIONAL");
    const boarding = getTemplate("boarding-pass-card");
    expect(JSON.stringify(boarding?.blocks)).toContain("SPECIMEN");
    expect(JSON.stringify(boarding?.blocks)).toContain("NOT VALID FOR TRAVEL");
    const newspaper = getTemplate("mini-newspaper");
    expect(JSON.stringify(newspaper?.blocks)).toContain("SAMPLE");
    const shipping = getTemplate("shipping-reference");
    expect(JSON.stringify(shipping?.blocks)).toContain("SAMPLE");
    const qrLabel = getTemplate("qr-payment-label");
    expect(JSON.stringify(qrLabel?.blocks)).toContain("SAMPLE");
  });
});

describe("list/get/search", () => {
  it("lists all templates or a category subset", () => {
    expect(listTemplates().length).toBe(TEMPLATES.length);
    for (const category of TEMPLATE_CATEGORIES) {
      const listed = listTemplates(category);
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.every((template) => template.category === category)).toBe(true);
    }
  });

  it("gets templates by id", () => {
    const found = getTemplate("receipt");
    expect(found?.id).toBe("receipt");
    expect(found?.category).toBe("business");
    expect(getTemplate("missing-template-id")).toBeUndefined();
  });

  it("searches names, descriptions, and block text case-insensitively", () => {
    const receiptHits = searchTemplates("RECEIPT");
    expect(receiptHits.some((template) => template.id === "receipt")).toBe(true);
    expect(receiptHits.some((template) => template.id === "to-do-list")).toBe(false);
    const devHits = searchTemplates("developer");
    expect(devHits.length).toBeGreaterThanOrEqual(8);
    expect(devHits.every((template) => template.category === "developer")).toBe(true);
    expect(searchTemplates("zzzz-no-such-template")).toEqual([]);
    expect(searchTemplates("   ").length).toBe(TEMPLATES.length);
    expect(searchTemplates("thermal").length).toBeGreaterThan(0);
  });
});

describe("JSON import/export", () => {
  it("round-trips every initial template", () => {
    for (const template of INITIAL) {
      const exported = exportTemplate(template);
      expect(typeof exported).toBe("string");
      const imported = importTemplate(exported);
      expect(imported).toEqual(template);
    }
  });

  it("rejects unknown block types", () => {
    const bad = {
      id: "bad-template",
      name: "Bad Template",
      category: "creative",
      description: "Has an unknown block.",
      blocks: [{ type: "hologram", text: "hello" }],
    };
    expect(() => importTemplate(JSON.stringify(bad))).toThrow(TemplateValidationError);
    expect(() => importTemplate(JSON.stringify(bad))).toThrow(/unknown block type/i);
  });

  it("rejects oversized input over 256 KB", () => {
    const oversized = JSON.stringify({
      id: "big",
      name: "Big Template",
      category: "creative",
      description: "x".repeat(300 * 1024),
      blocks: [{ type: "paragraph", text: "hi" }],
    });
    expect(oversized.length).toBeGreaterThan(256 * 1024);
    expect(() => importTemplate(oversized)).toThrow(/256|bytes/i);
  });

  it("rejects prototype pollution keys at top level and nested", () => {
    const topLevel =
      '{"id":"polluted","name":"Polluted","category":"creative","description":"d","blocks":[{"type":"paragraph","text":"hi"}],"__proto__":{"polluted":true}}';
    expect(() => importTemplate(topLevel)).toThrow(/Disallowed key "__proto__"/);
    const nested =
      '{"id":"polluted","name":"Polluted","category":"creative","description":"d","blocks":[{"type":"paragraph","text":"hi","__proto__":{"polluted":true}}]}';
    expect(() => importTemplate(nested)).toThrow(/Disallowed key "__proto__"/);
    const viaConstructor =
      '{"id":"polluted","name":"Polluted","category":"creative","description":"d","blocks":[{"type":"paragraph","text":"hi","constructor":{"prototype":{"polluted":true}}}]}';
    expect(() => importTemplate(viaConstructor)).toThrow(TemplateValidationError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("rejects malformed JSON and invalid shapes", () => {
    expect(() => importTemplate("{not json")).toThrow(TemplateValidationError);
    const missingText = JSON.stringify({
      id: "x",
      name: "X",
      category: "creative",
      description: "d",
      blocks: [{ type: "heading" }],
    });
    expect(() => importTemplate(missingText)).toThrow(/required/i);
    const badCategory = JSON.stringify({
      id: "x",
      name: "X",
      category: "engineering",
      description: "d",
      blocks: [{ type: "paragraph", text: "hi" }],
    });
    expect(() => importTemplate(badCategory)).toThrow(/category/i);
    const emptyBlocks = JSON.stringify({
      id: "x",
      name: "X",
      category: "creative",
      description: "d",
      blocks: [],
    });
    expect(() => importTemplate(emptyBlocks)).toThrow(/at least 1 block/i);
    const wrongRow = JSON.stringify({
      id: "x",
      name: "X",
      category: "creative",
      description: "d",
      blocks: [{ type: "table", columns: ["a", "b"], rows: [["only-one"]] }],
    });
    expect(() => importTemplate(wrongRow)).toThrow(/2 cells/i);
    const longString = JSON.stringify({
      id: "x",
      name: "X",
      category: "creative",
      description: "d",
      blocks: [{ type: "paragraph", text: "y".repeat(30000) }],
    });
    expect(() => importTemplate(longString)).toThrow(/exceeds/i);
    const unknownKey = JSON.stringify({
      id: "x",
      name: "X",
      category: "creative",
      description: "d",
      blocks: [{ type: "paragraph", text: "hi", extra: true }],
    });
    expect(() => importTemplate(unknownKey)).toThrow(/unknown field/i);
  });
});

describe("create / duplicate", () => {
  it("creates a template, validates it, and registers it", () => {
    const created = createTemplate({
      name: "Unit Test Custom Card",
      category: "creative",
      description: "A template created during tests.",
      blocks: [block("heading", { text: "Hello", level: 2 }), { type: "paragraph", text: "World" }],
      placeholderData: { name: "Ada" },
    });
    expect(created.id).toBe("unit-test-custom-card");
    expect(getTemplate(created.id)).toEqual(created);
    expect(listTemplates("creative")).toContainEqual(created);
    expect(renderTemplateText(created)).toContain("Hello");

    const second = createTemplate({
      name: "Unit Test Custom Card",
      category: "creative",
      blocks: [{ type: "paragraph", text: "Duplicate name, new id." }],
    });
    expect(second.id).not.toBe(created.id);
    expect(second.id).toBe("unit-test-custom-card-2");
    expect(second.description.length).toBeGreaterThan(0);
    expect(getTemplate(second.id)?.id).toBe(second.id);
  });

  it("rejects invalid create input and duplicate explicit ids", () => {
    expect(() =>
      createTemplate({
        name: "Bad Blocks",
        category: "creative",
        blocks: [{ type: "paragraph", text: "ok" }, { type: "unknown-block" as never, text: "no" }],
      }),
    ).toThrow(TemplateValidationError);
    expect(() =>
      createTemplate({
        name: "   ",
        category: "creative",
        blocks: [{ type: "paragraph", text: "x" }],
      }),
    ).toThrow(/name/i);
    expect(() =>
      createTemplate({
        id: "receipt",
        name: "Receipt Clone",
        category: "business",
        blocks: [{ type: "paragraph", text: "x" }],
      }),
    ).toThrow(/already exists/i);
  });

  it("duplicates a template with a unique id and deep-cloned blocks", () => {
    const original = getTemplate("quote-card")!;
    const copy = duplicateTemplate("quote-card", "My Quote Card");
    expect(copy.id).not.toBe(original.id);
    expect(copy.id.startsWith("quote-card-copy")).toBe(true);
    expect(copy.name).toBe("My Quote Card");
    expect(copy.blocks).toEqual(original.blocks);
    expect(copy.blocks).not.toBe(original.blocks);
    expect(copy.blocks[0]).not.toBe(original.blocks[0]);
    expect(getTemplate(original.id)?.name).toBe(original.name);
    expect(getTemplate(copy.id)).toEqual(copy);

    const defaultNamed = duplicateTemplate("quote-card");
    expect(defaultNamed.name).toBe("Quote Card (copy)");
    expect(defaultNamed.id).not.toBe(copy.id);

    copy.blocks[0] = { type: "paragraph", text: "mutated copy" };
    expect(original.blocks[0]).not.toEqual(copy.blocks[0]);
    expect(() => duplicateTemplate("does-not-exist")).toThrow(/not found/i);
  });

  it("supports the block helper", () => {
    expect(block("heading", { text: "Hi", level: 2 })).toEqual({ type: "heading", text: "Hi", level: 2 });
    expect(block("spacer", { height: 8 })).toEqual({ type: "spacer", height: 8 });
    expect(block("qr", { content: "abc" })).toEqual({ type: "qr", content: "abc" });
  });
});

describe("renderTemplateText", () => {
  it("produces non-empty plain text for every initial template", () => {
    for (const template of INITIAL) {
      const text = renderTemplateText(template);
      expect(typeof text).toBe("string");
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).toContain(template.name);
    }
  });

  it("renders representative block content", () => {
    const receiptText = renderTemplateText(getTemplate("receipt")!);
    expect(receiptText).toContain("FICTIONAL RECEIPT");
    expect(receiptText).toContain("Printer Paper A6");
    expect(receiptText).toContain("[Barcode]");

    const agendaText = renderTemplateText(getTemplate("daily-agenda")!);
    expect(agendaText).toContain("Time | Focus | Notes");
    expect(agendaText).toContain("[ ] Pick three priorities");

    const cardText = renderTemplateText(getTemplate("boarding-pass-card")!);
    expect(cardText).toContain("SPECIMEN — NOT VALID FOR TRAVEL");
    expect(cardText).toContain("[QR] SPECIMEN-OP-482");

    const zineText = renderTemplateText(getTemplate("zine")!);
    expect(zineText).toContain("Cut here");
    expect(zineText).toContain("[Freehand drawing");

    const chartText = renderTemplateText(getTemplate("weekly-goals")!);
    expect(chartText).toContain("Chart: Daily focus minutes");
  });
});
