import type { GenParams } from "./types";

export function resolveSeed(params: GenParams): number {
  return typeof params.seed === "number" && Number.isFinite(params.seed) ? params.seed : 0;
}

export function resolveWidth(params: GenParams, fallback = 384): number {
  const w = typeof params.width === "number" && Number.isFinite(params.width) ? params.width : fallback;
  return Math.max(120, Math.min(1024, Math.round(w)));
}

export function resolveHeight(params: GenParams, derived: number): number {
  const h = typeof params.height === "number" && Number.isFinite(params.height) && params.height > 0 ? params.height : derived;
  return Math.max(80, Math.min(2048, Math.round(h)));
}

export function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Append a subtle seed/generator footer. */
export function withFooter(lines: string[], kind: string, seed: number): string {
  return [...lines, "", `${kind} · seed ${seed}`].join("\n");
}

export function svgFooter(kind: string, seed: number, extra?: string): string {
  return extra ? `${extra} · ${kind} · seed ${seed}` : `${kind} · seed ${seed}`;
}
