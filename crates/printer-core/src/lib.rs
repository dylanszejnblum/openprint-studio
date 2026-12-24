//! OpenPrint core: rendering, generators, templates, queue, config, service and automation.

pub mod automation;
pub mod config;
pub mod generators;
pub mod queue;
pub mod render;
pub mod render_inputs;
pub mod service;
pub mod templates;
pub mod text;

pub use automation::{AutomationEngine, AutomationRule, RunRecord};
pub use config::{
    config_path, generate_token, AutomationConfig, Config, DaemonConfig, LimitsConfig, McpConfig,
};
pub use generators::{generate, random_kind, render_generated, GenOutput, GenParams, GENERATORS};
pub use queue::{JobStatus, PrintJob, PrintQueue};
pub use render::{
    code128b_modules, fetch_url_bytes, is_blocked_ip, parse_page_selection, render_barcode, render_composition,
    render_csv, render_docx, render_file, render_html, render_image_bytes, render_json, render_markdown,
    render_path, render_pdf, render_png, render_qr, render_rtf, render_svg, render_tsv,
    render_url, render_xlsx, strip_html, strip_rtf, validate_url_for_fetch, CropRect, PageSelection, PdfMode,
    PdfOptions,
};
pub use render_inputs::{
    default_width_px, detect_content_type, ContentType, RenderError, RenderOptions, RenderedContent,
};
pub use service::{
    PaperEstimateResult, PrinterService, PrinterStatusSnapshot, RenderInput, ServiceError, ServiceEvent,
    SubmitOptions,
};
pub use templates::{get_template, import_template, list_templates, render_template, Template};
pub use printer_raster::DitherAlgorithm;
pub use text::{render_styled_lines, render_text, render_text_content, sanitize_text, wrap_text, StyledLine, TextAlign};
