//! Bitmap text layout using font8x8 (ASCII only; non-ASCII is replaced with '?').

use crate::render_inputs::{RenderError, RenderOptions, RenderedContent};
use font8x8::{UnicodeFonts, BASIC_FONTS};
use printer_protocol::PackedBitmap;
use serde_json::json;

pub const BODY_SCALE: u32 = 2;
pub const HEADING_SCALE: u32 = 3;
pub const TEXT_MARGIN: u32 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone)]
pub struct StyledLine {
    pub text: String,
    pub scale: u32,
    pub bold: bool,
    pub italic: bool,
    pub align: TextAlign,
    pub rule: bool,
    pub preserve: bool,
}

impl StyledLine {
    pub fn text(text: impl Into<String>) -> Self {
        StyledLine {
            text: text.into(),
            scale: BODY_SCALE,
            bold: false,
            italic: false,
            align: TextAlign::Left,
            rule: false,
            preserve: false,
        }
    }

    pub fn with_scale(mut self, scale: u32) -> Self {
        self.scale = scale;
        self
    }

    pub fn bold(mut self) -> Self {
        self.bold = true;
        self
    }

    pub fn italic(mut self) -> Self {
        self.italic = true;
        self
    }

    pub fn align(mut self, align: TextAlign) -> Self {
        self.align = align;
        self
    }

    pub fn rule(align: TextAlign) -> Self {
        StyledLine { text: String::new(), scale: 1, bold: false, italic: false, align, rule: true, preserve: false }
    }
}

/// Clean text: normalize newlines, expand tabs, strip control chars and replace non-ASCII with '?'.
pub fn sanitize_text(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len());
    for ch in normalized.chars() {
        match ch {
            '\n' => out.push('\n'),
            '\t' => out.push_str("    "),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            '\u{00a0}' => out.push(' '),
            c if c.is_whitespace() => out.push(' '),
            _ => out.push('?'),
        }
    }
    out
}

/// Wrapping at `cols` characters. Supports explicit newlines and splits over-long words.
pub fn wrap_text(text: &str, cols: usize) -> Vec<String> {
    let cols = cols.max(1);
    let clean = sanitize_text(text);
    let mut out = Vec::new();
    for raw_line in clean.split('\n') {
        if raw_line.is_empty() {
            out.push(String::new());
            continue;
        }
        let words: Vec<&str> = raw_line.split(' ').filter(|w| !w.is_empty()).collect();
        if words.is_empty() {
            out.push(String::new());
            continue;
        }
        let mut current = String::new();
        for word in words {
            let word_len = word.chars().count();
            let cur_len = current.chars().count();
            if cur_len == 0 {
                if word_len <= cols {
                    current.push_str(word);
                } else {
                    let chars: Vec<char> = word.chars().collect();
                    for chunk in chars.chunks(cols) {
                        let s: String = chunk.iter().collect();
                        if s.len() >= cols && chunk.len() == cols {
                            out.push(s);
                        } else {
                            current = s;
                        }
                    }
                }
            } else if cur_len + 1 + word_len <= cols {
                current.push(' ');
                current.push_str(word);
            } else {
                out.push(std::mem::take(&mut current));
                if word_len <= cols {
                    current.push_str(word);
                } else {
                    let chars: Vec<char> = word.chars().collect();
                    for (i, chunk) in chars.chunks(cols).enumerate() {
                        let s: String = chunk.iter().collect();
                        if i + 1 < (chars.len() + cols - 1) / cols {
                            out.push(s);
                        } else {
                            current = s;
                        }
                    }
                }
            }
        }
        if !current.is_empty() || out.is_empty() {
            out.push(current);
        }
    }
    out
}

fn set_black(data: &mut [u8], stride: usize, width: u32, height: u32, x: i32, y: i32) {
    if x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
        return;
    }
    let idx = y as usize * stride + (x as usize >> 3);
    if idx < data.len() {
        data[idx] |= 1 << (7 - (x as usize & 7));
    }
}

fn draw_glyph(
    data: &mut [u8],
    stride: usize,
    width: u32,
    height: u32,
    ch: char,
    x: i32,
    y: i32,
    scale: u32,
    bold: bool,
    italic: bool,
) {
    let glyph = BASIC_FONTS
        .get(ch)
        .or_else(|| BASIC_FONTS.get('?'))
        .unwrap_or([0u8; 8]);
    let scale_i = scale.max(1) as i32;
    let passes = if bold { 2 } else { 1 };
    for pass in 0..passes {
        let bold_dx = if pass == 1 { (scale_i / 2).max(1) } else { 0 };
        for row in 0..8i32 {
            let bits = glyph[row as usize];
            let italic_dx = if italic { ((7 - row) * scale_i) / 8 } else { 0 };
            for col in 0..8i32 {
                if bits & (1 << col) != 0 {
                    let px = x + col * scale_i + bold_dx + italic_dx;
                    let py = y + row * scale_i;
                    for dy in 0..scale_i {
                        for dx in 0..scale_i {
                            set_black(data, stride, width, height, px + dx, py + dy);
                        }
                    }
                }
            }
        }
    }
}

fn truncate_bitmap(mut bmp: PackedBitmap, max_rows: Option<u32>) -> PackedBitmap {
    if let Some(max) = max_rows {
        if max > 0 && bmp.height > max {
            let stride = bmp.stride();
            bmp.data.truncate(stride * max as usize);
            bmp.height = max;
        }
    }
    bmp
}

/// Lay out and render styled lines into a 1-bit bitmap of exactly `width_px` width.
pub fn render_styled_lines(
    lines: &[StyledLine],
    width_px: u32,
    margin_px: u32,
    max_rows: Option<u32>,
) -> PackedBitmap {
    let width_px = width_px.max(1);
    let avail = width_px.saturating_sub(margin_px * 2).max(8);
    struct VisualLine {
        text: String,
        scale: u32,
        bold: bool,
        italic: bool,
        align: TextAlign,
        rule: bool,
    }
    let mut visual: Vec<VisualLine> = Vec::new();
    for line in lines {
        if line.rule {
            visual.push(VisualLine {
                text: String::new(),
                scale: line.scale.max(1),
                bold: false,
                italic: false,
                align: line.align,
                rule: true,
            });
            continue;
        }
        let scale = line.scale.max(1);
        let cols = ((avail / (8 * scale)).max(1)) as usize;
        let wrapped_lines: Vec<String> = if line.preserve {
            let clean = sanitize_text(&line.text);
            let mut out = Vec::new();
            for raw in clean.split('\n') {
                let chars: Vec<char> = raw.chars().collect();
                if chars.is_empty() {
                    out.push(String::new());
                } else {
                    for chunk in chars.chunks(cols) {
                        out.push(chunk.iter().collect());
                    }
                }
            }
            out
        } else {
            wrap_text(&line.text, cols)
        };
        for wrapped in wrapped_lines {
            visual.push(VisualLine {
                text: wrapped,
                scale,
                bold: line.bold,
                italic: line.italic,
                align: line.align,
                rule: false,
            });
        }
    }
    if visual.is_empty() {
        visual.push(VisualLine { text: String::new(), scale: BODY_SCALE, bold: false, italic: false, align: TextAlign::Left, rule: false });
    }
    let mut total_height = margin_px * 2;
    for l in &visual {
        if l.rule {
            total_height += 14;
        } else {
            total_height += 8 * l.scale + 4;
        }
    }
    let height = total_height.max(1);
    let stride = (width_px as usize + 7) / 8;
    let mut data = vec![0u8; stride * height as usize];
    let mut y = margin_px as i32;
    for l in &visual {
        if l.rule {
            let yline = y + 5;
            for yy in yline..yline + 2 {
                for x in margin_px as i32..(width_px.saturating_sub(margin_px)) as i32 {
                    set_black(&mut data, stride, width_px, height, x, yy);
                }
            }
            y += 14;
            continue;
        }
        let scale_i = l.scale as i32;
        let text_px = l.text.chars().count() as i32 * 8 * scale_i;
        let margin_i = margin_px as i32;
        let x_start = match l.align {
            TextAlign::Left => margin_i,
            TextAlign::Center => ((width_px as i32 - text_px) / 2).max(margin_i),
            TextAlign::Right => (width_px as i32 - margin_i - text_px).max(margin_i),
        };
        let mut x = x_start;
        for ch in l.text.chars() {
            draw_glyph(&mut data, stride, width_px, height, ch, x, y, l.scale, l.bold, l.italic);
            x += 8 * scale_i;
        }
        y += 8 * scale_i + 4;
    }
    truncate_bitmap(
        PackedBitmap { width: width_px, height, data },
        max_rows,
    )
}

pub fn render_text_content(
    text: &str,
    options: &RenderOptions,
    scale: u32,
    bold: bool,
    italic: bool,
    align: TextAlign,
) -> Result<RenderedContent, RenderError> {
    if options.width_px == 0 {
        return Err(RenderError::InvalidInput("width_px must be greater than 0".into()));
    }
    let lines: Vec<StyledLine> = text
        .split('\n')
        .map(|line| StyledLine {
            text: line.to_string(),
            scale,
            bold,
            italic,
            align,
            rule: false,
            preserve: false,
        })
        .collect();
    let bitmap = render_styled_lines(&lines, options.width_px, TEXT_MARGIN, options.max_rows);
    let preview: String = text.chars().take(500).collect();
    Ok(RenderedContent::new(
        bitmap,
        Some(preview),
        json!({
            "format": "text",
            "scale": scale,
            "lines": lines.len(),
        }),
    ))
}

pub fn render_text(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    render_text_content(text, options, BODY_SCALE, false, false, TextAlign::Left)
}
