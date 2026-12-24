import type { GenOutput, GenParams } from "./types";
import { clampNum, finiteOr, resolveHeight, resolveSeed, resolveWidth, svgFooter } from "./util";
import { pick, randInt, shuffle } from "./prng";
import { escapeXml, svgDocument } from "./svg";

type Rng = () => number;

export function genPixelArt(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const margin = 24;
  const cols = 16;
  const rows = 16;
  const cell = Math.floor((width - margin * 2) / cols);
  const gx = Math.round((width - cols * cell) / 2);
  const top = 16;
  const height = resolveHeight(params, top + rows * cell + 34);
  const palette = ["#111111", "#333333", "#666666", "#999999"];
  const fillChance = clampNum(finiteOr(params.density, 0.42), 0.05, 0.9);
  let body = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols / 2; c++) {
      if (rng() >= fillChance) continue;
      const fill = pick(rng, palette);
      body += `<rect x="${gx + c * cell}" y="${top + r * cell}" width="${cell}" height="${cell}" fill="${fill}"/>`;
      const mirror = cols - 1 - c;
      if (mirror !== c) {
        body += `<rect x="${gx + mirror * cell}" y="${top + r * cell}" width="${cell}" height="${cell}" fill="${fill}"/>`;
      }
    }
  }
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("pixel-art", seed) }) };
}

export function genMaze(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const cols = clampNum(Math.round(finiteOr(params.complexity, 10)), 5, 16);
  const rows = cols;
  const margin = 18;
  const cell = Math.floor((width - margin * 2) / cols);
  const top = 14;
  const height = resolveHeight(params, top + rows * cell + 32);
  const x0 = Math.round((width - cols * cell) / 2);
  interface Cell {
    visited: boolean;
    walls: number;
  }
  const grid: Cell[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ visited: false, walls: 15 })),
  );
  const dirs = [
    { dr: -1, dc: 0, bit: 1, opposite: 4 },
    { dr: 0, dc: 1, bit: 2, opposite: 8 },
    { dr: 1, dc: 0, bit: 4, opposite: 1 },
    { dr: 0, dc: -1, bit: 8, opposite: 2 },
  ];
  const stack: Array<{ r: number; c: number }> = [{ r: 0, c: 0 }];
  grid[0][0].visited = true;
  while (stack.length > 0) {
    const cur = stack[stack.length - 1];
    const options = dirs.filter((d) => {
      const nr = cur.r + d.dr;
      const nc = cur.c + d.dc;
      return nr >= 0 && nr < rows && nc >= 0 && nc < cols && !grid[nr][nc].visited;
    });
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const dir = pick(rng, options);
    const nr = cur.r + dir.dr;
    const nc = cur.c + dir.dc;
    grid[cur.r][cur.c].walls &= ~dir.bit;
    grid[nr][nc].walls &= ~dir.opposite;
    grid[nr][nc].visited = true;
    stack.push({ r: nr, c: nc });
  }
  let lines = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * cell;
      const y = top + r * cell;
      const walls = grid[r][c].walls;
      if (walls & 1) lines += `M${x} ${y}h${cell}`;
      if (walls & 8) lines += `M${x} ${y}v${cell}`;
      if (r === rows - 1 && walls & 4) lines += `M${x} ${y + cell}h${cell}`;
      if (c === cols - 1 && walls & 2) lines += `M${x + cell} ${y}v${cell}`;
    }
  }
  const startX = x0 + cell / 2;
  const startY = top + cell / 2;
  const endX = x0 + (cols - 0.5) * cell;
  const endY = top + (rows - 0.5) * cell;
  const body =
    `<path d="${lines}" fill="none" stroke="#111111" stroke-width="2" stroke-linecap="round"/>` +
    `<circle cx="${startX}" cy="${startY}" r="${Math.max(2, cell * 0.12)}" fill="#111111"/>` +
    `<circle cx="${endX}" cy="${endY}" r="${Math.max(2, cell * 0.12)}" fill="#111111"/>`;
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("maze", seed) }) };
}

export function genGeometricPattern(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const cols = 8;
  const rows = 8;
  const margin = 20;
  const cell = Math.floor((width - margin * 2) / cols);
  const gx = Math.round((width - cols * cell) / 2);
  const top = 14;
  const height = resolveHeight(params, top + rows * cell + 34);
  let body = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = gx + c * cell;
      const y = top + r * cell;
      const kind = Math.floor(rng() * 4);
      const pad = cell * 0.2;
      if (kind === 0) {
        body += `<circle cx="${x + cell / 2}" cy="${y + cell / 2}" r="${cell * 0.34}" fill="none" stroke="#111111" stroke-width="1.5"/>`;
      } else if (kind === 1) {
        body += `<rect x="${x + pad}" y="${y + pad}" width="${cell - pad * 2}" height="${cell - pad * 2}" fill="none" stroke="#111111" stroke-width="1.5"/>`;
      } else if (kind === 2) {
        body +=
          `<line x1="${x + pad}" y1="${y + cell - pad}" x2="${x + cell - pad}" y2="${y + pad}" stroke="#111111" stroke-width="1.5"/>` +
          `<line x1="${x + pad}" y1="${y + pad}" x2="${x + cell - pad}" y2="${y + cell - pad}" stroke="#111111" stroke-width="1.5"/>`;
      } else {
        body += `<polygon points="${x + cell / 2},${y + pad} ${x + cell - pad},${y + cell - pad} ${x + pad},${y + cell - pad}" fill="none" stroke="#111111" stroke-width="1.5"/>`;
      }
    }
  }
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("geometric-pattern", seed) }) };
}

export function genLandscape(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const sceneH = Math.round(width * 0.58);
  const height = resolveHeight(params, sceneH + 26);
  const horizon = sceneH * 0.78;
  const sunX = Math.round(width * (0.62 + rng() * 0.2));
  const sunY = Math.round(sceneH * (0.2 + rng() * 0.12));
  const sunR = Math.round(width * 0.07);
  const peak1 = Math.round(sceneH * (0.34 + rng() * 0.1));
  const peak2 = Math.round(sceneH * (0.44 + rng() * 0.12));
  const peak3 = Math.round(sceneH * (0.5 + rng() * 0.08));
  const body =
    `<circle cx="${sunX}" cy="${sunY}" r="${sunR}" fill="#eeeeee" stroke="#111111" stroke-width="1.5"/>` +
    `<line x1="12" y1="${horizon}" x2="${width - 12}" y2="${horizon}" stroke="#111111" stroke-width="1.5"/>` +
    `<polygon points="12,${horizon} ${Math.round(width * 0.28)},${peak1} ${Math.round(width * 0.48)},${horizon}" fill="#ffffff" stroke="#111111" stroke-width="1.5"/>` +
    `<polygon points="${Math.round(width * 0.34)},${horizon} ${Math.round(width * 0.58)},${peak2} ${Math.round(width * 0.82)},${horizon}" fill="#f4f4f4" stroke="#111111" stroke-width="1.5"/>` +
    `<polygon points="${Math.round(width * 0.68)},${horizon} ${Math.round(width * 0.84)},${peak3} ${width - 12},${horizon}" fill="#ffffff" stroke="#111111" stroke-width="1.5"/>` +
    `<path d="M${Math.round(width * 0.4)} ${Math.round(sceneH * 0.2)} q8 -6 16 0 q8 -6 16 0" fill="none" stroke="#111111" stroke-width="1.2"/>` +
    `<path d="M${Math.round(width * 0.2)} ${Math.round(sceneH * 0.3)} q6 -5 12 0 q6 -5 12 0" fill="none" stroke="#111111" stroke-width="1.2"/>` +
    `<path d="M${Math.round(width * 0.5)} ${horizon + 8} q10 -4 20 0 q10 4 20 0" fill="none" stroke="#111111" stroke-width="1"/>`;
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("landscape", seed) }) };
}

export function genArchitecture(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const sceneH = Math.round(width * 0.7);
  const height = resolveHeight(params, sceneH + 26);
  const left = Math.round(width * 0.16);
  const right = Math.round(width * 0.84);
  const top = Math.round(sceneH * 0.12);
  const bottom = Math.round(sceneH * 0.9);
  const winCols = randInt(rng, 3, 4);
  const winRows = randInt(rng, 4, 6);
  const gap = 10;
  const winW = Math.floor((right - left - gap * (winCols + 1)) / winCols);
  const winH = Math.floor((bottom - top - gap * (winRows + 1)) / winRows);
  let body =
    `<rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="#ffffff" stroke="#111111" stroke-width="2"/>` +
    `<line x1="${left - 12}" y1="${top}" x2="${right + 12}" y2="${top}" stroke="#111111" stroke-width="2"/>` +
    `<line x1="${left - 8}" y1="${top - 8}" x2="${right + 8}" y2="${top - 8}" stroke="#111111" stroke-width="1.5"/>` +
    `<line x1="16" y1="${bottom}" x2="${width - 16}" y2="${bottom}" stroke="#111111" stroke-width="1.5"/>`;
  for (let r = 0; r < winRows; r++) {
    for (let c = 0; c < winCols; c++) {
      const x = left + gap + c * (winW + gap);
      const y = top + gap + r * (winH + gap);
      const lit = rng() < 0.3;
      body += `<rect x="${x}" y="${y}" width="${winW}" height="${winH}" fill="${lit ? "#dddddd" : "#ffffff"}" stroke="#111111" stroke-width="1"/>`;
    }
  }
  const doorW = 26;
  body += `<rect x="${Math.round(width / 2 - doorW / 2)}" y="${bottom - 38}" width="${doorW}" height="38" fill="#ffffff" stroke="#111111" stroke-width="1.5"/>`;
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("architecture", seed) }) };
}

export function genQr(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const size = 21;
  const margin = 18;
  const module = Math.max(2, Math.floor((width - margin * 2) / (size + 4)));
  const quiet = 2;
  const actual = (size + quiet * 2) * module;
  const left = Math.round((width - actual) / 2) + quiet * module;
  const top = 16 + quiet * module;
  const height = resolveHeight(params, top + size * module + quiet * module + 32);
  const finder = (r: number, c: number, fr: number, fc: number): boolean | null => {
    const rr = r - fr;
    const cc = c - fc;
    if (rr < 0 || rr > 6 || cc < 0 || cc > 6) return null;
    const ring = rr === 0 || rr === 6 || cc === 0 || cc === 6;
    const core = rr >= 2 && rr <= 4 && cc >= 2 && cc <= 4;
    return ring || core;
  };
  let body = "";
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const f1 = finder(r, c, 0, 0);
      const f2 = finder(r, c, 0, size - 7);
      const f3 = finder(r, c, size - 7, 0);
      const dark = f1 ?? f2 ?? f3 ?? rng() < 0.45;
      if (dark) {
        body += `<rect x="${left + c * module}" y="${top + r * module}" width="${module}" height="${module}" fill="#111111"/>`;
      }
    }
  }
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("qr", seed) }) };
}

export function genTechnicalDiagram(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const sceneH = Math.round(width * 0.55);
  const height = resolveHeight(params, sceneH + 26);
  const labels = shuffle(rng, ["INPUT", "BUFFER", "PRINTER", "PAPER", "OUTPUT", "QUEUE"]).slice(0, 4);
  const boxW = Math.round(width * 0.2);
  const boxH = Math.round(sceneH * 0.2);
  const y = Math.round(sceneH * 0.36);
  const xs = [0.08, 0.34, 0.6, 0.86].map((f) => Math.round(width * f - boxW / 2));
  const count = rng() < 0.5 ? 3 : 4;
  let body = "";
  for (let i = 0; i < count; i++) {
    const x = xs[i] + (count === 3 ? Math.round(width * 0.03) : 0);
    body += `<rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="4" fill="#ffffff" stroke="#111111" stroke-width="1.5"/>`;
    body += `<text x="${x + boxW / 2}" y="${y + boxH / 2 + 4}" font-family="monospace" font-size="11" fill="#111111" text-anchor="middle">${escapeXml(labels[i])}</text>`;
    if (i < count - 1) {
      const nx = xs[i + 1] + (count === 3 ? Math.round(width * 0.03) : 0);
      const x1 = x + boxW;
      const x2 = nx;
      const midY = y + boxH / 2;
      body += `<line x1="${x1 + 4}" y1="${midY}" x2="${x2 - 8}" y2="${midY}" stroke="#111111" stroke-width="1.5"/>`;
      body += `<polygon points="${x2 - 8},${midY - 5} ${x2 - 1},${midY} ${x2 - 8},${midY + 5}" fill="#111111"/>`;
    }
  }
  body += `<line x1="${Math.round(width * 0.15)}" y1="${Math.round(sceneH * 0.75)}" x2="${Math.round(width * 0.85)}" y2="${Math.round(sceneH * 0.75)}" stroke="#111111" stroke-width="1" stroke-dasharray="4 4"/>`;
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("technical-diagram", seed) }) };
}

export function genRetroGraphics(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const cols = 16;
  const rows = 10;
  const margin = 20;
  const cell = Math.floor((width - margin * 2) / cols);
  const gx = Math.round((width - cols * cell) / 2);
  const top = 14;
  const height = resolveHeight(params, top + rows * cell + 34);
  const ink = ["#111111", "#444444", "#777777"];
  let body = `<rect x="${gx - 4}" y="${top - 4}" width="${cols * cell + 8}" height="${rows * cell + 8}" fill="#ffffff" stroke="#111111" stroke-width="2"/>`;
  const spriteTop = randInt(rng, 2, 5);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = gx + c * cell;
      const y = top + r * cell;
      let fill = "#ffffff";
      if (r === rows - 1) fill = "#dddddd";
      else if (r === rows - 2 && rng() < 0.5) fill = "#cccccc";
      else if (r >= spriteTop && r < spriteTop + 3 && Math.abs(c - 7.5) < 2.5 && rng() < 0.7) fill = pick(rng, ink);
      else if (rng() < 0.08) fill = "#111111";
      if (fill !== "#ffffff") {
        body += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`;
      }
    }
  }
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("retro-graphics", seed) }) };
}

export function genGenerativeArt(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const sceneH = Math.round(width * 0.72);
  const height = resolveHeight(params, sceneH + 26);
  const count = clampNum(Math.round(finiteOr(params.count, 18)), 4, 48);
  const stroke = ["#111111", "#333333", "#555555"];
  let body = "";
  for (let i = 0; i < count; i++) {
    const kind = Math.floor(rng() * 3);
    const x = Math.round(20 + rng() * (width - 40));
    const y = Math.round(16 + rng() * (sceneH - 32));
    const s = Math.round(10 + rng() * Math.min(width, sceneH) * 0.32);
    const color = pick(rng, stroke);
    if (kind === 0) {
      body += `<circle cx="${x}" cy="${y}" r="${s}" fill="none" stroke="${color}" stroke-width="1.2"/>`;
    } else if (kind === 1) {
      const x2 = Math.round(20 + rng() * (width - 40));
      const y2 = Math.round(16 + rng() * (sceneH - 32));
      body += `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.2"/>`;
    } else {
      body += `<rect x="${x - s / 2}" y="${y - s / 2}" width="${s}" height="${s}" fill="none" stroke="${color}" stroke-width="1.2" transform="rotate(${Math.round(rng() * 90)} ${x} ${y})"/>`;
    }
  }
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("generative-art", seed) }) };
}

export function genCharacter(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = resolveWidth(params);
  const sceneH = Math.round(width * 0.74);
  const height = resolveHeight(params, sceneH + 26);
  const cx = Math.round(width / 2);
  const cy = Math.round(sceneH * 0.4);
  const headR = Math.round(width * 0.16);
  const name = `${pick(rng, ["Pip", "Milo", "Nora", "Juno", "Theo", "Wren", "Otis", "Lena"])} ${pick(rng, ["the Printer", "of Paper", "the Quiet", "of Margins", "the Curious"])}`;
  let body = "";
  body += `<line x1="16" y1="${Math.round(sceneH * 0.88)}" x2="${width - 16}" y2="${Math.round(sceneH * 0.88)}" stroke="#111111" stroke-width="1"/>`;
  body += `<path d="M${cx - headR * 1.5} ${Math.round(sceneH * 0.88)} q${headR * 0.4} -${headR * 1.1} ${headR * 1.5} -${headR * 1.1} q${headR * 1.1} 0 ${headR * 1.5} ${headR * 1.1} z" fill="#ffffff" stroke="#111111" stroke-width="2"/>`;
  body += `<circle cx="${cx}" cy="${cy}" r="${headR}" fill="#ffffff" stroke="#111111" stroke-width="2"/>`;
  const eyeY = cy - Math.round(headR * 0.12);
  const eyeDx = Math.round(headR * 0.4);
  body += `<circle cx="${cx - eyeDx}" cy="${eyeY}" r="${Math.max(2, headR * 0.09)}" fill="#111111"/>`;
  body += `<circle cx="${cx + eyeDx}" cy="${eyeY}" r="${Math.max(2, headR * 0.09)}" fill="#111111"/>`;
  body += `<path d="M${cx - Math.round(headR * 0.3)} ${cy + Math.round(headR * 0.32)} q${Math.round(headR * 0.3)} ${Math.round(headR * 0.28)} ${Math.round(headR * 0.6)} 0" fill="none" stroke="#111111" stroke-width="2" stroke-linecap="round"/>`;
  if (rng() < 0.5) {
    body += `<rect x="${cx - headR * 0.78}" y="${eyeY - Math.round(headR * 0.24)}" width="${Math.round(headR * 0.6)}" height="${Math.round(headR * 0.48)}" rx="4" fill="none" stroke="#111111" stroke-width="1.5"/>`;
    body += `<rect x="${cx + headR * 0.18}" y="${eyeY - Math.round(headR * 0.24)}" width="${Math.round(headR * 0.6)}" height="${Math.round(headR * 0.48)}" rx="4" fill="none" stroke="#111111" stroke-width="1.5"/>`;
    body += `<line x1="${cx - headR * 0.18}" y1="${eyeY}" x2="${cx + headR * 0.18}" y2="${eyeY}" stroke="#111111" stroke-width="1.5"/>`;
  } else {
    body += `<path d="M${cx - headR} ${cy - headR * 0.3} q${headR} -${headR * 1.2} ${headR * 2} 0" fill="none" stroke="#111111" stroke-width="2"/>`;
  }
  body += `<text x="${cx}" y="${Math.round(sceneH * 0.96)}" font-family="monospace" font-size="12" fill="#111111" text-anchor="middle">${escapeXml(name)}</text>`;
  return { type: "svg", content: svgDocument({ width, height, body, footer: svgFooter("character", seed, name) }) };
}

export const ART_GENERATOR_IDS = [
  "pixel-art",
  "maze",
  "geometric-pattern",
  "landscape",
  "architecture",
  "qr",
  "technical-diagram",
  "retro-graphics",
  "generative-art",
  "character",
] as const;

export type ArtGeneratorId = (typeof ART_GENERATOR_IDS)[number];
