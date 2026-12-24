# Template development

Templates are small JSON documents describing a vertical stack of composition blocks. The built-in
library lives in `packages/templates/src/templates.ts`; users can create custom templates in Studio
or import/export them from the Templates tab.

## Schema

```json
{
  "id": "my-template",
  "name": "Field note",
  "category": "personal",
  "description": "A small note with a QR link",
  "blocks": [
    { "type": "heading", "text": "Field note", "level": 1 },
    { "type": "paragraph", "text": "Date: ______" },
    { "type": "divider" },
    { "type": "checklist", "items": [{ "text": "Observed", "checked": false }] },
    { "type": "qr", "content": "https://example.com", "label": "More info" }
  ],
  "placeholderData": { "title": "Field note" }
}
```

- `id`: unique string (required)
- `name`: 1–200 characters (required)
- `category`: `productivity | developer | personal | business | creative`
- `description`: short text
- `blocks`: 1+ blocks (max 200)
- `placeholderData` (optional): record of up to 100 string values (useful for custom tooling; the
  composer currently edits block fields directly)

## Block reference

| Type | Required | Optional fields |
|---|---|---|
| `heading` | `text` | `level` 1–3 |
| `paragraph` | `text` | `align`: left/center/right |
| `markdown` | `text` | — |
| `image` | — | `src` (≤ 2048 chars), `alt`, `width`, `caption` |
| `pdf_excerpt` | `text` | `title`, `page` |
| `table` | `columns` (1+), `rows` | `caption` |
| `chart` | `values` (1+ numbers) | `title`, `unit` |
| `qr` | `content` | `label` |
| `barcode` | `content` (Code 128B, printable ASCII) | `format`, `label` |
| `equation` | `expression` | `label` |
| `code` | `text` | `language` |
| `terminal` | `text` | `prompt` |
| `divider` | — | `style`: solid/dashed/dotted |
| `checkbox` | `label` | `checked` |
| `checklist` | `items: [{text, checked}]` | `title` |
| `signature` | `label` | `name` |
| `freehand` | — | `strokes: [{x,y}[]]`, `label` |
| `datetime` | `label` | `format`, `value` |
| `html` | `html` | — |
| `spacer` | `height` (0–500 px) | — |

Unknown fields are rejected. That strictness protects the renderer and makes malformed imports fail
with a precise message. The web Canvas renderer additionally tolerates legacy/extra fields from older
compositions, but anything saved as a template or imported via `importTemplate` must satisfy the
schema above.

### Where templates render

- **Web Studio / Templates:** Canvas typography with the selected font family, size, line height and
  margin. Images with a `src` (data URL or same-origin URL) are drawn through the Canvas pipeline.
  SVG files ingested into Studio are stored as image blocks with an SVG data URL.
- **`@openprint/documents` pure renderer:** the embedded 8×8 bitmap font renders every text/code block,
  QR/Code128 blocks and placeholders for images without a rasterized `bitmap`; used in tests and
  headless code.
- **Rust `printer-core`:** font8x8 bitmap rendering, resvg for SVG, the same block field names. Some
  web-only fields (e.g. inline image `src` data URLs) are not rendered by the CLI renderer; the CLI
  prints files directly instead.

### Images in templates

The template format deliberately limits `src` to 2048 characters and the whole document to 256 KB so
templates stay portable and safe to import. Inline data URLs are therefore too large. If you save a
Studio composition containing embedded images as a template, OpenPrint replaces those images with a
placeholder and reminds you to use **Export JSON** (composition format) if you need embedded images.

To ship a template with an image, host the image at a small URL or use the native CLI to print the
image file alongside the template.

## Categories and built-ins

The library contains 40 templates:

- **Productivity:** daily agenda, to-do, weekly goals, Pomodoro tracker, habit tracker, meeting notes,
  shopping list, journal prompts.
- **Developer:** git commit summary, deployment report, server status, build results, API response,
  error report, system diagnostics, network information.
- **Personal:** birthday message, notes, reminders, quote card, photo strip, travel itinerary,
  boarding-pass-inspired specimen.
- **Business:** receipt sample, inventory label, asset label, order summary, QR payment label, product
  label, shipping reference, equipment tag.
- **Creative:** mini newspaper sample, zine, poetry strip, generative art prompt, botanical
  illustration, vintage technical diagram, museum object label, trading card, mini comic.

Items that could be mistaken for authentic records are labeled SAMPLE / SPECIMEN.

## Creating, editing, importing

1. **Studio:** compose blocks, then **Template** in the toolbar. The template is validated with
   `exportTemplate` and saved to IndexedDB (`templates` store).
2. **Templates tab:** duplicate a built-in template to customise it, or use **Edit in Studio** and
   save under a new name.
3. **Import:** strict validation caps input at 256 KB, rejects unknown block types/fields, caps
   string lengths/items/rows, and rejects `__proto__`, `constructor`, `prototype` keys recursively.
   Imported templates are stored as custom templates (a new id is assigned if the id already exists).
4. **Export:** downloads `*.template.json` with the validated JSON. Share it or keep it in version
   control under `fixtures/`.

## Adding a built-in template

Add an entry to `TEMPLATES` in `packages/templates/src/templates.ts` using the exported `block()`
helper. Keep fields within the schema limits, avoid fabricated real-world brands/records, mark
fictional samples, then run:

```bash
pnpm --filter @openprint/templates test
pnpm --filter @openprint/templates typecheck
```

A duplicate id or schema violation should fail the package tests.
