//! Document rendering dispatchers: text, markdown, HTML, SVG, images, PDFs, office
//! formats, QR/barcodes, compositions and URL fetching with SSRF protection.

use crate::render_inputs::{
    detect_content_type, ContentType, RenderError, RenderOptions, RenderedContent,
};
use crate::text::{render_styled_lines, render_text, render_text_content, StyledLine, TextAlign, BODY_SCALE, HEADING_SCALE, TEXT_MARGIN};
use base64::Engine;
use printer_protocol::PackedBitmap;
use printer_raster::{
    bitmap_to_gray, crop_gray, encode_png_bitmap, load_image_bytes, process_gray_image, resize_gray, rotate_gray, scale_to_width,
    trim_whitespace, GrayImage, ResampleMode,
};
use pulldown_cmark::{Event, Parser, Tag, TagEnd};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Cursor;
use std::path::Path;
use std::time::Duration;

fn truncate_content(mut content: RenderedContent, max_rows: Option<u32>) -> RenderedContent {
    if let Some(max) = max_rows {
        if max > 0 && content.bitmap.height > max {
            let stride = content.bitmap.stride();
            content.bitmap.data.truncate(stride * max as usize);
            content.bitmap.height = max;
            content.height_px = max;
        }
    }
    content
}

fn bitmap_from_gray(
    gray: &GrayImage,
    options: &RenderOptions,
    preview: Option<String>,
    mut meta: Value,
) -> Result<RenderedContent, RenderError> {
    let settings = options.raster_settings(None);
    let result = process_gray_image(gray, &settings).map_err(RenderError::InvalidInput)?;
    let max_rows = options.max_rows;
    if let Some(max) = max_rows {
        if max > 0 && result.bitmap.height > max {
            meta["truncated_rows"] = json!(max);
        }
    }
    let content = RenderedContent::new(result.bitmap, preview, meta);
    Ok(truncate_content(content, max_rows))
}

fn gray_to_rendered(
    gray: &GrayImage,
    options: &RenderOptions,
    target_width: Option<u32>,
    preview: Option<String>,
    mut meta: Value,
) -> Result<RenderedContent, RenderError> {
    let settings = options.raster_settings(target_width);
    let result = process_gray_image(gray, &settings).map_err(RenderError::InvalidInput)?;
    meta["width_px"] = json!(result.bitmap.width);
    meta["height_px"] = json!(result.bitmap.height);
    let content = RenderedContent::new(result.bitmap, preview, meta);
    Ok(truncate_content(content, options.max_rows))
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

fn is_blank(lines: &[StyledLine]) -> bool {
    lines.last().map(|l| l.text.trim().is_empty() && !l.rule).unwrap_or(false)
}

struct ListState {
    ordered: bool,
    next: u64,
}

fn render_markdown_lines(md: &str) -> Vec<StyledLine> {
    let parser = Parser::new(md);
    let mut lines: Vec<StyledLine> = Vec::new();
    let mut current = String::new();
    let mut scale = BODY_SCALE;
    let mut bold = false;
    let mut italic = false;
    let mut strong_depth = 0i32;
    let mut em_depth = 0i32;
    let mut quote_depth = 0usize;
    let mut item_depth = 0usize;
    let mut lists: Vec<ListState> = Vec::new();
    let mut in_code = false;
    let mut table_mode = false;
    let mut in_cell = false;
    let mut cells: Vec<String> = Vec::new();
    let mut cell_buf = String::new();

    let flush = |lines: &mut Vec<StyledLine>,
                 current: &mut String,
                 scale: u32,
                 bold: bool,
                 italic: bool,
                 quote_depth: usize| {
        let trimmed = current.trim_end().to_string();
        if !trimmed.trim().is_empty() {
            let text = if quote_depth > 0 {
                format!("{}> {}", "  ".repeat(quote_depth.saturating_sub(1)), trimmed)
            } else {
                trimmed
            };
            lines.push(StyledLine {
                text,
                scale,
                bold,
                italic,
                align: TextAlign::Left,
                rule: false,
                preserve: false,
            });
        }
        current.clear();
    };

    for event in parser {
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => {}
                Tag::Heading { .. } => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    scale = HEADING_SCALE;
                    bold = true;
                }
                Tag::BlockQuote(_) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    quote_depth += 1;
                }
                Tag::CodeBlock(_) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    in_code = true;
                }
                Tag::List(start) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    lists.push(ListState { ordered: start.is_some(), next: start.unwrap_or(1) });
                }
                Tag::Item => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    item_depth += 1;
                    let indent = "  ".repeat(lists.len().saturating_sub(1));
                    let marker = match lists.last_mut() {
                        Some(list) if list.ordered => {
                            let n = list.next;
                            list.next += 1;
                            format!("{}. ", n)
                        }
                        _ => "- ".to_string(),
                    };
                    current.push_str(&indent);
                    current.push_str(&marker);
                    scale = BODY_SCALE;
                    bold = false;
                    italic = false;
                }
                Tag::Emphasis => {
                    em_depth += 1;
                    italic = true;
                }
                Tag::Strong => {
                    strong_depth += 1;
                    bold = true;
                }
                Tag::Table(_) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    table_mode = true;
                    cells.clear();
                    cell_buf.clear();
                    in_cell = false;
                }
                Tag::TableHead | Tag::TableRow => {
                    cells.clear();
                    if table_mode {
                        flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    }
                }
                Tag::TableCell => {
                    in_cell = true;
                    cell_buf.clear();
                }
                _ => {}
            },
            Event::End(tag_end) => match tag_end {
                TagEnd::Paragraph => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    if item_depth == 0 && !is_blank(&lines) && !lines.is_empty() {
                        lines.push(StyledLine::text(""));
                    }
                }
                TagEnd::Heading(_) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    scale = BODY_SCALE;
                    bold = strong_depth > 0;
                    if item_depth == 0 && !lines.is_empty() {
                        lines.push(StyledLine::text(""));
                    }
                }
                TagEnd::BlockQuote(_) => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    quote_depth = quote_depth.saturating_sub(1);
                    if !is_blank(&lines) && !lines.is_empty() {
                        lines.push(StyledLine::text(""));
                    }
                }
                TagEnd::CodeBlock => {
                    in_code = false;
                    if item_depth == 0 && !lines.is_empty() && !is_blank(&lines) {
                        lines.push(StyledLine::text(""));
                    }
                }
                TagEnd::List(_) => {
                    lists.pop();
                    if lists.is_empty() && !is_blank(&lines) && !lines.is_empty() {
                        lines.push(StyledLine::text(""));
                    }
                }
                TagEnd::Item => {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                    item_depth = item_depth.saturating_sub(1);
                }
                TagEnd::Emphasis => {
                    em_depth = (em_depth - 1).max(0);
                    italic = em_depth > 0;
                }
                TagEnd::Strong => {
                    strong_depth = (strong_depth - 1).max(0);
                    bold = strong_depth > 0;
                }
                TagEnd::TableCell => {
                    in_cell = false;
                    cells.push(cell_buf.trim().to_string());
                    cell_buf.clear();
                }
                TagEnd::TableRow => {
                    if table_mode {
                        lines.push(StyledLine::text(cells.join(" | ")));
                    }
                    cells.clear();
                }
                TagEnd::TableHead => {
                    if table_mode && !cells.is_empty() {
                        lines.push(StyledLine::text(cells.join(" | ")));
                        let widths: Vec<usize> = cells.iter().map(|c| c.chars().count().max(3)).collect();
                        lines.push(StyledLine::text(
                            widths.iter().map(|w| "-".repeat(*w)).collect::<Vec<_>>().join("-+-"),
                        ));
                    }
                    cells.clear();
                }
                TagEnd::Table => {
                    table_mode = false;
                    cells.clear();
                    in_cell = false;
                }
                _ => {}
            },
            Event::Text(text) => {
                if in_cell {
                    cell_buf.push_str(&text);
                } else if in_code {
                    let clean = crate::text::sanitize_text(&text);
                    for line in clean.split('\n') {
                        lines.push(StyledLine {
                            text: line.to_string(),
                            scale: BODY_SCALE,
                            bold: false,
                            italic: false,
                            align: TextAlign::Left,
                            rule: false,
                            preserve: true,
                        });
                    }
                } else if !table_mode {
                    current.push_str(&text);
                }
            }
            Event::Code(code) => {
                if in_cell {
                    cell_buf.push_str(&code);
                } else {
                    current.push_str(&code);
                }
            }
            Event::Html(html) | Event::InlineHtml(html) => {
                let stripped = strip_html(&html);
                if in_cell {
                    cell_buf.push_str(&stripped);
                } else {
                    current.push_str(&stripped);
                }
            }
            Event::SoftBreak => {
                if in_cell {
                    cell_buf.push(' ');
                } else {
                    current.push(' ');
                }
            }
            Event::HardBreak => {
                if in_cell {
                    cell_buf.push('\n');
                } else {
                    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                }
            }
            Event::Rule => {
                flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
                lines.push(StyledLine::rule(TextAlign::Left));
            }
            Event::TaskListMarker(checked) => {
                current.push_str(if checked { "[x] " } else { "[ ] " });
            }
            _ => {}
        }
    }
    flush(&mut lines, &mut current, scale, bold, italic, quote_depth);
    while lines.last().map(|l| l.text.is_empty() && !l.rule).unwrap_or(false) {
        lines.pop();
    }
    lines
}

pub fn render_markdown(md: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let lines = render_markdown_lines(md);
    let bitmap = render_styled_lines(&lines, options.width_px, TEXT_MARGIN, options.max_rows);
    let preview: String = md.chars().take(500).collect();
    Ok(RenderedContent::new(
        bitmap,
        Some(preview),
        json!({"format": "markdown", "lines": lines.len()}),
    ))
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let end = after.find(';').filter(|&e| e <= 12);
        if let Some(end) = end {
            let entity = &after[1..end];
            let replacement: Option<String> = match entity {
                "amp" => Some("&".into()),
                "lt" => Some("<".into()),
                "gt" => Some(">".into()),
                "quot" => Some("\"".into()),
                "apos" | "#39" => Some("'".into()),
                "nbsp" => Some(" ".into()),
                "ndash" => Some("-".into()),
                "mdash" => Some("-".into()),
                "hellip" => Some("...".into()),
                "copy" => Some("(c)".into()),
                "reg" => Some("(R)".into()),
                "trade" => Some("TM".into()),
                e if e.starts_with("#x") || e.starts_with("#X") => {
                    u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32).map(|c| {
                        if c.is_ascii() { c.to_string() } else { "?".into() }
                    })
                }
                e if e.starts_with('#') => e[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| if c.is_ascii() { c.to_string() } else { "?".into() }),
                _ => None,
            };
            if let Some(rep) = replacement {
                out.push_str(&rep);
                rest = &after[end + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &rest[1..];
    }
    out.push_str(rest);
    out
}

pub fn strip_html(html: &str) -> String {
    let script_re = Regex::new(r"(?is)<(script|style|noscript|head)[^>]*>.*?</(script|style|noscript|head)>").unwrap();
    let mut s = script_re.replace_all(html, " ").to_string();
    let br_re = Regex::new(r"(?i)<br\s*/?>").unwrap();
    s = br_re.replace_all(&s, "\n").to_string();
    let li_re = Regex::new(r"(?i)<li[^>]*>").unwrap();
    s = li_re.replace_all(&s, "\n- ").to_string();
    let block_re = Regex::new(
        r"(?i)</?(p|div|section|article|header|footer|main|h[1-6]|li|tr|table|ul|ol|blockquote|pre|hr|figure|figcaption)(\s[^>]*)?>",
    )
    .unwrap();
    s = block_re.replace_all(&s, "\n").to_string();
    let td_re = Regex::new(r"(?i)</t[dh]\s*>").unwrap();
    s = td_re.replace_all(&s, " | ").to_string();
    let tag_re = Regex::new(r"(?is)<[^>]+>").unwrap();
    s = tag_re.replace_all(&s, " ").to_string();
    s = decode_entities(&s);
    let mut out_lines: Vec<String> = Vec::new();
    let mut blank_count = 0;
    for line in s.lines() {
        let clean: String = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            blank_count += 1;
            if blank_count <= 2 && !out_lines.is_empty() && out_lines.last().map(|l| !l.is_empty()).unwrap_or(false) {
                out_lines.push(String::new());
            }
        } else {
            blank_count = 0;
            out_lines.push(clean);
        }
    }
    while out_lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        out_lines.pop();
    }
    out_lines.join("\n")
}

fn extract_title(html: &str) -> Option<String> {
    let re = Regex::new(r"(?is)<title[^>]*>(.*?)</title>").ok()?;
    let cap = re.captures(html)?;
    let title = strip_html(cap.get(1)?.as_str());
    let t = title.trim().to_string();
    if t.is_empty() { None } else { Some(t) }
}

pub fn render_html(html: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let title = extract_title(html);
    let body = strip_html(html);
    let text = match &title {
        Some(t) if !body.starts_with(t.as_str()) => format!("{}\n\n{}", t, body),
        _ => body,
    };
    let mut content = render_text(&text, options)?;
    content.meta = json!({"format": "html", "title": title, "chars": text.chars().count()});
    Ok(content)
}

// ---------------------------------------------------------------------------
// SVG
// ---------------------------------------------------------------------------

pub fn render_svg(svg_bytes: &[u8], options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let mut opt = resvg::usvg::Options::default();
    opt.fontdb_mut().load_system_fonts();
    let tree = resvg::usvg::Tree::from_data(svg_bytes, &opt)
        .map_err(|e| RenderError::InvalidInput(format!("Invalid SVG: {}", e)))?;
    let size = tree.size();
    let svg_w = size.width();
    let svg_h = size.height();
    if svg_w <= 0.0 || svg_h <= 0.0 {
        return Err(RenderError::InvalidInput("SVG has zero dimensions".into()));
    }
    let target_w = options.width_px.max(1);
    let scale = target_w as f32 / svg_w;
    let target_h = ((svg_h * scale).ceil() as u32).max(1);
    if target_h > 100_000 {
        return Err(RenderError::LimitExceeded("SVG renders to an unreasonable height".into()));
    }
    let mut pixmap = resvg::tiny_skia::Pixmap::new(target_w, target_h)
        .ok_or_else(|| RenderError::Internal("Failed to allocate SVG pixmap".into()))?;
    pixmap.fill(resvg::tiny_skia::Color::WHITE);
    resvg::render(
        &tree,
        resvg::tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    let rgba = pixmap.take();
    let gray = printer_raster::from_rgba(&rgba, target_w, target_h).map_err(RenderError::Internal)?;
    let content = bitmap_from_gray(
        &gray,
        options,
        None,
        json!({"format": "svg", "svg_width": svg_w, "svg_height": svg_h, "width_px": target_w, "height_px": target_h}),
    )?;
    Ok(content)
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

pub fn render_image_bytes(bytes: &[u8], options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let gray = load_image_bytes(bytes).map_err(RenderError::InvalidInput)?;
    let original_w = gray.width;
    let original_h = gray.height;
    let target_w = options.width_px.max(1);
    let content = gray_to_rendered(
        &gray,
        options,
        Some(target_w),
        None,
        json!({"format": "image", "original_width": original_w, "original_height": original_h}),
    )?;
    Ok(content)
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PdfMode {
    Original,
    Reflow,
    Poster,
    Section,
}

impl Default for PdfMode {
    fn default() -> Self {
        PdfMode::Original
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PageSelection(pub String);

impl PageSelection {
    pub fn new(spec: impl Into<String>) -> Self {
        PageSelection(spec.into())
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct CropRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOptions {
    #[serde(flatten)]
    pub render: RenderOptions,
    #[serde(default)]
    pub pages: Option<PageSelection>,
    #[serde(default)]
    pub mode: PdfMode,
    #[serde(default)]
    pub rotate_deg: i32,
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default)]
    pub crop: Option<CropRect>,
    #[serde(default)]
    pub whitespace_removal: bool,
    #[serde(default)]
    pub page_numbers: bool,
    #[serde(default = "default_true")]
    pub separators: bool,
}

fn default_zoom() -> f64 {
    1.0
}
fn default_true() -> bool {
    true
}

impl Default for PdfOptions {
    fn default() -> Self {
        PdfOptions {
            render: RenderOptions::default(),
            pages: None,
            mode: PdfMode::Original,
            rotate_deg: 0,
            zoom: 1.0,
            crop: None,
            whitespace_removal: false,
            page_numbers: false,
            separators: true,
        }
    }
}

/// Parse page selection strings like "1-3,5" (1-based, inclusive). Empty/all selects all pages.
pub fn parse_page_selection(spec: Option<&str>, total_pages: u32) -> Result<Vec<u32>, RenderError> {
    let Some(spec) = spec else {
        return Ok((1..=total_pages).collect());
    };
    let spec = spec.trim();
    if spec.is_empty() || spec.eq_ignore_ascii_case("all") {
        return Ok((1..=total_pages).collect());
    }
    let mut pages = Vec::new();
    for part in spec.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((a, b)) = part.split_once('-') {
            let start: u32 = a.trim().parse().map_err(|_| RenderError::InvalidInput(format!("Invalid page range '{}'", part)))?;
            let end_s = b.trim();
            let end: u32 = if end_s.is_empty() {
                total_pages
            } else {
                end_s.parse().map_err(|_| RenderError::InvalidInput(format!("Invalid page range '{}'", part)))?
            };
            if start == 0 || end == 0 || start > end || end > total_pages {
                return Err(RenderError::InvalidInput(format!(
                    "Page range '{}' is out of bounds (document has {} page(s))",
                    part, total_pages
                )));
            }
            for p in start..=end {
                if !pages.contains(&p) {
                    pages.push(p);
                }
            }
        } else {
            let p: u32 = part.parse().map_err(|_| RenderError::InvalidInput(format!("Invalid page number '{}'", part)))?;
            if p == 0 || p > total_pages {
                return Err(RenderError::InvalidInput(format!(
                    "Page {} is out of bounds (document has {} page(s))",
                    p, total_pages
                )));
            }
            if !pages.contains(&p) {
                pages.push(p);
            }
        }
    }
    if pages.is_empty() {
        return Err(RenderError::InvalidInput("No pages selected".into()));
    }
    Ok(pages)
}

const PDF_MAX_PAGES: u32 = 50;
const PDF_MAX_ROWS: u32 = 4000;

fn find_pdftoppm() -> Option<String> {
    let candidates = [
        "/opt/homebrew/bin/pdftoppm",
        "/usr/local/bin/pdftoppm",
        "/usr/bin/pdftoppm",
    ];
    for c in candidates {
        if Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    if std::process::Command::new("pdftoppm").arg("-v").output().is_ok() {
        return Some("pdftoppm".into());
    }
    None
}

pub fn render_pdf(bytes: &[u8], options: &PdfOptions) -> Result<RenderedContent, RenderError> {
    if bytes.len() < 4 || &bytes[..4] != b"%PDF" {
        // Some PDFs have a BOM or offset; still try lopdf.
    }
    let doc = match lopdf::Document::load_mem(bytes) {
        Ok(d) => d,
        Err(e) => {
            let msg = e.to_string();
            if msg.to_lowercase().contains("encrypt") || msg.to_lowercase().contains("password") {
                return Err(RenderError::PasswordRequired);
            }
            return Err(RenderError::InvalidInput(format!("Failed to parse PDF: {}", msg)));
        }
    };
    if doc.is_encrypted() || doc.trailer.get(b"Encrypt").is_ok() {
        return Err(RenderError::PasswordRequired);
    }
    let page_map = doc.get_pages();
    let total_pages = page_map.len() as u32;
    if total_pages == 0 {
        return Err(RenderError::InvalidInput("PDF has no pages".into()));
    }
    let selected = parse_page_selection(options.pages.as_ref().map(|p| p.0.as_str()), total_pages)?;
    if selected.len() as u32 > PDF_MAX_PAGES {
        return Err(RenderError::LimitExceeded(format!(
            "Selected {} pages exceeds the {}-page limit; use a page range",
            selected.len(),
            PDF_MAX_PAGES
        )));
    }
    let max_rows = options.render.max_rows.unwrap_or(PDF_MAX_ROWS);

    if options.mode == PdfMode::Reflow {
        let mut parts: Vec<String> = Vec::new();
        for &page in &selected {
            let text = doc
                .extract_text(&[page])
                .map_err(|e| RenderError::InvalidInput(format!("PDF text extraction failed: {}", e)))?;
            let mut part = String::new();
            if options.page_numbers {
                part.push_str(&format!("Page {}\n", page));
            }
            part.push_str(text.trim());
            parts.push(part);
        }
        let joined = parts.join(if options.separators { "\n\n---\n\n" } else { "\n\n" });
        let mut render_opts = options.render.clone();
        render_opts.max_rows = Some(max_rows);
        let mut content = render_text(&joined, &render_opts)?;
        content.meta = json!({
            "format": "pdf",
            "mode": "reflow",
            "total_pages": total_pages,
            "pages": selected,
        });
        return Ok(content);
    }

    let pdftoppm = find_pdftoppm().ok_or(RenderError::PdftoppmMissing)?;
    let tmp = tempfile::tempdir().map_err(|e| RenderError::Internal(format!("tempdir failed: {}", e)))?;
    let pdf_path = tmp.path().join("input.pdf");
    std::fs::write(&pdf_path, bytes).map_err(|e| RenderError::Internal(format!("Failed to write temp PDF: {}", e)))?;
    let width_px = options.render.width_px.max(1);
    let dpi = (150.0 * options.zoom.clamp(0.25, 4.0)).round().max(36.0) as u32;
    let mut page_grays: Vec<GrayImage> = Vec::new();
    for &page in &selected {
        let prefix = tmp.path().join(format!("page-{}", page));
        let prefix_str = prefix.to_string_lossy().to_string();
        let output = std::process::Command::new(&pdftoppm)
            .args([
                "-f",
                &page.to_string(),
                "-l",
                &page.to_string(),
                "-r",
                &dpi.to_string(),
                "-gray",
                "-png",
                "-singlefile",
                &pdf_path.to_string_lossy(),
                &prefix_str,
            ])
            .output()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    RenderError::PdftoppmMissing
                } else {
                    RenderError::Internal(format!("Failed to run pdftoppm: {}", e))
                }
            })?;
        if !output.status.success() {
            return Err(RenderError::InvalidInput(format!(
                "pdftoppm failed for page {}: {}",
                page,
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        let png_path = prefix.with_extension("png");
        let png = std::fs::read(&png_path)
            .map_err(|e| RenderError::InvalidInput(format!("pdftoppm did not produce page {}: {}", page, e)))?;
        let mut gray = load_image_bytes(&png).map_err(RenderError::InvalidInput)?;
        gray = scale_to_width(&gray, width_px, ResampleMode::Bilinear).map_err(RenderError::InvalidInput)?;
        if options.rotate_deg % 360 != 0 {
            gray = rotate_gray(&gray, options.rotate_deg).map_err(RenderError::InvalidInput)?;
        }
        if let Some(crop) = &options.crop {
            gray = crop_gray(&gray, crop.x as i32, crop.y as i32, crop.width, crop.height);
        }
        if options.whitespace_removal {
            gray = trim_whitespace(&gray, 0, 250);
            if gray.width != width_px {
                gray = scale_to_width(&gray, width_px, ResampleMode::Bilinear).map_err(RenderError::InvalidInput)?;
            }
        }
        if options.page_numbers {
            let label_opts = options.render.with_width(width_px);
            let label = render_text(&format!("Page {}", page), &label_opts)?;
            let label_gray = bitmap_to_gray(&label.bitmap, 255, 0);
            let strip = printer_raster::compose_vertical(&[label_gray, gray], width_px, 4, 255)
                .map_err(RenderError::InvalidInput)?;
            page_grays.push(strip);
        } else {
            page_grays.push(gray);
        }
    }

    if options.mode == PdfMode::Poster {
        let tile_height: u32 = 512;
        let mut tiles: Vec<GrayImage> = Vec::new();
        for page in &page_grays {
            let mut y = 0;
            while y < page.height {
                let h = (page.height - y).min(tile_height);
                tiles.push(crop_gray(page, 0, y as i32, page.width, h));
                y += tile_height;
            }
        }
        page_grays = tiles;
    }

    let gap = if options.separators { 20 } else { 0 };
    let combined = printer_raster::compose_vertical(&page_grays, width_px, gap, 255)
        .map_err(RenderError::InvalidInput)?;
    if combined.height > max_rows {
        return Err(RenderError::LimitExceeded(format!(
            "Rendered PDF is {} rows, exceeding the {} row limit",
            combined.height, max_rows
        )));
    }
    let settings = options.render.raster_settings(None);
    let result = process_gray_image(&combined, &settings).map_err(RenderError::InvalidInput)?;
    Ok(RenderedContent::new(
        result.bitmap,
        None,
        json!({
            "format": "pdf",
            "mode": format!("{:?}", options.mode).to_lowercase(),
            "total_pages": total_pages,
            "pages": selected,
            "page_count": selected.len(),
        }),
    ))
}

// ---------------------------------------------------------------------------
// Office / structured text
// ---------------------------------------------------------------------------

pub fn render_docx(bytes: &[u8], options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| RenderError::InvalidInput(format!("Invalid DOCX archive: {}", e)))?;
    let mut xml = String::new();
    {
        use std::io::Read;
        let mut file = archive
            .by_name("word/document.xml")
            .map_err(|_| RenderError::InvalidInput("DOCX is missing word/document.xml".into()))?;
        file.read_to_string(&mut xml)
            .map_err(|e| RenderError::InvalidInput(format!("Failed to read DOCX XML: {}", e)))?;
    }
    let mut reader = quick_xml::Reader::from_str(&xml);
    let mut buf = Vec::new();
    let mut text = String::new();
    let mut in_text = false;
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"t" {
                    in_text = true;
                }
            }
            Ok(quick_xml::events::Event::End(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"t" {
                    in_text = false;
                } else if name.as_ref() == b"p" {
                    text.push('\n');
                } else if name.as_ref() == b"tr" {
                    text.push('\n');
                } else if name.as_ref() == b"tc" {
                    text.push_str(" | ");
                }
            }
            Ok(quick_xml::events::Event::Empty(e)) => {
                let name = e.local_name();
                if name.as_ref() == b"br" {
                    text.push('\n');
                } else if name.as_ref() == b"tab" {
                    text.push('\t');
                }
            }
            Ok(quick_xml::events::Event::Text(e)) => {
                if in_text {
                    let t = e.unescape().map_err(|er| RenderError::InvalidInput(format!("DOCX XML error: {}", er)))?;
                    text.push_str(&t);
                }
            }
            Ok(quick_xml::events::Event::Eof) => break,
            Err(e) => return Err(RenderError::InvalidInput(format!("DOCX XML parse error: {}", e))),
            _ => {}
        }
        buf.clear();
    }
    let mut content = render_text(&text, options)?;
    content.meta = json!({"format": "docx", "chars": text.chars().count()});
    Ok(content)
}

pub fn strip_rtf(rtf: &str) -> String {
    let bytes = rtf.as_bytes();
    let mut out = String::new();
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'{' || b == b'}' {
            i += 1;
            continue;
        }
        if b == b'\\' {
            i += 1;
            if i >= bytes.len() {
                break;
            }
            let c = bytes[i];
            if c == b'\\' || c == b'{' || c == b'}' {
                out.push(c as char);
                i += 1;
                continue;
            }
            if c == b'\'' {
                if i + 2 < bytes.len() {
                    if let Ok(v) = u8::from_str_radix(&rtf[i + 1..i + 3], 16) {
                        out.push(if v < 128 { v as char } else { '?' });
                    }
                    i += 3;
                    continue;
                }
                i += 1;
                continue;
            }
            if !c.is_ascii_alphabetic() {
                // Control symbol (\~, \-, \*, etc.)
                i += 1;
                continue;
            }
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                i += 1;
            }
            let word = &rtf[start..i];
            let mut sign = 1i32;
            if i < bytes.len() && bytes[i] == b'-' {
                sign = -1;
                i += 1;
            }
            let num_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let num: Option<i32> = if i > num_start {
                rtf[num_start..i].parse::<i32>().ok().map(|n| n * sign)
            } else {
                None
            };
            if i < bytes.len() && bytes[i] == b' ' {
                i += 1;
            }
            match word {
                "par" | "line" => out.push('\n'),
                "tab" => out.push('\t'),
                "u" => {
                    if let Some(n) = num {
                        let cp = if n < 0 { (n + 65536) as u32 } else { n as u32 };
                        let ch = char::from_u32(cp).unwrap_or('?');
                        out.push(if ch.is_ascii() { ch } else { '?' });
                    }
                    // skip replacement character if present
                    if i < bytes.len() && bytes[i] == b'?' {
                        i += 1;
                    }
                }
                _ => {}
            }
            continue;
        }
        if b == b'\n' || b == b'\r' {
            i += 1;
            continue;
        }
        if b.is_ascii() {
            out.push(b as char);
        } else if let Some(ch) = rtf[i..].chars().next() {
            out.push(if ch.is_ascii() || ch == '?' { ch } else { '?' });
            i += ch.len_utf8();
            continue;
        }
        i += 1;
    }
    out
}

pub fn render_rtf(bytes: &[u8], options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let text = strip_rtf(&String::from_utf8_lossy(bytes));
    let mut content = render_text(&text, options)?;
    content.meta = json!({"format": "rtf", "chars": text.chars().count()});
    Ok(content)
}

fn data_to_string(d: &calamine::Data) -> String {
    match d {
        calamine::Data::Empty => String::new(),
        calamine::Data::Int(i) => i.to_string(),
        calamine::Data::Float(f) => {
            if f.fract() == 0.0 {
                format!("{}", *f as i64)
            } else {
                format!("{}", f)
            }
        }
        calamine::Data::String(s) => s.clone(),
        calamine::Data::Bool(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        calamine::Data::DateTime(dt) => format!("{}", dt.as_f64()),
        calamine::Data::DateTimeIso(s) => s.clone(),
        calamine::Data::DurationIso(s) => s.clone(),
        calamine::Data::Error(e) => format!("{:?}", e),
    }
}

pub fn render_xlsx(bytes: &[u8], options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    use calamine::Reader;
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(bytes.to_vec()))
        .map_err(|e| RenderError::InvalidInput(format!("Invalid XLSX workbook: {}", e)))?;
    let names = wb.sheet_names();
    let first = names.first().cloned().ok_or_else(|| RenderError::InvalidInput("Workbook has no sheets".into()))?;
    let range = wb
        .worksheet_range(&first)
        .map_err(|e| RenderError::InvalidInput(format!("Failed to read sheet: {}", e)))?;
    let mut lines: Vec<String> = Vec::new();
    for row in range.rows().take(1000) {
        let cells: Vec<String> = row.iter().map(data_to_string).collect();
        let mut trimmed = cells;
        while trimmed.last().map(|c| c.is_empty()).unwrap_or(false) {
            trimmed.pop();
        }
        if !trimmed.is_empty() {
            lines.push(trimmed.join(" | "));
        }
    }
    let text = lines.join("\n");
    let mut content = render_text(&text, options)?;
    content.meta = json!({"format": "xlsx", "sheet": first, "rows": lines.len()});
    Ok(content)
}

fn parse_delimited(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == delimiter {
            row.push(std::mem::take(&mut field));
        } else if c == '\n' {
            row.push(std::mem::take(&mut field));
            if !(row.len() == 1 && row[0].trim().is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else if c == '\r' {
            // ignore
        } else {
            field.push(c);
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if !(row.len() == 1 && row[0].trim().is_empty()) {
            rows.push(row);
        }
    }
    rows
}

pub fn render_csv(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let rows = parse_delimited(text, ',');
    let lines: Vec<String> = rows
        .iter()
        .map(|r| {
            let mut r = r.clone();
            while r.last().map(|c| c.trim().is_empty()).unwrap_or(false) {
                r.pop();
            }
            r.join(" | ")
        })
        .collect();
    let joined = lines.join("\n");
    let mut content = render_text(&joined, options)?;
    content.meta = json!({"format": "csv", "rows": lines.len()});
    Ok(content)
}

pub fn render_tsv(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let rows = parse_delimited(text, '\t');
    let lines: Vec<String> = rows.iter().map(|r| r.join(" | ")).collect();
    let joined = lines.join("\n");
    let mut content = render_text(&joined, options)?;
    content.meta = json!({"format": "tsv", "rows": lines.len()});
    Ok(content)
}

pub fn render_json(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let pretty = match serde_json::from_str::<Value>(text) {
        Ok(v) => serde_json::to_string_pretty(&v).unwrap_or_else(|_| text.to_string()),
        Err(_) => text.to_string(),
    };
    let mut content = render_text(&pretty, options)?;
    content.meta = json!({"format": "json"});
    Ok(content)
}

// ---------------------------------------------------------------------------
// QR and Barcode
// ---------------------------------------------------------------------------

pub fn render_qr(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    if text.is_empty() {
        return Err(RenderError::InvalidInput("QR content cannot be empty".into()));
    }
    let code = qrcode::QrCode::new(text.as_bytes())
        .map_err(|e| RenderError::InvalidInput(format!("Failed to encode QR code: {}", e)))?;
    let n = code.width() as u32;
    let colors = code.to_colors();
    let total_modules = n + 8; // 4-module quiet zone on each side
    let width_px = options.width_px.max(1);
    let mut scale = (width_px / total_modules).max(1);
    if scale < 4 && 4 * total_modules <= width_px {
        scale = 4;
    }
    let qr_size = total_modules * scale;
    let height = qr_size;
    if let Some(max) = options.max_rows {
        if max > 0 && height > max {
            return Err(RenderError::LimitExceeded(format!("QR code height {} exceeds {} rows", height, max)));
        }
    }
    let bitmap_w = width_px.max(qr_size);
    let stride = (bitmap_w as usize + 7) / 8;
    let mut data = vec![0u8; stride * height as usize];
    let x_offset = (bitmap_w.saturating_sub(qr_size)) / 2;
    let y_offset = 0u32;
    for my in 0..n {
        for mx in 0..n {
            let idx = (my * n + mx) as usize;
            if colors.get(idx) == Some(&qrcode::types::Color::Dark) {
                let px0 = x_offset + (mx + 4) * scale;
                let py0 = y_offset + (my + 4) * scale;
                for dy in 0..scale {
                    let py = py0 + dy;
                    let row = py as usize * stride;
                    for dx in 0..scale {
                        let px = px0 + dx;
                        data[row + (px as usize >> 3)] |= 1 << (7 - (px as usize & 7));
                    }
                }
            }
        }
    }
    let bitmap = PackedBitmap { width: bitmap_w, height, data };
    Ok(RenderedContent::new(
        bitmap,
        None,
        json!({"format": "qr", "modules": n, "scale": scale, "quiet_zone": 4, "content_length": text.len()}),
    ))
}

const CODE128_PATTERNS: [&str; 107] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

/// Encode text as Code 128B module widths (bar/space alternation starting with a bar).
pub fn code128b_modules(text: &str) -> Result<Vec<bool>, RenderError> {
    if text.is_empty() {
        return Err(RenderError::InvalidInput("Barcode content cannot be empty".into()));
    }
    let mut values: Vec<u8> = Vec::with_capacity(text.len() + 3);
    for ch in text.chars() {
        let code = ch as u32;
        if !(32..=126).contains(&code) {
            return Err(RenderError::InvalidInput(format!(
                "Code 128B only supports printable ASCII (32-126); unsupported character '{}'",
                ch
            )));
        }
        values.push((code - 32) as u8);
    }
    let mut symbols: Vec<u8> = Vec::with_capacity(values.len() + 3);
    symbols.push(104); // Start B
    symbols.extend(values.iter().copied());
    let mut checksum = 104u32;
    for (i, v) in values.iter().enumerate() {
        checksum += (*v as u32) * (i as u32 + 1);
    }
    symbols.push((checksum % 103) as u8);
    symbols.push(106); // Stop
    let mut modules = Vec::new();
    for (sym_idx, symbol) in symbols.iter().enumerate() {
        let pattern = CODE128_PATTERNS[*symbol as usize];
        let mut is_bar = true;
        for ch in pattern.chars() {
            let width = ch.to_digit(10).unwrap_or(1) as usize;
            for _ in 0..width {
                modules.push(is_bar);
            }
            is_bar = !is_bar;
        }
        // The stop pattern has 7 elements: last element is a bar; terminal bar is encoded by pattern.
        let _ = sym_idx;
    }
    Ok(modules)
}

pub fn render_barcode(text: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let modules = code128b_modules(text)?;
    let width_px = options.width_px.max(1);
    let bar_height = 80u32;
    let module_px = (width_px / modules.len().max(1) as u32).max(1);
    let total_px = module_px * modules.len() as u32;
    let x_start = (width_px.saturating_sub(total_px)) / 2;
    let text_opts = options.with_width(width_px);
    let label = render_text(text, &text_opts)?;
    let label_bitmap = label.bitmap;
    let total_height = 4 + bar_height + 8 + label_bitmap.height;
    if let Some(max) = options.max_rows {
        if max > 0 && total_height > max {
            return Err(RenderError::LimitExceeded(format!("Barcode height {} exceeds {} rows", total_height, max)));
        }
    }
    let stride = (width_px as usize + 7) / 8;
    let mut data = vec![0u8; stride * total_height as usize];
    for (i, &is_bar) in modules.iter().enumerate() {
        if !is_bar {
            continue;
        }
        let px0 = x_start + i as u32 * module_px;
        for dy in 0..bar_height {
            let y = 4 + dy;
            for dx in 0..module_px {
                let x = px0 + dx;
                if x < width_px {
                    let idx = y as usize * stride + (x as usize >> 3);
                    data[idx] |= 1 << (7 - (x as usize & 7));
                }
            }
        }
    }
    // Paste human-readable text below bars.
    let label_stride = label_bitmap.stride();
    let label_y_start = 4 + bar_height + 8;
    for y in 0..label_bitmap.height as usize {
        for x in 0..width_px as usize {
            let bit = (label_bitmap.data.get(y * label_stride + (x >> 3)).copied().unwrap_or(0) >> (7 - (x & 7))) & 1;
            if bit == 1 {
                let dy = label_y_start as usize + y;
                if dy < total_height as usize {
                    data[dy * stride + (x >> 3)] |= 1 << (7 - (x & 7));
                }
            }
        }
    }
    let content = RenderedContent::new(
        PackedBitmap { width: width_px, height: total_height, data },
        Some(text.to_string()),
        json!({
            "format": "barcode",
            "symbology": "code128b",
            "modules": modules.len(),
            "module_px": module_px,
            "value": text,
        }),
    );
    Ok(content)
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

fn base64_decode(s: &str) -> Result<Vec<u8>, RenderError> {
    let s = s.trim();
    let data = if let Some(idx) = s.find("base64,") {
        &s[idx + 7..]
    } else {
        s
    };
    base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|e| RenderError::InvalidInput(format!("Invalid base64 data: {}", e)))
}

fn block_text_value(block: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(v) = block.get(*k) {
            if let Some(s) = v.as_str() {
                return Some(s.to_string());
            }
            if !v.is_null() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn paste_gray(canvas: &mut GrayImage, block: &GrayImage, x: u32, y: u32) {
    for by in 0..block.height {
        for bx in 0..block.width {
            let px = x + bx;
            let py = y + by;
            if px >= canvas.width || py >= canvas.height {
                continue;
            }
            let v = block.data[by as usize * block.width as usize + bx as usize];
            let dst_idx = py as usize * canvas.width as usize + px as usize;
            if v < canvas.data[dst_idx] {
                canvas.data[dst_idx] = v;
            }
        }
    }
}

fn render_block_gray(block: &Value, opts: &RenderOptions, inner_width: u32) -> Result<GrayImage, RenderError> {
    let kind = block.get("type").and_then(|v| v.as_str()).unwrap_or("paragraph");
    let block_opts = opts.with_width(inner_width);
    match kind {
        "spacer" => {
            let h = block.get("height").and_then(|v| v.as_u64()).unwrap_or(24).clamp(1, 2000) as u32;
            GrayImage::new(inner_width, h, 255).map_err(RenderError::InvalidInput)
        }
        "divider" => {
            let mut g = GrayImage::new(inner_width, 16, 255).map_err(RenderError::InvalidInput)?;
            for y in 7..9 {
                for x in 0..inner_width {
                    g.set_pixel(x, y, 0);
                }
            }
            Ok(g)
        }
        "heading" => {
            let text = block_text_value(block, &["text", "content", "value"]).unwrap_or_default();
            let level = block.get("level").and_then(|v| v.as_u64()).unwrap_or(1);
            let scale = if level <= 1 { HEADING_SCALE + 1 } else if level == 2 { HEADING_SCALE } else { BODY_SCALE + 1 };
            let content = render_text_content(&text, &block_opts, scale, true, false, TextAlign::Left)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "paragraph" | "text" => {
            let text = block_text_value(block, &["text", "content", "value"]).unwrap_or_default();
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "markdown" => {
            let text = block_text_value(block, &["markdown", "text", "content"]).unwrap_or_default();
            let content = render_markdown(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "html" => {
            let text = block_text_value(block, &["html", "text", "content"]).unwrap_or_default();
            let content = render_html(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "code" | "terminal" => {
            let text = block_text_value(block, &["text", "content", "code"]).unwrap_or_default();
            let prefix = if kind == "terminal" { "$ " } else { "" };
            let full = format!("{}{}", prefix, text);
            let lines: Vec<StyledLine> = full
                .split('\n')
                .map(|l| StyledLine {
                    text: l.to_string(),
                    scale: BODY_SCALE,
                    bold: false,
                    italic: false,
                    align: TextAlign::Left,
                    rule: false,
                    preserve: true,
                })
                .collect();
            let bitmap = render_styled_lines(&lines, inner_width, TEXT_MARGIN, opts.max_rows);
            Ok(bitmap_to_gray(&bitmap, 255, 0))
        }
        "equation" => {
            let text = block_text_value(block, &["equation", "text", "content"]).unwrap_or_default();
            let content = render_text_content(&text, &block_opts, BODY_SCALE, true, true, TextAlign::Center)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "datetime" => {
            let text = block_text_value(block, &["text", "content"]).unwrap_or_else(|| chrono::Local::now().format("%Y-%m-%d %H:%M").to_string());
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "checkbox" => {
            let checked = block.get("checked").and_then(|v| v.as_bool()).unwrap_or(false);
            let label = block_text_value(block, &["label", "text", "content"]).unwrap_or_default();
            let text = format!("[{}] {}", if checked { "x" } else { " " }, label);
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "checklist" => {
            let items = block.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let mut text = String::new();
            for item in items {
                if let Some(s) = item.as_str() {
                    text.push_str(&format!("[ ] {}\n", s));
                } else {
                    let checked = item.get("checked").and_then(|v| v.as_bool()).unwrap_or(false);
                    let label = block_text_value(&item, &["text", "label", "content"]).unwrap_or_default();
                    text.push_str(&format!("[{}] {}\n", if checked { "x" } else { " " }, label));
                }
            }
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "signature" => {
            let label = block_text_value(block, &["name", "label", "text"]).unwrap_or_else(|| "Signature".into());
            let text = format!("{}\n\n____________________________", label);
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "table" => {
            let columns = block.get("columns").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let rows = block.get("rows").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let mut text = String::new();
            if !columns.is_empty() {
                let header: Vec<String> = columns.iter().map(|c| c.as_str().map(|s| s.to_string()).unwrap_or_else(|| c.to_string())).collect();
                text.push_str(&header.join(" | "));
                text.push('\n');
                text.push_str(&header.iter().map(|h| "-".repeat(h.chars().count().max(3))).collect::<Vec<_>>().join("-+-"));
                text.push('\n');
            }
            for row in rows {
                let cells: Vec<String> = if let Some(arr) = row.as_array() {
                    arr.iter().map(|c| c.as_str().map(|s| s.to_string()).unwrap_or_else(|| c.to_string())).collect()
                } else {
                    vec![row.to_string()]
                };
                text.push_str(&cells.join(" | "));
                text.push('\n');
            }
            let content = render_text(&text, &block_opts)?;
            Ok(bitmap_to_gray(&content.bitmap, 255, 0))
        }
        "chart" => {
            let values: Vec<f64> = block
                .get("values")
                .or_else(|| block.get("data"))
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_f64()).collect())
                .unwrap_or_default();
            let height = 140u32;
            let mut g = GrayImage::new(inner_width, height, 255).map_err(RenderError::InvalidInput)?;
            if !values.is_empty() {
                let max_val = values.iter().cloned().fold(f64::MIN, f64::max).max(1e-9);
                let n = values.len() as u32;
                let gap = if n > 1 { 4u32 } else { 0u32 };
                let bar_w = ((inner_width.saturating_sub(8) - gap * (n - 1)) / n).max(1);
                for (i, val) in values.iter().enumerate() {
                    let bar_h = (((val.max(0.0) / max_val) * (height - 20) as f64).round() as u32).max(1);
                    let x0 = 4 + i as u32 * (bar_w + gap);
                    for y in (height - 4 - bar_h)..(height - 4) {
                        for x in x0..(x0 + bar_w).min(inner_width) {
                            g.set_pixel(x, y, 0);
                        }
                    }
                }
            }
            Ok(g)
        }
        "qr" => {
            let content = block_text_value(block, &["content", "text", "value"]).unwrap_or_default();
            let rendered = render_qr(&content, &block_opts)?;
            Ok(bitmap_to_gray(&rendered.bitmap, 255, 0))
        }
        "barcode" => {
            let content = block_text_value(block, &["content", "text", "value"]).unwrap_or_default();
            let rendered = render_barcode(&content, &block_opts)?;
            Ok(bitmap_to_gray(&rendered.bitmap, 255, 0))
        }
        "image" => {
            let data_url = block.get("data_url").or_else(|| block.get("dataUrl")).and_then(|v| v.as_str());
            let bytes = if let Some(url) = data_url {
                base64_decode(url)?
            } else if let Some(b64) = block.get("data_base64").and_then(|v| v.as_str()) {
                base64_decode(b64)?
            } else {
                return Err(RenderError::InvalidInput("image block requires data_url or data_base64".into()));
            };
            let gray = load_image_bytes(&bytes).map_err(RenderError::InvalidInput)?;
            let target_w = block
                .get("width")
                .and_then(|v| v.as_u64())
                .map(|w| w as u32)
                .unwrap_or(inner_width)
                .max(1);
            let target_h = block.get("height").and_then(|v| v.as_u64()).map(|h| h as u32);
            let sized = match target_h {
                Some(h) if h > 0 => resize_gray(&gray, target_w, h, ResampleMode::Bilinear).map_err(RenderError::InvalidInput)?,
                _ => scale_to_width(&gray, target_w, ResampleMode::Bilinear).map_err(RenderError::InvalidInput)?,
            };
            let settings = opts.raster_settings(None);
            let processed = process_gray_image(&sized, &settings).map_err(RenderError::InvalidInput)?;
            Ok(bitmap_to_gray(&processed.bitmap, 255, 0))
        }
        "preformatted" | "bitmap" => {
            let bmp = block.get("bitmap").unwrap_or(block);
            let width = bmp.get("width").and_then(|v| v.as_u64()).unwrap_or(inner_width as u64) as u32;
            let height = bmp.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let data_b64 = bmp
                .get("data")
                .and_then(|v| v.as_str())
                .ok_or_else(|| RenderError::InvalidInput("bitmap block requires base64 data".into()))?;
            let data = base64_decode(data_b64)?;
            let stride = (width as usize + 7) / 8;
            if data.len() < stride * height as usize {
                return Err(RenderError::InvalidInput("bitmap block data is too short".into()));
            }
            let packed = PackedBitmap { width, height, data: data[..stride * height as usize].to_vec() };
            Ok(bitmap_to_gray(&packed, 255, 0))
        }
        "pdf_excerpt" => Err(RenderError::Unsupported(
            "pdf_excerpt blocks are not supported in core composition; use /v1/print/pdf instead".into(),
        )),
        other => Err(RenderError::Unsupported(format!("Unknown composition block type '{}'", other))),
    }
}

pub fn render_composition(blocks_json: &Value, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let blocks: Vec<Value> = match blocks_json {
        Value::Array(arr) => arr.clone(),
        Value::Object(obj) => obj
            .get("blocks")
            .and_then(|v| v.as_array())
            .cloned()
            .ok_or_else(|| RenderError::InvalidInput("Composition JSON object must contain a 'blocks' array".into()))?,
        _ => return Err(RenderError::InvalidInput("Composition must be an array of blocks or {blocks: [...]}".into())),
    };
    if blocks.is_empty() {
        return Err(RenderError::InvalidInput("Composition needs at least one block".into()));
    }
    if blocks.len() > 500 {
        return Err(RenderError::LimitExceeded("Composition exceeds 500 blocks".into()));
    }
    let margin: u32 = 12;
    let width_px = options.width_px.max(1);
    let inner_width = width_px.saturating_sub(margin * 2).max(8);
    let gap: u32 = 8;
    let mut rendered: Vec<GrayImage> = Vec::new();
    for block in &blocks {
        let g = render_block_gray(block, options, inner_width)?;
        rendered.push(g);
    }
    let total_h: u32 = margin * 2
        + rendered.iter().map(|g| g.height).sum::<u32>()
        + gap * rendered.len().saturating_sub(1) as u32;
    let max_rows = options.max_rows;
    if let Some(max) = max_rows {
        if max > 0 && total_h > max {
            return Err(RenderError::LimitExceeded(format!("Composition height {} rows exceeds {} row limit", total_h, max)));
        }
    }
    let mut canvas = GrayImage::new(width_px, total_h.max(1), 255).map_err(RenderError::InvalidInput)?;
    let mut y = margin;
    for g in &rendered {
        let x = if g.width < width_px { (width_px - g.width) / 2 } else { margin };
        paste_gray(&mut canvas, g, x, y);
        y += g.height + gap;
    }
    let settings = options.raster_settings(None);
    let result = process_gray_image(&canvas, &settings).map_err(RenderError::InvalidInput)?;
    let content = RenderedContent::new(result.bitmap, None, json!({"format": "composition", "blocks": blocks.len()}));
    Ok(truncate_content(content, max_rows))
}

// ---------------------------------------------------------------------------
// Dispatch: files and URLs
// ---------------------------------------------------------------------------

pub fn render_file(
    bytes: &[u8],
    filename: &str,
    format_hint: Option<&str>,
    options: &RenderOptions,
) -> Result<RenderedContent, RenderError> {
    let content_type = match format_hint.and_then(ContentType::from_hint) {
        Some(ct) => ct,
        None => detect_content_type(filename, bytes),
    };
    render_for_type(bytes, filename, content_type, options)
}

fn render_for_type(
    bytes: &[u8],
    _filename: &str,
    content_type: ContentType,
    options: &RenderOptions,
) -> Result<RenderedContent, RenderError> {
    match content_type {
        ContentType::Png
        | ContentType::Jpeg
        | ContentType::Gif
        | ContentType::Webp
        | ContentType::Bmp
        | ContentType::Tiff => render_image_bytes(bytes, options),
        ContentType::Pdf => {
            let pdf_opts = PdfOptions { render: options.clone(), ..PdfOptions::default() };
            render_pdf(bytes, &pdf_opts)
        }
        ContentType::Docx => render_docx(bytes, options),
        ContentType::Xlsx => render_xlsx(bytes, options),
        ContentType::Svg => render_svg(bytes, options),
        ContentType::Html => {
            let text = String::from_utf8_lossy(bytes);
            render_html(&text, options)
        }
        ContentType::Markdown => {
            let text = String::from_utf8_lossy(bytes);
            render_markdown(&text, options)
        }
        ContentType::Json => {
            let text = String::from_utf8_lossy(bytes);
            render_json(&text, options)
        }
        ContentType::Csv => {
            let text = String::from_utf8_lossy(bytes);
            render_csv(&text, options)
        }
        ContentType::Tsv => {
            let text = String::from_utf8_lossy(bytes);
            render_tsv(&text, options)
        }
        ContentType::Rtf => render_rtf(bytes, options),
        ContentType::Text => {
            let text = String::from_utf8_lossy(bytes);
            render_text(&text, options)
        }
    }
}

pub fn render_path(
    path: &Path,
    format_hint: Option<&str>,
    options: &RenderOptions,
) -> Result<RenderedContent, RenderError> {
    let bytes = std::fs::read(path)
        .map_err(|e| RenderError::NotFound(format!("Failed to read {}: {}", path.display(), e)))?;
    let filename = path.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
    render_file(&bytes, &filename, format_hint, options)
}

pub fn render_png(content: &RenderedContent) -> Result<Vec<u8>, RenderError> {
    encode_png_bitmap(&content.bitmap).map_err(RenderError::Internal)
}

// ---------------------------------------------------------------------------
// SSRF-safe URL fetching
// ---------------------------------------------------------------------------

/// Returns true for IP addresses that must never be fetched by the daemon or CLI.
pub fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
                || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
                || (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19))
                || octets[0] >= 240
                || v4 == Ipv4Addr::new(169, 254, 169, 254)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(v4));
            }
            let seg = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (seg[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
                || (seg[0] == 0x2001 && seg[1] == 0x0db8) // documentation
                || v6 == Ipv6Addr::LOCALHOST
        }
    }
}

pub async fn validate_url_for_fetch(url_str: &str) -> Result<url::Url, RenderError> {
    let url = url::Url::parse(url_str).map_err(|e| RenderError::InvalidInput(format!("Invalid URL: {}", e)))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(RenderError::SsrfBlocked(format!(
            "Only http and https URLs are allowed (got scheme '{}')",
            url.scheme()
        )));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(RenderError::SsrfBlocked("URLs with credentials are not allowed".into()));
    }
    let host = url.host_str().ok_or_else(|| RenderError::InvalidInput("URL has no host".into()))?;
    let host_lower = host.to_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return Err(RenderError::SsrfBlocked(format!("Refusing to fetch local host '{}'", host)));
    }
    let host_ip = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = host_ip.parse::<std::net::IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(RenderError::SsrfBlocked(format!("Refusing to fetch private or local address {}", ip)));
        }
        return Ok(url);
    }
    let port = url.port_or_known_default().unwrap_or(80);
    let addrs: Vec<_> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| RenderError::Network(format!("DNS lookup failed for '{}': {}", host, e)))?
        .collect();
    if addrs.is_empty() {
        return Err(RenderError::Network(format!("DNS lookup returned no addresses for '{}'", host)));
    }
    for addr in &addrs {
        if is_blocked_ip(addr.ip()) {
            return Err(RenderError::SsrfBlocked(format!(
                "Refusing to fetch '{}' because it resolves to private/local address {}",
                host,
                addr.ip()
            )));
        }
    }
    Ok(url)
}

/// Fetch a URL with SSRF protections (max 3 validated redirects, 10s timeout, 5 MB cap).
pub async fn fetch_url_bytes(url_str: &str) -> Result<(Vec<u8>, String, String), RenderError> {
    const MAX_REDIRECTS: usize = 3;
    const MAX_BYTES: usize = 5 * 1024 * 1024;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .user_agent("OpenPrint/0.1 (+local-first)")
        .build()
        .map_err(|e| RenderError::Internal(format!("HTTP client error: {}", e)))?;
    let mut current = validate_url_for_fetch(url_str).await?;
    for hop in 0..=MAX_REDIRECTS {
        let response = client
            .get(current.clone())
            .send()
            .await
            .map_err(|e| RenderError::Network(format!("Fetch failed: {}", e)))?;
        let status = response.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err(RenderError::Network("Too many redirects (max 3)".into()));
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| RenderError::Network("Redirect without Location header".into()))?;
            let next = current
                .join(location)
                .map_err(|e| RenderError::Network(format!("Invalid redirect URL: {}", e)))?;
            current = validate_url_for_fetch(next.as_str()).await?;
            continue;
        }
        if !status.is_success() {
            return Err(RenderError::Network(format!("HTTP {} from {}", status.as_u16(), current)));
        }
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        use futures::StreamExt;
        let mut stream = response.bytes_stream();
        let mut body: Vec<u8> = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| RenderError::Network(format!("Failed reading response: {}", e)))?;
            if body.len() + chunk.len() > MAX_BYTES {
                return Err(RenderError::LimitExceeded("Response exceeds 5 MB limit".into()));
            }
            body.extend_from_slice(&chunk);
        }
        return Ok((body, content_type, current.to_string()));
    }
    Err(RenderError::Network("Too many redirects".into()))
}

/// Fetch a URL and render it in reader mode (HTML stripped to text).
pub async fn render_url(url: &str, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
    let (bytes, content_type, final_url) = fetch_url_bytes(url).await?;
    let ct = content_type.to_lowercase();
    let is_html = ct.contains("text/html")
        || ct.contains("application/xhtml")
        || (bytes.len() > 16 && {
            let head = String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).to_lowercase();
            head.contains("<html") || head.contains("<!doctype html")
        });
    if is_html {
        let html = String::from_utf8_lossy(&bytes);
        let mut content = render_html(&html, options)?;
        content.meta["url"] = json!(final_url);
        content.meta["reader_mode"] = json!(true);
        return Ok(content);
    }
    let hint = content_type.split(';').next().unwrap_or("").trim();
    let filename = url::Url::parse(&final_url)
        .ok()
        .and_then(|u| u.path_segments().and_then(|s| s.last().map(|x| x.to_string())))
        .unwrap_or_else(|| "download".into());
    let mut content = render_file(&bytes, &filename, Some(hint), options)?;
    content.meta["url"] = json!(final_url);
    Ok(content)
}
