//! Rendering input model, content type detection and render errors.

use printer_protocol::PackedBitmap;
use printer_raster::{DitherOptions, RasterSettings};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, thiserror::Error)]
pub enum RenderError {
    #[error("{0}")]
    InvalidInput(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("{0}")]
    NotFound(String),
    #[error("PDF is password-protected or encrypted; remove the password and retry")]
    PasswordRequired,
    #[error("pdftoppm is required to rasterize PDF pages but was not found. Install poppler (pdftoppm) or use mode=reflow.")]
    PdftoppmMissing,
    #[error("{0}")]
    LimitExceeded(String),
    #[error("Network error: {0}")]
    Network(String),
    #[error("Blocked URL: {0}")]
    SsrfBlocked(String),
    #[error("{0}")]
    Internal(String),
}

impl RenderError {
    pub fn code(&self) -> &'static str {
        match self {
            RenderError::InvalidInput(_) => "invalid_input",
            RenderError::Unsupported(_) => "unsupported",
            RenderError::NotFound(_) => "not_found",
            RenderError::PasswordRequired => "password_required",
            RenderError::PdftoppmMissing => "pdftoppm_missing",
            RenderError::LimitExceeded(_) => "limit_exceeded",
            RenderError::Network(_) => "network_error",
            RenderError::SsrfBlocked(_) => "ssrf_blocked",
            RenderError::Internal(_) => "internal_error",
        }
    }
}

pub fn default_width_px() -> u32 {
    384
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderOptions {
    #[serde(default = "default_width_px")]
    pub width_px: u32,
    #[serde(default)]
    pub dither: DitherOptions,
    #[serde(default)]
    pub threshold: Option<u8>,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub contrast: Option<f64>,
    #[serde(default)]
    pub brightness: Option<f64>,
    #[serde(default)]
    pub gamma: Option<f64>,
    #[serde(default)]
    pub exposure: Option<f64>,
    #[serde(default)]
    pub sharpness: Option<f64>,
    #[serde(default, alias = "autoContrast")]
    pub auto_contrast: bool,
    #[serde(default)]
    pub trim: bool,
    #[serde(default)]
    pub max_rows: Option<u32>,
    #[serde(default)]
    pub paper_budget_mm: Option<f64>,
}

impl Default for RenderOptions {
    fn default() -> Self {
        RenderOptions {
            width_px: 384,
            dither: DitherOptions::default(),
            threshold: None,
            invert: false,
            contrast: None,
            brightness: None,
            gamma: None,
            exposure: None,
            sharpness: None,
            auto_contrast: false,
            trim: false,
            max_rows: None,
            paper_budget_mm: None,
        }
    }
}

impl RenderOptions {
    pub fn raster_settings(&self, width: Option<u32>) -> RasterSettings {
        let mut dither = self.dither.clone();
        if dither.threshold.is_none() {
            dither.threshold = self.threshold;
        }
        RasterSettings {
            width,
            brightness: self.brightness,
            contrast: self.contrast,
            gamma: self.gamma,
            exposure: self.exposure,
            sharpness: self.sharpness,
            auto_contrast: Some(self.auto_contrast),
            invert: Some(self.invert),
            trim: Some(self.trim),
            dither,
        }
    }

    pub fn with_width(&self, width_px: u32) -> RenderOptions {
        let mut o = self.clone();
        o.width_px = width_px;
        o
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderedContent {
    pub bitmap: PackedBitmap,
    pub width_px: u32,
    pub height_px: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_preview: Option<String>,
    #[serde(default)]
    pub meta: Value,
}

impl RenderedContent {
    pub fn new(bitmap: PackedBitmap, text_preview: Option<String>, meta: Value) -> Self {
        RenderedContent {
            width_px: bitmap.width,
            height_px: bitmap.height,
            bitmap,
            text_preview,
            meta,
        }
    }

    pub fn png(&self) -> Result<Vec<u8>, RenderError> {
        printer_raster::encode_png_bitmap(&self.bitmap).map_err(RenderError::Internal)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContentType {
    Png,
    Jpeg,
    Gif,
    Webp,
    Bmp,
    Tiff,
    Pdf,
    Docx,
    Xlsx,
    Svg,
    Html,
    Markdown,
    Json,
    Csv,
    Tsv,
    Text,
    Rtf,
}

impl ContentType {
    pub fn as_str(&self) -> &'static str {
        match self {
            ContentType::Png => "png",
            ContentType::Jpeg => "jpeg",
            ContentType::Gif => "gif",
            ContentType::Webp => "webp",
            ContentType::Bmp => "bmp",
            ContentType::Tiff => "tiff",
            ContentType::Pdf => "pdf",
            ContentType::Docx => "docx",
            ContentType::Xlsx => "xlsx",
            ContentType::Svg => "svg",
            ContentType::Html => "html",
            ContentType::Markdown => "markdown",
            ContentType::Json => "json",
            ContentType::Csv => "csv",
            ContentType::Tsv => "tsv",
            ContentType::Text => "text",
            ContentType::Rtf => "rtf",
        }
    }

    pub fn is_image(&self) -> bool {
        matches!(
            self,
            ContentType::Png
                | ContentType::Jpeg
                | ContentType::Gif
                | ContentType::Webp
                | ContentType::Bmp
                | ContentType::Tiff
        )
    }

    pub fn mime(&self) -> &'static str {
        match self {
            ContentType::Png => "image/png",
            ContentType::Jpeg => "image/jpeg",
            ContentType::Gif => "image/gif",
            ContentType::Webp => "image/webp",
            ContentType::Bmp => "image/bmp",
            ContentType::Tiff => "image/tiff",
            ContentType::Pdf => "application/pdf",
            ContentType::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ContentType::Xlsx => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ContentType::Svg => "image/svg+xml",
            ContentType::Html => "text/html",
            ContentType::Markdown => "text/markdown",
            ContentType::Json => "application/json",
            ContentType::Csv => "text/csv",
            ContentType::Tsv => "text/tab-separated-values",
            ContentType::Text => "text/plain",
            ContentType::Rtf => "application/rtf",
        }
    }

    pub fn from_hint(hint: &str) -> Option<ContentType> {
        let h = hint.trim().to_lowercase();
        let h = h.split(';').next().unwrap_or("").trim();
        let h = h.strip_prefix("application/").unwrap_or(h);
        match h {
            "png" | "image/png" => Some(ContentType::Png),
            "jpg" | "jpeg" | "image/jpeg" => Some(ContentType::Jpeg),
            "gif" | "image/gif" => Some(ContentType::Gif),
            "webp" | "image/webp" => Some(ContentType::Webp),
            "bmp" | "image/bmp" => Some(ContentType::Bmp),
            "tif" | "tiff" | "image/tiff" => Some(ContentType::Tiff),
            "pdf" | "application/pdf" => Some(ContentType::Pdf),
            "docx" => Some(ContentType::Docx),
            "xlsx" | "xls" | "ods" => Some(ContentType::Xlsx),
            "svg" | "svg+xml" | "image/svg+xml" => Some(ContentType::Svg),
            "html" | "htm" | "text/html" => Some(ContentType::Html),
            "md" | "markdown" | "text/markdown" => Some(ContentType::Markdown),
            "json" | "text/json" => Some(ContentType::Json),
            "csv" | "text/csv" => Some(ContentType::Csv),
            "tsv" | "tab" => Some(ContentType::Tsv),
            "rtf" => Some(ContentType::Rtf),
            "text" | "txt" | "plain" | "text/plain" | "yaml" | "yml" | "log" => Some(ContentType::Text),
            _ => None,
        }
    }
}

fn starts_with(bytes: &[u8], prefix: &[u8]) -> bool {
    bytes.len() >= prefix.len() && &bytes[..prefix.len()] == prefix
}

fn extension(filename: &str) -> String {
    std::path::Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
}

/// Detect content type from extension plus magic bytes.
pub fn detect_content_type(filename: &str, bytes: &[u8]) -> ContentType {
    // Binary magic bytes first.
    if starts_with(bytes, &[0x89, 0x50, 0x4e, 0x47]) {
        return ContentType::Png;
    }
    if starts_with(bytes, &[0xff, 0xd8, 0xff]) {
        return ContentType::Jpeg;
    }
    if starts_with(bytes, b"GIF87a") || starts_with(bytes, b"GIF89a") {
        return ContentType::Gif;
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ContentType::Webp;
    }
    if starts_with(bytes, b"BM") {
        return ContentType::Bmp;
    }
    if starts_with(bytes, &[0x49, 0x49, 0x2a, 0x00]) || starts_with(bytes, &[0x4d, 0x4d, 0x00, 0x2a]) {
        return ContentType::Tiff;
    }
    if starts_with(bytes, b"%PDF") {
        return ContentType::Pdf;
    }
    let ext = extension(filename);
    let mapped = match ext.as_str() {
        "png" => Some(ContentType::Png),
        "jpg" | "jpeg" => Some(ContentType::Jpeg),
        "gif" => Some(ContentType::Gif),
        "webp" => Some(ContentType::Webp),
        "bmp" => Some(ContentType::Bmp),
        "tif" | "tiff" => Some(ContentType::Tiff),
        "pdf" => Some(ContentType::Pdf),
        "docx" => Some(ContentType::Docx),
        "xlsx" | "xls" | "ods" => Some(ContentType::Xlsx),
        "svg" => Some(ContentType::Svg),
        "html" | "htm" => Some(ContentType::Html),
        "md" | "markdown" => Some(ContentType::Markdown),
        "json" => Some(ContentType::Json),
        "csv" => Some(ContentType::Csv),
        "tsv" => Some(ContentType::Tsv),
        "rtf" => Some(ContentType::Rtf),
        _ => None,
    };
    if let Some(ct) = mapped {
        return ct;
    }
    // Sniff textual formats.
    if let Ok(text) = std::str::from_utf8(bytes) {
        let trimmed = text.trim_start().to_lowercase();
        if trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && trimmed.contains("<svg")) {
            return ContentType::Svg;
        }
        if trimmed.starts_with("<!doctype html") || trimmed.starts_with("<html") || trimmed.contains("<body") {
            return ContentType::Html;
        }
        if trimmed.starts_with("{\\rtf") {
            return ContentType::Rtf;
        }
        if (trimmed.starts_with('{') || trimmed.starts_with('[')) && serde_json::from_str::<Value>(text).is_ok() {
            return ContentType::Json;
        }
    }
    ContentType::Text
}
