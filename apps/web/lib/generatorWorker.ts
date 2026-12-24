import type { GenOutput, GenParams } from "@openprint/generators";

const WORKER_SOURCE = `
// Isolated custom generator runtime: no DOM, no network, no imports.
self.fetch = function () { return Promise.reject(new Error("Network access is disabled in the generator sandbox")); };
self.XMLHttpRequest = undefined;
self.WebSocket = undefined;
self.importScripts = function () { throw new Error("importScripts is disabled in the generator sandbox"); };
self.onmessage = function (event) {
  const code = event.data && event.data.code;
  const params = event.data && event.data.params;
  try {
    if (typeof code !== "string") throw new Error("Generator code must be a string");
    const transformed = code
      .replace(/export\\s+default\\s+/, "const __generate = ")
      .replace(/module\\.exports\\s*=\\s*/, "const __generate = ");
    const factory = new Function("params", '"use strict";\\n' + transformed + '\\n; return typeof __generate === "function" ? __generate : (typeof generate === "function" ? generate : null);');
    const fn = factory(params);
    if (typeof fn !== "function") throw new Error("Generator must define: export default function generate({ width, seed }) { ... }");
    const output = fn(params);
    if (!output || typeof output !== "object") throw new Error("Generator must return { type: 'text' | 'svg' | 'blocks', ... }");
    self.postMessage({ ok: true, output: output });
  } catch (error) {
    self.postMessage({ ok: false, error: error && error.message ? String(error.message) : String(error) });
  }
};
`;

export const CUSTOM_GENERATOR_EXAMPLE = `export default function generate({ width, seed, complexity = 3 }) {
  const rows = [
    "TRANSMISSION RECEIVED",
    "",
    "Seed:        " + seed,
    "Width:       " + width + " px",
    "Complexity:  " + complexity,
    "Status:      OPERATIONAL",
    "Time:        " + new Date().toISOString().replace("T", " ").slice(0, 19),
    "",
    "This receipt was produced by a custom",
    "OpenPrint generator running in a browser",
    "Web Worker with no DOM or network access."
  ];
  return { type: "text", content: rows.join("\\n") };
}`;

function validateOutput(value: unknown): GenOutput {
  if (!value || typeof value !== "object") throw new Error("Generator returned an invalid value");
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (type === "text" || type === "svg") {
    if (typeof record.content !== "string") throw new Error(`Generator output with type "${type}" needs string content`);
    if (record.content.length > 256_000) throw new Error("Generator output is too large (256 KB limit)");
    return { type, content: record.content };
  }
  if (type === "blocks") {
    if (!Array.isArray(record.blocks)) throw new Error('Generator output with type "blocks" needs a blocks array');
    const json = JSON.stringify(record.blocks);
    if (json.length > 512_000) throw new Error("Generator blocks are too large (512 KB limit)");
    return { type: "blocks", blocks: record.blocks as Array<{ type: string; [key: string]: unknown }> };
  }
  throw new Error('Generator output type must be "text", "svg" or "blocks"');
}

export interface CustomGeneratorResult {
  output: GenOutput;
  elapsedMs: number;
}

/**
 * Run a user-supplied generator inside a dedicated Web Worker with a wall-clock timeout.
 * Limits: 1500 ms CPU/wall time (worker terminated on timeout), output caps in validateOutput.
 * Byte-level memory limits are not enforceable in browsers; the worker is terminated after
 * returning so state cannot leak between runs.
 */
export function runCustomGenerator(code: string, params: GenParams, options: { timeoutMs?: number } = {}): Promise<CustomGeneratorResult> {
  const timeoutMs = Math.min(5000, Math.max(100, options.timeoutMs ?? 1500));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const blob = new Blob([WORKER_SOURCE], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Generator timed out after ${timeoutMs} ms and was terminated`)));
    }, timeoutMs);
    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || "Generator worker crashed")));
    };
    worker.onmessage = (event) => {
      const data = event.data as { ok?: boolean; output?: unknown; error?: string };
      if (!data || !data.ok) {
        finish(() => reject(new Error(data?.error || "Generator failed")));
        return;
      }
      try {
        const output = validateOutput(data.output);
        finish(() => resolve({ output, elapsedMs: Math.round(performance.now() - started) }));
      } catch (error) {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      }
    };
    worker.postMessage({ code, params });
  });
}
