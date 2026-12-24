import type { GenOutput, GenParams } from "./types";
import { clampNum, finiteOr, resolveSeed, withFooter } from "./util";
import { pick, randInt, seededRandom, shuffle } from "./prng";
import { wrapText } from "./svg";

type Rng = () => number;

const QUOTES: readonly string[] = [
  "Small presses, steady hands: the page arrives one line at a time.",
  "A blank receipt is a promise that today can still be accounted for.",
  "Measure twice, print once, and keep the scissors nearby.",
  "What the machine forgets, the margin remembers.",
  "Print the quiet things; they are the ones worth keeping.",
  "Every mark is a decision you can hold in your hands.",
  "The paper does not hurry, and neither should the thought.",
  "Start with a single line and let the page grow.",
  "What is written in ink has agreed to stay.",
  "Keep the good errors; they make the next draft kinder.",
];

const QUOTE_SOURCES: readonly string[] = [
  "from the OpenPrint field notes",
  "a note pinned above the workbench",
  "scribbled on the back of a receipt roll",
  "read aloud in a quiet studio",
];

const FORTUNES: readonly string[] = [
  "A short list finished beats a long list admired.",
  "The next page is closer than the last mistake.",
  "You will find the missing word in a drawer you already checked.",
  "A quiet hour will do more than a loud week.",
  "Someone will thank you for the thing you almost skipped.",
  "The line you fear cutting is the one holding the page together.",
  "Good light, good paper, and one honest sentence today.",
  "What you print twice, you truly mean.",
  "A small repair now saves a large apology later.",
  "Keep the pen moving; the sentence will catch up.",
];

const POEM_TITLES: readonly string[] = ["Small Press", "Paper Weather", "Margins", "Thermal Light", "A Quiet Feed"];
const POEM_LINES: readonly string[] = [
  "The morning arrives in short dashes.",
  "A sheet of paper holds its breath.",
  "Somewhere a tiny motor hums a scale.",
  "The margin keeps what the sentence drops.",
  "Dots gather into a quiet hill.",
  "The receipt curls like a small wave.",
  "I cut the line and keep the seam.",
  "Every word is a small weight on the page.",
  "The desk lamp leans in to read.",
  "A blank strip waits, patient as bread.",
];

const JOURNAL_PROMPTS: readonly string[] = [
  "What did you notice today that you would normally walk past?",
  "Describe a small object on your desk as if it were a landmark.",
  "What would you print on a single strip of paper for your future self?",
  "Name one thing you finished this week and how it felt to stop.",
  "Write about a place you return to in your head.",
  "What is a question you have been carrying around lately?",
  "Recall a conversation that changed the shape of your afternoon.",
  "What would you do with an extra quiet hour tomorrow?",
  "List three things that went right, however small.",
  "Describe the light in the room right now without naming a color.",
];

const CHALLENGES: readonly string[] = [
  "Write a six-word story about a printer that learns to wait.",
  "Sketch a floor plan of your ideal reading nook.",
  "List five small things you could finish in ten minutes.",
  "Compose a note to a neighbor using only questions.",
  "Draw a maze with exactly three dead ends.",
  "Invent a stamp with a short motto and a simple emblem.",
  "Describe today's weather as a single recipe.",
  "Find three objects shaped like a circle and describe them.",
  "Write a headline for a story that happened only in your kitchen.",
  "Make a list of ten words you would like to use more often.",
];

const HEADLINE_NOUNS = [
  "Library",
  "Museum",
  "Post Office",
  "Clock Tower",
  "Community Garden",
  "Night Market",
  "Train Depot",
  "Bookshop",
];
const HEADLINE_VERBS = ["Wins", "Reopens", "Celebrates", "Inspects", "Rethinks", "Honors", "Maps", "Repaints"];
const HEADLINE_OBJECTS = [
  "a New Roof",
  "Quiet Sundays",
  "the Old Bridge",
  "a Longer Table",
  "Its Best Fountain",
  "a Small Parade",
  "the River Path",
  "a Second Chance",
];

const RECEIPT_ITEMS: readonly { name: string; price: number }[] = [
  { name: "Printer Paper A6", price: 4.5 },
  { name: "Thermal Roll 58mm", price: 2.25 },
  { name: "Ink Pad (Black)", price: 3.1 },
  { name: "Sticker Sheet", price: 1.8 },
  { name: "Cable Tie Pack", price: 2.4 },
  { name: "Notebook Dot Grid", price: 5.6 },
  { name: "Mechanical Pencil", price: 2.95 },
  { name: "Craft Glue Stick", price: 1.65 },
];

const AIRPORTS: readonly string[] = ["OP1", "PRT", "PAP", "INK", "DOT", "PLT", "RLL", "MRG"];
const PASSENGERS: readonly string[] = ["J. SAMPLE", "A. EXAMPLE", "R. SPECIMEN", "M. FICTIONAL", "T. DEMO"];

export function genQuote(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const quote = pick(rng, QUOTES);
  const source = pick(rng, QUOTE_SOURCES);
  const lines = [...wrapText(`"${quote}"`, 42).split("\n"), "", `— ${source}`];
  return { type: "text", content: withFooter(lines, "quote", seed) };
}

export function genFortune(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const fortune = pick(rng, FORTUNES);
  const lines = ["FORTUNE", "-------", ...wrapText(fortune, 42).split("\n")];
  return { type: "text", content: withFooter(lines, "fortune", seed) };
}

export function genPoem(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const title = pick(rng, POEM_TITLES);
  const count = clampNum(Math.round(finiteOr(params.count, 4)), 2, 8);
  const chosen = shuffle(rng, POEM_LINES).slice(0, count);
  const lines = [title.toUpperCase(), "=".repeat(Math.min(42, title.length)), ...wrapText(chosen.join("\n"), 42).split("\n")];
  return { type: "text", content: withFooter(lines, "poem", seed) };
}

export function genJournalPrompt(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const first = pick(rng, JOURNAL_PROMPTS);
  let second = pick(rng, JOURNAL_PROMPTS);
  if (second === first) second = JOURNAL_PROMPTS[(JOURNAL_PROMPTS.indexOf(first) + 1) % JOURNAL_PROMPTS.length];
  const lines = ["JOURNAL PROMPT", "--------------", ...wrapText(first, 42).split("\n"), "", "Then try:", ...wrapText(second, 42).split("\n")];
  return { type: "text", content: withFooter(lines, "journal-prompt", seed) };
}

export function genDailyChallenge(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const challenge = pick(rng, CHALLENGES);
  const target = randInt(rng, 3, 5);
  const lines = [
    "SIMULATED DAILY CHALLENGE",
    "FICTIONAL PROMPT — NOT A REAL EVENT",
    "--------------------------",
    ...wrapText(challenge, 42).split("\n"),
    "",
    `Suggested targets: ${target} lines, 1 page.`,
  ];
  return { type: "text", content: withFooter(lines, "daily-challenge", seed) };
}

export function genHeadline(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const headline = `${pick(rng, HEADLINE_NOUNS)} ${pick(rng, HEADLINE_VERBS)} ${pick(rng, HEADLINE_OBJECTS)}`;
  const lines = [
    "FICTIONAL HEADLINE",
    "SPECIMEN — NOT REAL NEWS",
    "------------------------",
    ...wrapText(headline, 42).split("\n"),
    "",
    "Also inside:",
    ...wrapText(`${pick(rng, HEADLINE_NOUNS)} ${pick(rng, HEADLINE_VERBS)} ${pick(rng, HEADLINE_OBJECTS)}.`, 42).split("\n"),
  ];
  return { type: "text", content: withFooter(lines, "headline", seed) };
}

export function genFormula(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const a = randInt(rng, 2, 19);
  const b = randInt(rng, 3, 37);
  const n = randInt(rng, 41, 97);
  const c = randInt(rng, 1, 12);
  const f = (x: number) => (((a * x + b) % n) + n) % n;
  const lines = [
    "GENERATED FORMULA",
    "-----------------",
    `f(x) = (${a}x + ${b}) mod ${n}`,
    `g(x) = ${c}x^2 + f(x)`,
    "",
    "Check values:",
    `f(0) = ${f(0)}`,
    `f(1) = ${f(1)}`,
    `f(2) = ${f(2)}`,
    `g(1) = ${c + f(1)}`,
  ];
  return { type: "text", content: withFooter(lines, "formula", seed) };
}

export function genReceipt(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const itemCount = clampNum(Math.round(finiteOr(params.count, randInt(rng, 3, 5))), 1, 7);
  const pool = shuffle(rng, RECEIPT_ITEMS).slice(0, itemCount);
  const rows: string[] = [];
  let subtotal = 0;
  for (const item of pool) {
    const qty = randInt(rng, 1, 3);
    const lineTotal = Math.round(item.price * qty * 100) / 100;
    subtotal += lineTotal;
    rows.push(`${item.name.padEnd(17).slice(0, 17)}${String(qty).padEnd(6)}${lineTotal.toFixed(2).padStart(7)}`);
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const tax = Math.round(subtotal * 0.08 * 100) / 100;
  const total = Math.round((subtotal + tax) * 100) / 100;
  const lines = [
    "FICTIONAL RECEIPT",
    "OpenPrint Sample Mart (SIMULATED)",
    "==============================",
    `${"Item".padEnd(17)}${"Qty".padEnd(6)}${"Price".padStart(7)}`,
    "------------------------------",
    ...rows,
    "------------------------------",
    `${"Subtotal".padEnd(23)}${subtotal.toFixed(2).padStart(7)}`,
    `${"Tax (8%)".padEnd(23)}${tax.toFixed(2).padStart(7)}`,
    `${"Total".padEnd(23)}${total.toFixed(2).padStart(7)}`,
    "==============================",
    "SPECIMEN — NOT A REAL TRANSACTION",
  ];
  return { type: "text", content: withFooter(lines, "receipt", seed) };
}

export function genSystemLog(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const messages: readonly { level: string; msg: string }[] = [
    { level: "INFO", msg: "paper sensor ready" },
    { level: "OK", msg: "printer online" },
    { level: "INFO", msg: "queue flushed" },
    { level: "OK", msg: "head temp nominal" },
    { level: "INFO", msg: "job accepted" },
    { level: "WARN", msg: "cover ajar" },
    { level: "INFO", msg: "cover closed" },
    { level: "OK", msg: "buffer cleared" },
    { level: "OK", msg: "job complete" },
    { level: "INFO", msg: "retry scheduled" },
    { level: "INFO", msg: "battery at 82%" },
    { level: "OK", msg: "firmware verified" },
  ];
  const lineCount = clampNum(Math.round(finiteOr(params.count, randInt(rng, 6, 10))), 3, 12);
  const chosen = shuffle(rng, messages).slice(0, lineCount);
  let t = randInt(rng, 0, 20);
  const lines = ["SIMULATED SYSTEM LOG", "FICTIONAL — NOT REAL TELEMETRY", "---------------------------"];
  for (const entry of chosen) {
    t += randInt(rng, 1, 4);
    const mm = String(Math.floor(t / 60) % 60).padStart(2, "0");
    const ss = String(t % 60).padStart(2, "0");
    lines.push(`[00:${mm}:${ss}] ${entry.level.padEnd(4)} ${entry.msg}`);
  }
  return { type: "text", content: withFooter(lines, "system-log", seed) };
}

export function genTerminalOutput(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const commands: readonly { cmd: string; out: string[] }[] = [
    { cmd: "openprint status", out: ["paper: loaded (58mm)", "queue: 0 jobs", "link: ready"] },
    { cmd: "openprint print --demo", out: ["rendering 384x256", "sending to head", "done in 2.1s"] },
    { cmd: "openprint info", out: ["model: OP-58 (simulated)", "firmware: 0.1.0", "battery: 82%"] },
    { cmd: "openprint queue", out: ["01 daily-agenda", "02 receipt", "02 jobs waiting"] },
    { cmd: "openprint test", out: ["pattern: ok", "head: ok", "feed: ok"] },
  ];
  const count = clampNum(Math.round(finiteOr(params.count, randInt(rng, 2, 3))), 1, 4);
  const chosen = shuffle(rng, commands).slice(0, count);
  const lines = ["SIMULATED TERMINAL", "FICTIONAL OUTPUT — NOT A REAL SESSION", "-------------------"];
  for (const entry of chosen) {
    lines.push(`$ ${entry.cmd}`, ...entry.out.map((l) => `  ${l}`));
  }
  lines.push("$");
  return { type: "text", content: withFooter(lines, "terminal-output", seed) };
}

export function genBoardingPass(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const airports = shuffle(rng, AIRPORTS);
  const from = airports[0];
  const to = airports[1];
  const gate = `${pick(rng, ["A", "B", "C", "D"])}${randInt(rng, 1, 24)}`;
  const seat = `${randInt(rng, 1, 30)}${pick(rng, ["A", "B", "C", "D"])}`;
  const flight = `OP-${randInt(rng, 100, 999)}`;
  const lines = [
    "SPECIMEN BOARDING PASS",
    "NOT VALID FOR TRAVEL",
    "------------------------------",
    `PASSENGER: ${pick(rng, PASSENGERS)}`,
    `FROM: ${from}   TO: ${to}`,
    `FLIGHT: ${flight}   GATE: ${gate}   SEAT: ${seat}`,
    "DATE: 2026-01-01 (FICTIONAL)",
    "------------------------------",
    "|| ||| |||| | ||||| || ||| ||",
    "FICTIONAL DOCUMENT — SPECIMEN",
  ];
  return { type: "text", content: withFooter(lines, "boarding-pass", seed) };
}

const ASCII_PATTERNS: readonly string[][] = [
  [
    "   ___________",
    "  /           \\",
    " |  [=======]  |",
    " |  | o   o |  |",
    " |  |_______|  |",
    "  \\___________/",
    "   |||     |||",
  ],
  [" /\\_/\\", "( o.o )", " > ^ <", " /|_|\\", "(_| |_)"],
  ["   ( (", "    ) )", " ........", " |      |]", " \\      /", "  `----'"],
  ["   /\\", "  /  \\", " |    |", " |OLNP|", " |    |", " /|  |\\", "/ |  | \\"],
  ["    _.._", "  .'    '.", " /  .--.  \\", "|  (    )  |", " \\  '--'  /", "  '.____.'"],
];

export function genAsciiArt(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const pattern = pick(rng, ASCII_PATTERNS);
  return { type: "text", content: withFooter([...pattern], "ascii-art", seed) };
}

export function genFractal(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const depth = clampNum(Math.round(finiteOr(params.complexity, 4)), 2, 5);
  const size = 1 << depth;
  const lines: string[] = ["SIERPINSKI TRIANGLE"];
  for (let row = 0; row < size; row++) {
    let line = "";
    for (let col = 0; col < size; col++) {
      line += (row & col) === 0 ? "#" : " ";
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  void rng;
  return { type: "text", content: withFooter(lines, "fractal", seed) };
}

export function genMandelbrot(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const cols = 40;
  const rows = clampNum(Math.round(finiteOr(params.height, 16)), 8, 24);
  const ramp = " .:-=+*#%@";
  const maxIter = Math.round(clampNum(finiteOr(params.complexity, 30), 10, 80));
  const lines: string[] = ["MANDELBROT SET (ASCII)"];
  for (let ry = 0; ry < rows; ry++) {
    let line = "";
    const y0 = -1.15 + (2.3 * ry) / (rows - 1);
    for (let rx = 0; rx < cols; rx++) {
      const x0 = -2.2 + (3.0 * rx) / (cols - 1);
      let x = 0;
      let y = 0;
      let iter = 0;
      while (x * x + y * y <= 4 && iter < maxIter) {
        const xt = x * x - y * y + x0;
        y = 2 * x * y + y0;
        x = xt;
        iter++;
      }
      if (iter >= maxIter) line += "@";
      else line += ramp[Math.floor((iter / maxIter) * (ramp.length - 1))];
    }
    lines.push(line);
  }
  void rng;
  return { type: "text", content: withFooter(lines, "mandelbrot", seed) };
}

export function genCellularAutomata(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = 36;
  const rows = clampNum(Math.round(finiteOr(params.count, 12)), 4, 20);
  const rule = pick(rng, [30, 90, 110]);
  let cells = new Array<number>(width).fill(0);
  cells[Math.floor(width / 2)] = 1;
  if (rule !== 90) cells[randInt(rng, 2, width - 3)] = 1;
  const lines: string[] = [`CELLULAR AUTOMATA · RULE ${rule}`];
  for (let r = 0; r < rows; r++) {
    lines.push(cells.map((v) => (v ? "#" : ".")).join(""));
    const next = new Array<number>(width).fill(0);
    for (let c = 0; c < width; c++) {
      const left = cells[(c - 1 + width) % width];
      const center = cells[c];
      const right = cells[(c + 1) % width];
      const patternBits = (left << 2) | (center << 1) | right;
      next[c] = (rule >> patternBits) & 1;
    }
    cells = next;
  }
  return { type: "text", content: withFooter(lines, "cellular-automata", seed) };
}

export function genGameOfLife(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const width = 34;
  const height = clampNum(Math.round(finiteOr(params.height, 12)), 6, 20);
  let grid: number[][] = Array.from({ length: height }, () => new Array<number>(width).fill(0));
  const glider: readonly [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 0],
    [2, 1],
    [2, 2],
  ];
  const gy = randInt(rng, 1, Math.max(1, height - 4));
  const gx = randInt(rng, 1, Math.max(1, width - 4));
  for (const [dy, dx] of glider) grid[gy + dy][gx + dx] = 1;
  const density = clampNum(finiteOr(params.density, 0.12), 0, 0.4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rng() < density) grid[y][x] = grid[y][x] ? 0 : 1;
    }
  }
  const generations = clampNum(Math.round(finiteOr(params.count, 8)), 0, 20);
  const render = (g: number[][]) => g.map((row) => row.map((v) => (v ? "#" : ".")).join(""));
  const lines: string[] = [`GAME OF LIFE · ${width}x${height} · ${generations} gens`, ...render(grid)];
  for (let gen = 0; gen < generations; gen++) {
    const next = Array.from({ length: height }, () => new Array<number>(width).fill(0));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let neighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            neighbors += grid[(y + dy + height) % height][(x + dx + width) % width];
          }
        }
        const alive = grid[y][x] === 1;
        next[y][x] = alive ? (neighbors === 2 || neighbors === 3 ? 1 : 0) : neighbors === 3 ? 1 : 0;
      }
    }
    grid = next;
    if (gen === generations - 1) lines.push(`-- after ${generations} generations --`, ...render(grid));
  }
  return { type: "text", content: withFooter(lines, "game-of-life", seed) };
}

export function genSudoku(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  const digits = shuffle(rng, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  let grid: number[][] = Array.from({ length: 9 }, (_, r) =>
    Array.from({ length: 9 }, (_, c) => digits[(r * 3 + Math.floor(r / 3) + c) % 9]),
  );
  const bands = shuffle(rng, [0, 1, 2]);
  const rowOrder = bands.flatMap((b) => shuffle(rng, [0, 1, 2]).map((i) => b * 3 + i));
  grid = rowOrder.map((r) => grid[r]);
  const stacks = shuffle(rng, [0, 1, 2]);
  const colOrder = stacks.flatMap((s) => shuffle(rng, [0, 1, 2]).map((i) => s * 3 + i));
  grid = grid.map((row) => colOrder.map((c) => row[c]));
  const puzzle = grid.map((row) => row.slice());
  const density = clampNum(finiteOr(params.density, 0.42), 0.1, 0.8);
  const holeCount = Math.round(81 * density);
  const positions = shuffle(rng, Array.from({ length: 81 }, (_, i) => i));
  for (let i = 0; i < holeCount; i++) {
    const pos = positions[i];
    puzzle[Math.floor(pos / 9)][pos % 9] = 0;
  }
  const lines: string[] = ["SUDOKU", "Replace dots with 1-9."];
  for (const row of puzzle) {
    const group = (start: number) => row.slice(start, start + 3).map((v) => (v === 0 ? "." : String(v))).join(" ");
    lines.push(`${group(0)} | ${group(3)} | ${group(6)}`);
  }
  return { type: "text", content: withFooter(lines, "sudoku", seed) };
}

const CROSSWORD_GRID: readonly string[] = [
  "PRINT####",
  "ASN#O####",
  "P#K#N####",
  "ELITE####",
  "R########",
  "#########",
  "#########",
  "#########",
  "#########",
];
const CROSSWORD_ACROSS: readonly string[] = ["PRINT", "AS", "ELITE"];
const CROSSWORD_DOWN: readonly string[] = ["PAPER", "INK", "TONE"];

export function genCrossword(params: GenParams, rng: Rng): GenOutput {
  const seed = resolveSeed(params);
  void rng;
  const lines: string[] = ["CROSSWORD PUZZLE", "Solved grid preview (letters shown):"];
  for (const row of CROSSWORD_GRID) {
    lines.push(row.split("").join(" "));
  }
  lines.push("", `ACROSS: ${CROSSWORD_ACROSS.join(", ")}`, `DOWN: ${CROSSWORD_DOWN.join(", ")}`);
  return { type: "text", content: withFooter(lines, "crossword", seed) };
}

export const TEXT_GENERATOR_IDS = [
  "quote",
  "fortune",
  "poem",
  "journal-prompt",
  "daily-challenge",
  "headline",
  "formula",
  "receipt",
  "system-log",
  "terminal-output",
  "boarding-pass",
  "ascii-art",
  "fractal",
  "mandelbrot",
  "cellular-automata",
  "game-of-life",
  "sudoku",
  "crossword",
] as const;

export type TextGeneratorId = (typeof TEXT_GENERATOR_IDS)[number];
