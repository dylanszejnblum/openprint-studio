//! Deterministic generative content (text, SVG and composition blocks).
//! All fictional/simulated generators carry explicit labels.

use crate::render::render_composition;
use crate::render_inputs::{RenderError, RenderOptions, RenderedContent};
use crate::render_svg;
use crate::text::render_text;
use rand::seq::SliceRandom;
use rand::Rng;
use rand_chacha::rand_core::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const GENERATORS: &[&str] = &[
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
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GenParams {
    pub seed: u64,
    pub width: u32,
    pub height: u32,
    pub complexity: f64,
    pub density: f64,
    pub style: Option<String>,
    pub count: u32,
    pub extra: Value,
}

impl Default for GenParams {
    fn default() -> Self {
        GenParams {
            seed: 0,
            width: 384,
            height: 384,
            complexity: 0.5,
            density: 0.5,
            style: None,
            count: 1,
            extra: Value::Null,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GenOutput {
    Text { content: String },
    Svg { content: String },
    Blocks { blocks: Vec<Value> },
}

pub fn random_kind(seed: u64) -> &'static str {
    let mut rng = ChaCha8Rng::seed_from_u64(seed ^ 0x9e3779b97f4a7c15);
    let idx = rng.gen_range(0..GENERATORS.len());
    GENERATORS[idx]
}

pub fn render_generated(output: &GenOutput, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    match output {
        GenOutput::Text { content } => render_text(content, options),
        GenOutput::Svg { content } => render_svg(content.as_bytes(), options),
        GenOutput::Blocks { blocks } => render_composition(&json!({ "blocks": blocks }), options),
    }
}

fn pick<'a>(rng: &mut ChaCha8Rng, items: &'a [&'a str]) -> &'a str {
    items[rng.gen_range(0..items.len())]
}

fn svg_wrap(width: u32, height: f64, body: &str) -> String {
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{:.0}\" viewBox=\"0 0 100 {:.2}\">{}</svg>",
        width.max(64),
        height,
        height,
        body
    )
}

const QUOTES: &[&str] = &[
    "Small steps on paper add up to long journeys.",
    "Print the thing you keep postponing; start with one line.",
    "Clarity arrives when the page has edges.",
    "A quiet desk is a kind of engine.",
    "Make it simple enough to finish, strong enough to keep.",
    "The best reminder is the one you can hold.",
    "Slow is smooth, and smooth is fast enough.",
    "Leave space around what matters.",
];

const FORTUNES: &[&str] = &[
    "A tidy inbox is in your future.",
    "The next commit will be smaller than you fear.",
    "A checklist printed today saves an hour tomorrow.",
    "Good things come to those who iterate.",
    "You will find the bug in the last place you looked.",
];

const WORDS: &[&str] = &[
    "paper", "signal", "quiet", "margin", "lantern", "river", "copper", "window", "orbit", "harvest",
    "thread", "echo", "pebble", "harbor", "cinder", "meadow", "pixel", "compass", "velvet", "anchor",
];

fn gen_text(kind: &str, p: &GenParams, rng: &mut ChaCha8Rng) -> Result<GenOutput, String> {
    let content = match kind {
        "quote" => {
            let q = pick(rng, QUOTES);
            format!("\"{}\"\n\n— OpenPrint generative quote\n(seed {})", q, p.seed)
        }
        "fortune" => {
            let f = pick(rng, FORTUNES);
            format!("OPENPRINT FORTUNE\n\n{}\n\n(seed {})", f, p.seed)
        }
        "ascii-art" => {
            let a = pick(rng, &["/\\_/\\", "( o.o )", " > ^ <"]);
            let b = pick(rng, &["|\\___/|", "(  .  )", " /   \\"]);
            if p.count > 1 {
                let mut s = String::new();
                for i in 0..p.count.min(5) {
                    s.push_str(&format!("{}{}  #{} (seed {})\n\n", a, b, i, p.seed));
                }
                s
            } else {
                format!("{} {}   (seed {})\n\n  character sketch\n  ASCII only", a, b, p.seed)
            }
        }
        "sudoku" => {
            let mut digits: Vec<u8> = (1..=9).collect();
            // deterministic digit permutation
            for i in (1..digits.len()).rev() {
                let j = rng.gen_range(0..=i);
                digits.swap(i, j);
            }
            let shift = rng.gen_range(0..9usize);
            let mut board = [[0u8; 9]; 9];
            for r in 0..9 {
                for c in 0..9 {
                    let idx = (r * 3 + r / 3 + c + shift) % 9;
                    board[r][c] = digits[idx];
                }
            }
            // mask clues
            let mut text = format!("SUDOKU  (seed {})\n", p.seed);
            text.push_str("+-------+-------+-------+\n");
            for r in 0..9 {
                let mut line = String::from("|");
                for c in 0..9 {
                    let keep = rng.gen_range(0.0..1.0) < (p.density.clamp(0.1, 1.0) * 0.7 + 0.15);
                    let ch = if keep { (b'0' + board[r][c]) as char } else { '.' };
                    line.push(' ');
                    line.push(ch);
                    if c % 3 == 2 {
                        line.push(' ');
                        line.push('|');
                    }
                }
                text.push_str(&line);
                text.push('\n');
                if r % 3 == 2 {
                    text.push_str("+-------+-------+-------+\n");
                }
            }
            text
        }
        "formula" => {
            let a = rng.gen_range(1..=9);
            let b = rng.gen_range(1..=9);
            let c = rng.gen_range(0..=9);
            let formulas = [
                format!("f(x) = {} x^2 + {} x + {}", a, b, c),
                format!("y = {} sin(x) + {} cos({}x)", a, b, c.max(1)),
                format!("P = {} * r^2  (r = {})", a, b),
                format!("sum(i=1..{}) i^2 = n(n+1)(2n+1)/6", a),
            ];
            let formula = &formulas[rng.gen_range(0..formulas.len())];
            format!("FORMULA (generated)\n\n{}\n\nseed {}", formula, p.seed)
        }
        "poem" => {
            let mut lines = vec!["FICTIONAL POEM (generated)".to_string(), String::new()];
            for i in 0..4 {
                let a = pick(rng, WORDS);
                let b = pick(rng, WORDS);
                let c = pick(rng, WORDS);
                lines.push(format!("{} {} and {} {}", a, b, c, if i % 2 == 0 { "again" } else { "tonight" }));
            }
            lines.push(String::new());
            lines.push(format!("(seed {})", p.seed));
            lines.join("\n")
        }
        "journal-prompt" => {
            let a = pick(rng, WORDS);
            let b = pick(rng, WORDS);
            format!(
                "JOURNAL PROMPT (generated)\n\nWhat would change if today had more {} and less {}?\n\nWrite three lines about it.\n\nseed {}",
                a, b, p.seed
            )
        }
        "daily-challenge" => {
            let n = rng.gen_range(1..=5);
            format!(
                "DAILY CHALLENGE (generated)\n\nPrint {} thing(s) you usually keep only in your head.\nThen clear one small surface.\n\nseed {}",
                n, p.seed
            )
        }
        "headline" => {
            let a = pick(rng, WORDS);
            let b = pick(rng, WORDS);
            let verb = pick(rng, &["Discovers", "Rethinks", "Celebrates", "Questions", "Finds"]);
            format!(
                "FICTIONAL HEADLINE\n\nLocal Printer {} New {} of {}\n\nSIMULATED NEWS — NOT REAL EVENTS (seed {})",
                verb,
                if rng.gen_bool(0.5) { "Species" } else { "Model" },
                format!("{} {}", capitalize(a), b),
                p.seed
            )
        }
        "system-log" => {
            let mut lines = vec!["[SIMULATED LOG] FICTIONAL SYSTEM EVENTS".to_string()];
            for i in 0..8 {
                let svc = pick(rng, &["kernel", "daemon", "printer", "network", "scheduler"]);
                let msg = pick(rng, &["heartbeat ok", "queue tick", "paper sensor nominal", "idle", "sync complete"]);
                lines.push(format!("2026-01-01T00:{:02}:{:02}Z {} {}", rng.gen_range(0..60), rng.gen_range(0..60), svc, msg));
                let _ = i;
            }
            lines.push("END OF SIMULATED LOG".into());
            lines.join("\n")
        }
        "terminal-output" => {
            let mut lines = vec!["[SIMULATED TERMINAL]".to_string()];
            for _ in 0..6 {
                let cmd = pick(rng, &["ls", "git status", "echo hello", "openprint status", "make test", "pwd"]);
                let out = pick(rng, &["ok", "2 files changed", "hello", "emulator ready", "all good", "/home/openprint"]);
                lines.push(format!("$ {}\n{}", cmd, out));
            }
            lines.push(format!("(seed {})", p.seed));
            lines.join("\n")
        }
        "character" => {
            let eyes = pick(rng, &["o o", "^ ^", "- -", "* *", "> <"]);
            let mouth = pick(rng, &[" w ", " _ ", " o ", " ~ "]);
            format!(
                "  .-------.\n  |       |\n  |  {}  |\n  |  {}  |\n  '-------'\n   \\     /\n    '---'\n\nASCII character #{} (seed {})",
                eyes,
                mouth,
                rng.gen_range(1..99),
                p.seed
            )
        }
        other => return Err(format!("Unknown generator kind: {}", other)),
    };
    Ok(GenOutput::Text { content })
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn gen_maze(p: &GenParams, rng: &mut ChaCha8Rng) -> String {
    let cols = 15usize;
    let rows = 10usize;
    // Each cell: bit 1=N, 2=E, 4=S, 8=W wall present.
    let mut walls = vec![vec![1u8 | 2 | 4 | 8; cols]; rows];
    let mut visited = vec![vec![false; cols]; rows];
    fn carve(x: usize, y: usize, cols: usize, rows: usize, walls: &mut Vec<Vec<u8>>, visited: &mut Vec<Vec<bool>>, rng: &mut ChaCha8Rng) {
        visited[y][x] = true;
        let mut dirs = [(0i32, -1i32, 1u8, 4u8), (1, 0, 2, 8), (0, 1, 4, 1), (-1, 0, 8, 2)];
        dirs.shuffle(rng);
        for (dx, dy, wall, opposite) in dirs {
            let nx = x as i32 + dx;
            let ny = y as i32 + dy;
            if nx < 0 || ny < 0 || nx >= cols as i32 || ny >= rows as i32 {
                continue;
            }
            let (nx, ny) = (nx as usize, ny as usize);
            if visited[ny][nx] {
                continue;
            }
            walls[y][x] &= !wall;
            walls[ny][nx] &= !opposite;
            carve(nx, ny, cols, rows, walls, visited, rng);
        }
    }
    carve(0, 0, cols, rows, &mut walls, &mut visited, rng);
    let mut path = String::new();
    for y in 0..rows {
        for x in 0..cols {
            let w = walls[y][x];
            let (x0, y0) = (x as f64 * 4.0, y as f64 * 4.0);
            if w & 1 != 0 {
                path.push_str(&format!("M{:.0} {:.0} H{:.0} ", x0, y0, x0 + 4.0));
            }
            if w & 2 != 0 {
                path.push_str(&format!("M{:.0} {:.0} V{:.0} ", x0 + 4.0, y0, y0 + 4.0));
            }
            if w & 4 != 0 {
                path.push_str(&format!("M{:.0} {:.0} H{:.0} ", x0, y0 + 4.0, x0 + 4.0));
            }
            if w & 8 != 0 {
                path.push_str(&format!("M{:.0} {:.0} V{:.0} ", x0, y0, y0 + 4.0));
            }
        }
    }
    let vw = cols as f64 * 4.0;
    let vh = rows as f64 * 4.0;
    let body = format!(
        "<rect width=\"100%\" height=\"100%\" fill=\"white\"/><path d=\"{}\" stroke=\"black\" stroke-width=\"0.6\" fill=\"none\"/><text x=\"2\" y=\"3\" font-size=\"1.4\" fill=\"black\">MAZE (seed {})</text>",
        path, p.seed
    );
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{:.0}\" viewBox=\"0 0 {:.0} {:.0}\"><rect width=\"100%\" height=\"100%\" fill=\"white\"/><g transform=\"translate(0,4)\">{}</g></svg>",
        p.width,
        (p.width as f64) * (vh / vw) + p.width as f64 * (4.0 / vw),
        vw,
        vh + 4.0,
        body.replace("width=\"100%\" height=\"100%\"", &format!("width=\"{}\" height=\"{}\"", vw, vh))
    )
}

fn gen_svg(kind: &str, p: &GenParams, rng: &mut ChaCha8Rng) -> Result<GenOutput, String> {
    let svg = match kind {
        "maze" => gen_maze(p, rng),
        "pixel-art" => {
            let grid = 16usize;
            let mut body = String::from("<rect width=\"100\" height=\"100\" fill=\"white\"/>");
            for y in 0..grid {
                for x in 0..grid / 2 {
                    if rng.gen::<f64>() < p.density.clamp(0.05, 0.9) {
                        let shade = pick(rng, &["#000", "#222", "#555", "#888"]);
                        let cell = 100.0 / grid as f64;
                        body.push_str(&format!(
                            "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{}\"/>",
                            x as f64 * cell,
                            y as f64 * cell,
                            cell + 0.05,
                            cell + 0.05,
                            shade
                        ));
                        let rx = grid - 1 - x;
                        body.push_str(&format!(
                            "<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"{}\"/>",
                            rx as f64 * cell,
                            y as f64 * cell,
                            cell + 0.05,
                            cell + 0.05,
                            shade
                        ));
                    }
                }
            }
            svg_wrap(p.width, p.width as f64, &body)
        }
        "geometric-pattern" => {
            let mut body = String::from("<rect width=\"100\" height=\"100\" fill=\"white\"/>");
            for _ in 0..18 {
                let cx = rng.gen_range(0.0..100.0);
                let cy = rng.gen_range(0.0..100.0);
                let r = rng.gen_range(4.0..22.0);
                if rng.gen_bool(0.5) {
                    body.push_str(&format!("<circle cx=\"{:.1}\" cy=\"{:.1}\" r=\"{:.1}\" fill=\"none\" stroke=\"black\" stroke-width=\"{:.1}\"/>", cx, cy, r, rng.gen_range(0.5..2.0)));
                } else {
                    body.push_str(&format!("<rect x=\"{:.1}\" y=\"{:.1}\" width=\"{:.1}\" height=\"{:.1}\" fill=\"none\" stroke=\"black\" stroke-width=\"{:.1}\" transform=\"rotate({:.0} {:.1} {:.1})\"/>", cx, cy, r, r, rng.gen_range(0.5..2.0), rng.gen_range(0.0..90.0), cx + r / 2.0, cy + r / 2.0));
                }
            }
            svg_wrap(p.width, p.width as f64, &body)
        }
        "fractal" => {
            let mut body = String::new();
            fn branch(body: &mut String, x: f64, y: f64, angle: f64, len: f64, depth: u32, rng: &mut ChaCha8Rng) {
                if depth == 0 || len < 1.0 {
                    return;
                }
                let x2 = x + angle.cos() * len;
                let y2 = y + angle.sin() * len;
                body.push_str(&format!("<line x1=\"{:.2}\" y1=\"{:.2}\" x2=\"{:.2}\" y2=\"{:.2}\" stroke=\"black\" stroke-width=\"{:.2}\"/>", x, y, x2, y2, (depth as f64) * 0.35));
                let spread = rng.gen_range(0.25..0.7);
                branch(body, x2, y2, angle - spread, len * 0.72, depth - 1, rng);
                branch(body, x2, y2, angle + spread, len * 0.68, depth - 1, rng);
            }
            branch(&mut body, 50.0, 98.0, -std::f64::consts::FRAC_PI_2, 34.0, 6, rng);
            svg_wrap(p.width, p.width as f64, &body)
        }
        "mandelbrot" => {
            let gw = 64usize;
            let gh = 40usize;
            let mut body = String::new();
            for y in 0..gh {
                for x in 0..gw {
                    let cx = -2.2 + (x as f64 / gw as f64) * 3.2;
                    let cy = -1.2 + (y as f64 / gh as f64) * 2.4;
                    let (mut zx, mut zy) = (0.0, 0.0);
                    let mut inside = true;
                    for _ in 0..24 {
                        let nx = zx * zx - zy * zy + cx;
                        let ny = 2.0 * zx * zy + cy;
                        zx = nx;
                        zy = ny;
                        if zx * zx + zy * zy > 4.0 {
                            inside = false;
                            break;
                        }
                    }
                    if inside {
                        body.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"1\" height=\"1\" fill=\"black\"/>", x, y));
                    }
                }
            }
            format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\" shape-rendering=\"crispEdges\"><rect width=\"{}\" height=\"{}\" fill=\"white\"/>{}</svg>", p.width, p.width * gh as u32 / gw as u32, gw, gh, gw, gh, body)
        }
        "cellular-automata" => {
            let gw = 64usize;
            let gh = 32usize;
            let rule_name = p.style.clone().unwrap_or_else(|| "rule30".into());
            let rule = if rule_name.contains("90") { 90u8 } else if rule_name.contains("110") { 110u8 } else { 30u8 };
            let mut cells = vec![false; gw];
            cells[gw / 2] = true;
            let mut body = String::new();
            for y in 0..gh {
                for x in 0..gw {
                    if cells[x] {
                        body.push_str(&format!("<rect x=\"{}\" y=\"{}\" width=\"1\" height=\"1\" fill=\"black\"/>", x, y));
                    }
                }
                let mut next = vec![false; gw];
                for x in 0..gw {
                    let l = cells[(x + gw - 1) % gw];
                    let c = cells[x];
                    let r = cells[(x + 1) % gw];
                    let idx = ((l as u8) << 2) | ((c as u8) << 1) | (r as u8);
                    next[x] = (rule >> idx) & 1 == 1;
                }
                cells = next;
            }
            format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"0 0 {} {}\" shape-rendering=\"crispEdges\"><rect width=\"{}\" height=\"{}\" fill=\"white\"/>{}</svg>", p.width, p.width * gh as u32 / gw as u32, gw, gh, gw, gh, body)
        }
        "game-of-life" => {
            let gw = 40usize;
            let gh = 24usize;
            let mut grid = vec![vec![false; gw]; gh];
            for row in grid.iter_mut() {
                for cell in row.iter_mut() {
                    *cell = rng.gen::<f64>() < p.density.clamp(0.05, 0.6) * 0.6;
                }
            }
            for _ in 0..4 {
                let mut next = grid.clone();
                for y in 0..gh {
                    for x in 0..gw {
                        let mut n = 0;
                        for dy in -1i32..=1 {
                            for dx in -1i32..=1 {
                                if dx == 0 && dy == 0 {
                                    continue;
                                }
                                let nx = (x as i32 + dx + gw as i32) % gw as i32;
                                let ny = (y as i32 + dy + gh as i32) % gh as i32;
                                if grid[ny as usize][nx as usize] {
                                    n += 1;
                                }
                            }
                        }
                        next[y][x] = if grid[y][x] { n == 2 || n == 3 } else { n == 3 };
                    }
                }
                grid = next;
            }
            let mut body = String::from("<rect width=\"100%\" height=\"100%\" fill=\"white\"/>");
            let cw = 100.0 / gw as f64;
            let ch = 100.0 / gh as f64;
            for y in 0..gh {
                for x in 0..gw {
                    if grid[y][x] {
                        body.push_str(&format!("<rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"black\"/>", x as f64 * cw, y as f64 * ch, cw + 0.05, ch + 0.05));
                    }
                }
            }
            svg_wrap(p.width, p.width as f64 * gh as f64 / gw as f64, &body)
        }
        "landscape" => {
            let mut body = String::from("<rect width=\"100\" height=\"60\" fill=\"white\"/>");
            let sun_x = rng.gen_range(15.0..85.0);
            let sun_y = rng.gen_range(8.0..22.0);
            body.push_str(&format!("<circle cx=\"{:.1}\" cy=\"{:.1}\" r=\"{:.1}\" fill=\"none\" stroke=\"black\" stroke-width=\"1.2\"/>", sun_x, sun_y, rng.gen_range(4.0..8.0)));
            let mut mountain = String::from("M0 50");
            let peak_count = 4;
            for i in 0..peak_count {
                let x0 = i as f64 * 25.0;
                let px = x0 + rng.gen_range(6.0..19.0);
                let py = rng.gen_range(20.0..40.0);
                mountain.push_str(&format!(" L{:.1} {:.1} L{:.1} 50", px, py, x0 + 25.0));
            }
            body.push_str(&format!("<path d=\"{}\" fill=\"none\" stroke=\"black\" stroke-width=\"1\"/>", mountain));
            for i in 0..5 {
                let y = 54.0 + i as f64 * 1.4;
                body.push_str(&format!("<line x1=\"0\" y1=\"{:.1}\" x2=\"100\" y2=\"{:.1}\" stroke=\"black\" stroke-width=\"0.4\"/>", y, y));
            }
            svg_wrap(p.width, p.width as f64 * 0.6, &body)
        }
        "architecture" => {
            let mut body = String::from("<rect width=\"100\" height=\"70\" fill=\"white\"/>");
            body.push_str("<line x1=\"5\" y1=\"62\" x2=\"95\" y2=\"62\" stroke=\"black\" stroke-width=\"1.2\"/>");
            let mut x = 10.0;
            for _ in 0..rng.gen_range(2..5) {
                let w: f64 = rng.gen_range(12.0..26.0);
                let h: f64 = rng.gen_range(20.0..48.0);
                if x + w > 94.0 {
                    break;
                }
                body.push_str(&format!("<rect x=\"{:.1}\" y=\"{:.1}\" width=\"{:.1}\" height=\"{:.1}\" fill=\"none\" stroke=\"black\" stroke-width=\"0.9\"/>", x, 62.0 - h, w, h));
                let rows = (h / 7.0) as u32;
                let cols = (w / 6.0).max(1.0) as u32;
                for r in 0..rows {
                    for c in 0..cols {
                        if rng.gen_bool(0.45) {
                            body.push_str(&format!("<rect x=\"{:.1}\" y=\"{:.1}\" width=\"3\" height=\"3.5\" fill=\"black\"/>", x + 1.5 + c as f64 * 6.0, 62.0 - h + 2.0 + r as f64 * 7.0));
                        }
                    }
                }
                x += w + rng.gen_range(2.0..5.0);
            }
            body.push_str(&format!("<text x=\"5\" y=\"8\" font-size=\"3.5\" fill=\"black\">ARCHITECTURE STUDY (seed {})</text>", p.seed));
            svg_wrap(p.width, p.width as f64 * 0.7, &body)
        }
        "technical-diagram" => {
            let mut body = String::from("<rect width=\"100\" height=\"70\" fill=\"white\"/>");
            let boxes = [(8.0, 24.0, "INPUT"), (38.0, 24.0, "RENDER"), (68.0, 24.0, "PRINT")];
            for (x, y, label) in boxes {
                body.push_str(&format!("<rect x=\"{:.0}\" y=\"{:.0}\" width=\"22\" height=\"16\" fill=\"none\" stroke=\"black\" stroke-width=\"1\"/>", x, y));
                body.push_str(&format!("<text x=\"{:.1}\" y=\"{:.1}\" font-size=\"3.2\" text-anchor=\"middle\" fill=\"black\">{}</text>", x + 11.0, y + 8.5, label));
            }
            body.push_str("<line x1=\"30\" y1=\"32\" x2=\"36\" y2=\"32\" stroke=\"black\" stroke-width=\"1\"/><polygon points=\"36,30 39,32 36,34\" fill=\"black\"/>");
            body.push_str("<line x1=\"60\" y1=\"32\" x2=\"66\" y2=\"32\" stroke=\"black\" stroke-width=\"1\"/><polygon points=\"66,30 69,32 66,34\" fill=\"black\"/>");
            body.push_str(&format!("<text x=\"50\" y=\"60\" font-size=\"3\" text-anchor=\"middle\" fill=\"black\">SIMULATED DIAGRAM (seed {})</text>", p.seed));
            svg_wrap(p.width, p.width as f64 * 0.7, &body)
        }
        "retro-graphics" => {
            let mut body = String::from("<rect width=\"100\" height=\"70\" fill=\"white\"/>");
            for _ in 0..20 {
                let x = rng.gen_range(0.0..100.0);
                let y = rng.gen_range(0.0..35.0);
                body.push_str(&format!("<rect x=\"{:.1}\" y=\"{:.1}\" width=\"0.7\" height=\"0.7\" fill=\"black\"/>", x, y));
            }
            let hz = 35.0;
            body.push_str(&format!("<line x1=\"0\" y1=\"{}\" x2=\"100\" y2=\"{}\" stroke=\"black\" stroke-width=\"0.8\"/>", hz, hz));
            for i in 0..8 {
                let y = hz + (i as f64).powi(2) * 0.55;
                if y < 70.0 {
                    body.push_str(&format!("<line x1=\"0\" y1=\"{:.1}\" x2=\"100\" y2=\"{:.1}\" stroke=\"black\" stroke-width=\"0.4\"/>", y, y));
                }
            }
            for i in -5..=5 {
                body.push_str(&format!("<line x1=\"50\" y1=\"{}\" x2=\"{:.1}\" y2=\"70\" stroke=\"black\" stroke-width=\"0.35\"/>", hz, 50.0 + i as f64 * 12.0));
            }
            svg_wrap(p.width, p.width as f64 * 0.7, &body)
        }
        "generative-art" => {
            let mut body = String::from("<rect width=\"100\" height=\"100\" fill=\"white\"/>");
            let count = 16 + (p.complexity.clamp(0.0, 1.0) * 30.0) as u32;
            for _ in 0..count {
                let x1 = rng.gen_range(0.0..100.0);
                let y1 = rng.gen_range(0.0..100.0);
                let x2 = rng.gen_range(0.0..100.0);
                let y2 = rng.gen_range(0.0..100.0);
                body.push_str(&format!("<line x1=\"{:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"black\" stroke-width=\"{:.2}\"/>", x1, y1, x2, y2, rng.gen_range(0.3..1.8)));
            }
            svg_wrap(p.width, p.width as f64, &body)
        }
        other => return Err(format!("Unknown generator kind: {}", other)),
    };
    Ok(GenOutput::Svg { content: svg })
}

fn gen_blocks(kind: &str, p: &GenParams, rng: &mut ChaCha8Rng) -> Result<GenOutput, String> {
    let blocks: Vec<Value> = match kind {
        "qr" => {
            let id = rng.gen_range(100000..999999);
            let content = format!("https://example.invalid/openprint/{}?seed={}", id, p.seed);
            vec![
                json!({"type": "heading", "text": "SIMULATED QR", "level": 2}),
                json!({"type": "qr", "content": content}),
                json!({"type": "paragraph", "text": format!("FICTIONAL LINK — seed {}", p.seed)}),
            ]
        }
        "receipt" => {
            let items = ["PAPER ROLL", "INK", "MARGIN", "SILENCE", "PIXELS"];
            let mut rows = Vec::new();
            let mut total = 0.0;
            for _ in 0..3 {
                let item = pick(rng, &items);
                let qty = rng.gen_range(1..=3);
                let price = rng.gen_range(1..=19) as f64;
                total += price * qty as f64;
                rows.push(json!([item, qty.to_string(), format!("{:.2}", price * qty as f64)]));
            }
            let order = rng.gen_range(1000..9999);
            vec![
                json!({"type": "heading", "text": "FICTIONAL RECEIPT", "level": 1}),
                json!({"type": "paragraph", "text": "SIMULATED — NOT A REAL TRANSACTION"}),
                json!({"type": "divider"}),
                json!({"type": "table", "columns": ["ITEM", "QTY", "TOTAL"], "rows": rows}),
                json!({"type": "divider"}),
                json!({"type": "paragraph", "text": format!("TOTAL: {:.2}\nORDER #{}", total, order)}),
                json!({"type": "barcode", "content": format!("SIM-{}", order)}),
                json!({"type": "paragraph", "text": format!("Thank you for testing (seed {})", p.seed)}),
            ]
        }
        "boarding-pass" => {
            let names = ["JORDAN LEE", "SAM RIVERA", "ALEX PARKER", "MORGAN TAYLOR"];
            let origins = ["OPN", "EMU", "LOC", "PAP"];
            let dests = ["SIM", "DEM", "GEN", "FIC"];
            let seat = format!("{}{}", rng.gen_range(1..=30), pick(rng, &["A", "B", "C", "D"]));
            let gate = format!("G{}", rng.gen_range(1..=20));
            let flight = format!("OP{}", rng.gen_range(100..999));
            vec![
                json!({"type": "heading", "text": "BOARDING PASS — SPECIMEN", "level": 1}),
                json!({"type": "paragraph", "text": "SPECIMEN — NOT VALID FOR TRAVEL"}),
                json!({"type": "table", "columns": ["PASSENGER", "FROM", "TO", "FLIGHT", "GATE", "SEAT"], "rows": [[pick(rng, &names), pick(rng, &origins), pick(rng, &dests), flight, gate, seat]]}),
                json!({"type": "divider"}),
                json!({"type": "barcode", "content": format!("SPECIMEN-{}-{}", flight, p.seed)}),
                json!({"type": "paragraph", "text": "Fictional document generated by OpenPrint"}),
            ]
        }
        other => return Err(format!("Unknown generator kind: {}", other)),
    };
    Ok(GenOutput::Blocks { blocks })
}

pub fn generate(kind: &str, params: GenParams) -> Result<GenOutput, String> {
    let mut rng = ChaCha8Rng::seed_from_u64(params.seed ^ 0x5eed_1234);
    match kind {
        "maze" | "pixel-art" | "geometric-pattern" | "fractal" | "mandelbrot" | "cellular-automata"
        | "game-of-life" | "landscape" | "architecture" | "technical-diagram" | "retro-graphics"
        | "generative-art" => gen_svg(kind, &params, &mut rng),
        "qr" | "receipt" | "boarding-pass" => gen_blocks(kind, &params, &mut rng),
        _ => gen_text(kind, &params, &mut rng),
    }
}
