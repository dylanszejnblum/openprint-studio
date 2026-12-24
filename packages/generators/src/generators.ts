import type { GenOutput, GenParams, GeneratorMeta } from "./types";
import { hashSeed, seededRandom } from "./prng";
import {
  genArchitecture,
  genCharacter,
  genGenerativeArt,
  genGeometricPattern,
  genLandscape,
  genMaze,
  genPixelArt,
  genQr,
  genRetroGraphics,
  genTechnicalDiagram,
} from "./art-generators";
import {
  genAsciiArt,
  genBoardingPass,
  genCellularAutomata,
  genCrossword,
  genDailyChallenge,
  genFormula,
  genFortune,
  genFractal,
  genGameOfLife,
  genHeadline,
  genJournalPrompt,
  genMandelbrot,
  genPoem,
  genQuote,
  genReceipt,
  genSudoku,
  genSystemLog,
  genTerminalOutput,
} from "./text-generators";

type GeneratorFn = (params: GenParams, rng: () => number) => GenOutput;

export const GENERATORS: GeneratorMeta[] = [
  {
    id: "quote",
    name: "Quote",
    description: "An original short quote for your pocket or desk.",
    category: "text",
    outputs: "text",
  },
  {
    id: "fortune",
    name: "Fortune",
    description: "A small printed fortune slip.",
    category: "creative",
    outputs: "text",
  },
  {
    id: "ascii-art",
    name: "ASCII Art",
    description: "Compact ASCII illustrations for thermal paper.",
    category: "art",
    outputs: "text",
  },
  {
    id: "pixel-art",
    name: "Pixel Art",
    description: "Symmetric pixel pattern rendered as SVG.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "maze",
    name: "Maze",
    description: "A printable deterministic maze.",
    category: "puzzle",
    outputs: "svg",
  },
  {
    id: "sudoku",
    name: "Sudoku",
    description: "A valid sudoku puzzle with holes to fill in.",
    category: "puzzle",
    outputs: "text",
  },
  {
    id: "geometric-pattern",
    name: "Geometric Pattern",
    description: "An eight-by-eight tile grid of simple shapes.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "fractal",
    name: "Fractal",
    description: "Sierpinski triangle rendered in ASCII.",
    category: "art",
    outputs: "text",
  },
  {
    id: "mandelbrot",
    name: "Mandelbrot Set",
    description: "ASCII rendering of the Mandelbrot set.",
    category: "art",
    outputs: "text",
  },
  {
    id: "cellular-automata",
    name: "Cellular Automata",
    description: "Elementary cellular automaton time strip.",
    category: "art",
    outputs: "text",
  },
  {
    id: "game-of-life",
    name: "Game of Life",
    description: "Conway's Game of Life on a small toroidal grid.",
    category: "puzzle",
    outputs: "text",
  },
  {
    id: "landscape",
    name: "Landscape",
    description: "A simple line-art landscape with sun and hills.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "architecture",
    name: "Architecture",
    description: "A building facade line drawing.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "formula",
    name: "Formula",
    description: "A generated formula with sample evaluations.",
    category: "technical",
    outputs: "text",
  },
  {
    id: "qr",
    name: "QR-style Graphic",
    description: "A deterministic code-like matrix graphic (decorative).",
    category: "technical",
    outputs: "svg",
  },
  {
    id: "receipt",
    name: "Fictional Receipt",
    description: "An itemized sample receipt, clearly marked FICTIONAL.",
    category: "text",
    fictional: true,
    outputs: "text",
  },
  {
    id: "poem",
    name: "Poem",
    description: "A short original poem assembled from original lines.",
    category: "creative",
    outputs: "text",
  },
  {
    id: "journal-prompt",
    name: "Journal Prompt",
    description: "A two-part journal prompt for a daily page.",
    category: "creative",
    outputs: "text",
  },
  {
    id: "daily-challenge",
    name: "Daily Challenge",
    description: "A small creative challenge, marked as a simulated prompt.",
    category: "creative",
    fictional: true,
    outputs: "text",
  },
  {
    id: "headline",
    name: "Fictional Headline",
    description: "A lighthearted sample headline, clearly marked FICTIONAL.",
    category: "text",
    fictional: true,
    outputs: "text",
  },
  {
    id: "technical-diagram",
    name: "Technical Diagram",
    description: "A simple block diagram with labeled nodes and arrows.",
    category: "technical",
    outputs: "svg",
  },
  {
    id: "system-log",
    name: "Simulated System Log",
    description: "A mock system log, clearly marked SIMULATED.",
    category: "technical",
    fictional: true,
    outputs: "text",
  },
  {
    id: "terminal-output",
    name: "Simulated Terminal Output",
    description: "A mock terminal session, clearly marked FICTIONAL.",
    category: "technical",
    fictional: true,
    outputs: "text",
  },
  {
    id: "retro-graphics",
    name: "Retro Graphics",
    description: "A blocky retro game-screen style illustration.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "boarding-pass",
    name: "Specimen Boarding Pass",
    description: "A boarding-pass card clearly marked SPECIMEN and not valid for travel.",
    category: "text",
    fictional: true,
    outputs: "text",
  },
  {
    id: "generative-art",
    name: "Generative Art",
    description: "Layered circles, lines, and rotated squares.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "character",
    name: "Character",
    description: "A simple drawn character portrait with a generated name.",
    category: "art",
    outputs: "svg",
  },
  {
    id: "crossword",
    name: "Crossword",
    description: "A tiny crossword grid with across and down clues.",
    category: "puzzle",
    outputs: "text",
  },
];

const GENERATOR_FNS: Record<string, GeneratorFn> = {
  quote: genQuote,
  fortune: genFortune,
  "ascii-art": genAsciiArt,
  "pixel-art": genPixelArt,
  maze: genMaze,
  sudoku: genSudoku,
  "geometric-pattern": genGeometricPattern,
  fractal: genFractal,
  mandelbrot: genMandelbrot,
  "cellular-automata": genCellularAutomata,
  "game-of-life": genGameOfLife,
  landscape: genLandscape,
  architecture: genArchitecture,
  formula: genFormula,
  qr: genQr,
  receipt: genReceipt,
  poem: genPoem,
  "journal-prompt": genJournalPrompt,
  "daily-challenge": genDailyChallenge,
  headline: genHeadline,
  "technical-diagram": genTechnicalDiagram,
  "system-log": genSystemLog,
  "terminal-output": genTerminalOutput,
  "retro-graphics": genRetroGraphics,
  "boarding-pass": genBoardingPass,
  "generative-art": genGenerativeArt,
  character: genCharacter,
  crossword: genCrossword,
};

function normalizeParams(params: GenParams): GenParams {
  return {
    ...params,
    seed: typeof params.seed === "number" && Number.isFinite(params.seed) ? params.seed : 0,
  };
}

export function generate(kind: string, params: GenParams): GenOutput {
  const fn = GENERATOR_FNS[kind];
  if (!fn) {
    throw new Error(`Unknown generator kind: ${kind}`);
  }
  const normalized = normalizeParams(params);
  const rng = seededRandom(hashSeed(`${kind}:${normalized.seed}`));
  return fn(normalized, rng);
}

export function surprise(seed: number, params?: Partial<GenParams>): { kind: string; output: GenOutput; seed: number } {
  const normalizedSeed = typeof seed === "number" && Number.isFinite(seed) ? seed : 0;
  const rng = seededRandom(hashSeed(`surprise:${normalizedSeed}`));
  const meta = GENERATORS[Math.floor(rng() * GENERATORS.length)];
  const merged: GenParams = { ...params, seed: normalizedSeed };
  return { kind: meta.id, output: generate(meta.id, merged), seed: normalizedSeed };
}
