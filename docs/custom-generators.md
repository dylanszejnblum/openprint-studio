# Custom generators

Playground ships 28 built-in seeded generators and lets you write your own JavaScript generator
directly in the browser. A custom generator is a function that receives parameters and returns text,
SVG or composition blocks; OpenPrint renders the result to the same 1-bit raster as any other content.

## API

```javascript
export default function generate({ width, seed, complexity, density, style, height, count }) {
  return {
    type: "text",
    content: `Transmission received.

Seed: ${seed}
Width: ${width} px
Status: Operational
Time: ${new Date().toISOString().replace("T", " ").slice(0, 19)}`,
  };
}
```

### Parameters

| Name | Type | Default | Meaning |
|---|---|---|---|
| `width` | number | printer width (384) | Raster width in pixels |
| `height` | number | 256–800 control | Suggested height for graphics |
| `seed` | number | integer | Seed chosen in the UI / continuous mode |
| `complexity` | number | 1–10 (5) | Detail level |
| `density` | number | 1–10 (5) | Ink/detail density hint |
| `style` | string | `classic` | Style hint (`classic`, `bold`, `minimal`) |
| `count` | number | variations | Requested variations (browser composes variations across seeds) |

### Return values

| Type | Shape | Notes |
|---|---|---|
| text | `{ type: "text", content: "..." }` | Rendered as monospaced paragraph text, thresholded |
| svg | `{ type: "svg", content: "<svg …>…</svg>" }` | Self-contained SVG, no scripts/external references; rasterized to grayscale then thresholded |
| blocks | `{ type: "blocks", blocks: [ … ] }` | Composition blocks (same schema as templates; at least `type` is required) |

Output limits: 256 KB for text/SVG, 512 KB JSON for blocks. Anything else is rejected.

### Errors and limits

- The generator runs in a dedicated **Web Worker** created from a Blob. It gets no DOM (`document`,
  `window`) and no network: `fetch` rejects, `XMLHttpRequest`/`WebSocket` are removed and
  `importScripts` throws.
- Wall-clock limit: **1500 ms** by default (input capped at 5 s). On timeout the worker is terminated
  and the promise rejects with a clear message.
- No imports: bundle helper code inline. `export default function generate(params) { ... }` is
  transformed to a local binding; a plain `function generate(params) { ... }` also works.
- Byte-level memory limits cannot be enforced reliably in a browser worker. The worker is terminated
  after each run so state cannot leak; output-size caps bound what comes back. Treat custom code as
  your own code, not as a hostile-code sandbox for third parties.
- Determinism is your responsibility: use the supplied `seed` instead of `Math.random()`.
- The same function is rendered once per variation with `seed + index` when variations > 1.

## Examples

### Deterministic ASCII pattern

```javascript
export default function generate({ width, seed, height = 256 }) {
  const cols = Math.floor(width / 8);
  const rows = Math.floor(height / 16);
  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < cols; x++) {
      const v = Math.sin((x + seed) * 0.31) + Math.cos((y + seed) * 0.47);
      line += v > 0.6 ? "#" : v < -0.6 ? "." : " ";
    }
    lines.push(line);
  }
  return { type: "text", content: lines.join("\n") };
}
```

### SVG badge

```javascript
export default function generate({ seed, style }) {
  const ink = style === "minimal" ? 1.5 : 3;
  const dots = Array.from({ length: 18 }, (_, i) => {
    const n = (seed * (i + 3)) % 97;
    return `<circle cx="${24 + (i % 9) * 38}" cy="${40 + Math.floor(i / 9) * 44}" r="${4 + (n % 9)}" fill="#000"/>`;
  }).join("");
  return {
    type: "svg",
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="150" viewBox="0 0 384 150">
      <rect width="384" height="150" fill="#fff"/>
      <rect x="${ink}" y="${ink}" width="${384 - 2 * ink}" height="${150 - 2 * ink}" fill="none" stroke="#000" stroke-width="${ink}"/>
      ${dots}
      <text x="192" y="136" text-anchor="middle" font-family="monospace" font-size="12" fill="#000">SEED ${seed}</text>
    </svg>`,
  };
}
```

### Composition blocks

```javascript
export default function generate({ seed, width }) {
  return {
    type: "blocks",
    blocks: [
      { type: "heading", text: `Dispatch #${seed % 1000}`, level: 1, align: "center" },
      { type: "divider" },
      { type: "paragraph", text: "Custom generator output can use any composition block." },
      { type: "qr", content: `https://example.com/dispatch/${seed}` },
      { type: "spacer", height: 12 },
      { type: "checkbox", label: "Packed", checked: true },
    ],
  };
}
```

## Continuous printing

Continuous mode uses the selected built-in generator (or Surprise Me) and re-runs it with incrementing
seeds until a limit is reached. Custom generators are not looped automatically; if you need batch
printing, run variations or print manually, keeping unattended printing an explicit decision. All
continuous sessions require arming, have hard caps (≤ 100 jobs), track estimated paper and show an
Emergency Stop.

## CLI equivalents

The native CLI exposes the same 28 built-in kinds:

```bash
openprint random
openprint random --type maze --seed 42 --emulator
openprint random --type fractal --seed 7 --emulator
```

Custom JavaScript generators are a browser feature; the CLI uses its built-in Rust generators (a
strong sandbox for unattended generation).
