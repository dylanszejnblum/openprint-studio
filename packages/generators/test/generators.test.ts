import { describe, expect, it } from "vitest";
import { GENERATORS, generate, hashSeed, seededRandom, surprise, wrapText } from "../src";

const REQUIRED_KINDS = [
  "quote",
  "fortune",
  "ascii-art",
  "pixel-art",
  "maze",
  "sudoku",
  "geometric-pattern",
  "fractal",
  "mandelbrot",
  "cellular-automata",
  "game-of-life",
  "landscape",
  "architecture",
  "formula",
  "qr",
  "receipt",
  "poem",
  "journal-prompt",
  "daily-challenge",
  "headline",
  "technical-diagram",
  "system-log",
  "terminal-output",
  "retro-graphics",
  "boarding-pass",
  "generative-art",
  "character",
  "crossword",
];

describe("PRNG helpers", () => {
  it("seededRandom is deterministic and stays in [0, 1)", () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const c = seededRandom(43);
    const seqA = Array.from({ length: 20 }, () => a());
    const seqB = Array.from({ length: 20 }, () => b());
    const seqC = Array.from({ length: 20 }, () => c());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("hashSeed is deterministic and distinguishes inputs", () => {
    expect(hashSeed("hello")).toBe(hashSeed("hello"));
    expect(hashSeed(123)).toBe(hashSeed(123));
    expect(hashSeed("a")).not.toBe(hashSeed("b"));
    expect(hashSeed(1)).not.toBe(hashSeed(2));
    expect(Number.isInteger(hashSeed("x"))).toBe(true);
    expect(hashSeed("x")).toBeGreaterThanOrEqual(0);
  });

  it("wrapText keeps lines within the requested width", () => {
    const wrapped = wrapText("one two three four five six seven eight nine ten eleven twelve", 20);
    for (const line of wrapped.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(20);
    }
  });
});

describe("generator registry", () => {
  it("declares unique metadata and implements all required kinds", () => {
    expect(GENERATORS.length).toBeGreaterThanOrEqual(REQUIRED_KINDS.length);
    const ids = GENERATORS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const kind of REQUIRED_KINDS) {
      expect(ids).toContain(kind);
    }
    const categories = new Set(["creative", "text", "art", "puzzle", "technical"]);
    const outputs = new Set(["text", "svg", "blocks", "mixed"]);
    for (const meta of GENERATORS) {
      expect(meta.name.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(categories.has(meta.category)).toBe(true);
      expect(outputs.has(meta.outputs)).toBe(true);
    }
  });

  it("rejects unknown generator kinds", () => {
    expect(() => generate("not-a-kind", { seed: 1 })).toThrow(/unknown generator/i);
  });
});

describe("determinism", () => {
  it("same kind, seed and params yield identical output", () => {
    for (const meta of GENERATORS) {
      const first = generate(meta.id, { seed: 1234 });
      const second = generate(meta.id, { seed: 1234 });
      expect(first).toEqual(second);
    }
  });

  it("different seeds produce different output for every kind", () => {
    for (const meta of GENERATORS) {
      const a = generate(meta.id, { seed: 1 });
      const b = generate(meta.id, { seed: 2 });
      expect(a).not.toEqual(b);
    }
  });

  it("at least 20 kinds produce non-empty output", () => {
    let nonEmpty = 0;
    for (const meta of GENERATORS) {
      const out = generate(meta.id, { seed: 99 });
      if (out.type === "blocks") {
        if (out.blocks.length > 0) nonEmpty++;
      } else if (out.content.length > 0) {
        nonEmpty++;
      }
    }
    expect(nonEmpty).toBeGreaterThanOrEqual(20);
  });

  it("uses default width 384 and derived height for SVG output", () => {
    for (const meta of GENERATORS.filter((g) => g.outputs === "svg")) {
      const out = generate(meta.id, { seed: 5 });
      expect(out.type).toBe("svg");
      if (out.type !== "svg") continue;
      expect(out.content.startsWith("<svg")).toBe(true);
      expect(out.content).toContain('width="384"');
      const heightMatch = out.content.match(/height="(\d+)"/);
      expect(heightMatch).not.toBeNull();
      expect(Number(heightMatch?.[1])).toBeGreaterThan(80);
    }
  });
});

describe("text outputs", () => {
  it("are printable lines under 42 characters", () => {
    for (const meta of GENERATORS.filter((g) => g.outputs === "text")) {
      const out = generate(meta.id, { seed: 77 });
      expect(out.type).toBe("text");
      if (out.type !== "text") continue;
      for (const line of out.content.split("\n")) {
        expect(line.length, `${meta.id}: "${line}"`).toBeLessThanOrEqual(42);
      }
      expect(out.content).toContain("seed 77");
    }
  });

  it("marks fictional generators clearly", () => {
    const fictional = GENERATORS.filter((g) => g.fictional);
    expect(fictional.length).toBeGreaterThanOrEqual(5);
    for (const meta of fictional) {
      const out = generate(meta.id, { seed: 3 });
      expect(out.type).toBe("text");
      if (out.type !== "text") continue;
      expect(out.content).toMatch(/FICTIONAL|SIMULATED|SPECIMEN/);
    }
    const receipt = generate("receipt", { seed: 3 });
    expect(receipt.type === "text" && receipt.content).toContain("FICTIONAL RECEIPT");
    const pass = generate("boarding-pass", { seed: 3 });
    expect(pass.type === "text" && pass.content).toContain("SPECIMEN");
    expect(pass.type === "text" && pass.content).toContain("NOT VALID FOR TRAVEL");
    const headline = generate("headline", { seed: 3 });
    expect(headline.type === "text" && headline.content).toContain("FICTIONAL");
    const syslog = generate("system-log", { seed: 3 });
    expect(syslog.type === "text" && syslog.content).toContain("SIMULATED");
    const terminal = generate("terminal-output", { seed: 3 });
    expect(terminal.type === "text" && terminal.content).toContain("SIMULATED");
  });
});

describe("SVG outputs", () => {
  it("are self-contained and carry a subtle footer", () => {
    for (const meta of GENERATORS.filter((g) => g.outputs === "svg")) {
      const out = generate(meta.id, { seed: 404 });
      expect(out.type).toBe("svg");
      if (out.type !== "svg") continue;
      expect(out.content.startsWith("<svg")).toBe(true);
      expect(out.content).toContain('xmlns="http://www.w3.org/2000/svg"');
      expect(out.content).not.toMatch(/<script/i);
      expect(out.content).not.toMatch(/\bhref\s*=/i);
      expect(out.content).not.toMatch(/xlink:href/i);
      expect(out.content).not.toMatch(/javascript:/i);
      expect(out.content).toContain(meta.id);
      expect(out.content).toContain("seed 404");
      expect(out.content).toContain('fill="#ffffff"');
      expect(out.content.trimEnd().endsWith("</svg>")).toBe(true);
    }
  });
});

describe("maze", () => {
  it("is reproducible and seed-sensitive", () => {
    const a = generate("maze", { seed: 8, complexity: 8 });
    const b = generate("maze", { seed: 8, complexity: 8 });
    const c = generate("maze", { seed: 9, complexity: 8 });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a.type).toBe("svg");
    if (a.type === "svg") {
      expect(a.content).toContain("<path");
      expect(a.content).toContain("stroke");
    }
  });
});

interface SudokuPuzzle {
  rows: string[][];
}

function parseSudoku(content: string): SudokuPuzzle {
  const rows: string[][] = [];
  for (const line of content.split("\n")) {
    if (!/^[1-9.] [1-9.] [1-9.] \| [1-9.] [1-9.] [1-9.] \| [1-9.] [1-9.] [1-9.]$/.test(line.trim())) continue;
    const cells = line
      .trim()
      .replace(/\|/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    if (cells.length === 9) rows.push(cells);
  }
  return { rows };
}

function groupIsValid(values: string[]): boolean {
  const digits = values.filter((v) => v !== ".");
  return digits.length === new Set(digits).size && digits.every((v) => /^[1-9]$/.test(v));
}

describe("sudoku", () => {
  it("produces a valid grid with holes across many seeds", () => {
    for (let seed = 0; seed < 12; seed++) {
      const out = generate("sudoku", { seed });
      expect(out.type).toBe("text");
      if (out.type !== "text") continue;
      const { rows } = parseSudoku(out.content);
      expect(rows.length).toBe(9);
      let blanks = 0;
      for (const row of rows) {
        expect(row.length).toBe(9);
        expect(groupIsValid(row), `row validity seed ${seed}`).toBe(true);
        blanks += row.filter((v) => v === ".").length;
      }
      expect(blanks).toBeGreaterThan(0);
      expect(blanks).toBeLessThan(81);
      for (let c = 0; c < 9; c++) {
        const col = rows.map((r) => r[c]);
        expect(groupIsValid(col), `col ${c} validity seed ${seed}`).toBe(true);
      }
      for (let br = 0; br < 3; br++) {
        for (let bc = 0; bc < 3; bc++) {
          const box: string[] = [];
          for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
              box.push(rows[br * 3 + r][bc * 3 + c]);
            }
          }
          expect(groupIsValid(box), `box ${br},${bc} validity seed ${seed}`).toBe(true);
        }
      }
    }
  });
});

describe("surprise", () => {
  it("returns a known kind with matching output and seed", () => {
    const known = new Set(GENERATORS.map((g) => g.id));
    for (let seed = 0; seed < 25; seed++) {
      const result = surprise(seed);
      expect(known.has(result.kind)).toBe(true);
      expect(result.seed).toBe(seed);
      expect(result.output).toEqual(generate(result.kind, { seed }));
    }
  });

  it("passes partial params through", () => {
    const result = surprise(11, { complexity: 6, width: 320 });
    expect(result.seed).toBe(11);
    expect(result.output).toEqual(generate(result.kind, { seed: 11, complexity: 6, width: 320 }));
  });
});
