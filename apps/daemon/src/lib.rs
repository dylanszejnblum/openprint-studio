#![recursion_limit = "512"]
//! OpenPrint local HTTP daemon: Axum REST API, auth, CORS, rate limiting, SSE/WS.

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart, Path as AxPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use parking_lot::Mutex;
use printer_core::automation::AutomationEngine;
use printer_core::{
    config_path, detect_content_type, render_png, Config, ContentType, PageSelection,
    PdfMode, PdfOptions, PrinterService, RenderError, RenderInput, RenderOptions, ServiceError, SubmitOptions,
};
use printer_protocol::get_profile;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use tokio::sync::broadcast;
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::limit::RequestBodyLimitLayer;
use uuid::Uuid;

pub struct DaemonOptions {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub config_path: Option<PathBuf>,
    pub emulator: bool,
    pub token: Option<String>,
    pub remote: bool,
    pub verbose: bool,
}

pub struct RateLimiter {
    limit: u32,
    window: Mutex<(Instant, u32)>,
}

impl RateLimiter {
    pub fn new(limit: u32) -> Self {
        RateLimiter { limit, window: Mutex::new((Instant::now(), 0)) }
    }

    pub fn check(&self) -> bool {
        if self.limit == 0 {
            return true;
        }
        let mut w = self.window.lock();
        let now = Instant::now();
        if now.duration_since(w.0) >= Duration::from_secs(60) {
            w.0 = now;
            w.1 = 0;
        }
        if w.1 >= self.limit {
            false
        } else {
            w.1 += 1;
            true
        }
    }
}

pub struct AppState {
    pub service: PrinterService,
    pub token: String,
    pub rate: RateLimiter,
    pub automation: AutomationEngine,
    pub config: Config,
}

impl AppState {
    pub fn new(
        config: Config,
        config_path: Option<PathBuf>,
        queue_path: Option<PathBuf>,
        automation_history_path: Option<PathBuf>,
        token_override: Option<String>,
    ) -> Self {
        let token = token_override
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| config.effective_token());
        let mut config = config;
        if config.daemon.token.is_empty() {
            config.daemon.token = token.clone();
        }
        let rate = RateLimiter::new(config.limits.rate_limit_per_min);
        let service = PrinterService::new(config.clone(), config_path, queue_path);
        let automation = AutomationEngine::new(service.clone(), &config, automation_history_path);
        AppState { service, token, rate, automation, config }
    }
}

pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        ApiError { status, code, message: message.into() }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({"error": self.code, "message": self.message}))).into_response()
    }
}

impl From<RenderError> for ApiError {
    fn from(e: RenderError) -> Self {
        match &e {
            RenderError::SsrfBlocked(_) => ApiError::new(StatusCode::BAD_REQUEST, "ssrf_blocked", e.to_string()),
            RenderError::NotFound(_) => ApiError::new(StatusCode::NOT_FOUND, "not_found", e.to_string()),
            RenderError::LimitExceeded(_) => ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "limit_exceeded", e.to_string()),
            RenderError::PasswordRequired => ApiError::new(StatusCode::BAD_REQUEST, "password_required", e.to_string()),
            RenderError::PdftoppmMissing => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "pdftoppm_missing", e.to_string()),
            RenderError::Network(_) => ApiError::new(StatusCode::BAD_GATEWAY, "network_error", e.to_string()),
            _ => ApiError::new(StatusCode::BAD_REQUEST, e.code(), e.to_string()),
        }
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        match &e {
            ServiceError::NotConnected(_) => ApiError::new(StatusCode::CONFLICT, "not_connected", e.to_string()),
            ServiceError::Transport(_) => ApiError::new(StatusCode::CONFLICT, "transport_error", e.to_string()),
            ServiceError::Render(r) => match r {
                RenderError::SsrfBlocked(_) => ApiError::new(StatusCode::BAD_REQUEST, "ssrf_blocked", e.to_string()),
                RenderError::NotFound(_) => ApiError::new(StatusCode::NOT_FOUND, "not_found", e.to_string()),
                RenderError::LimitExceeded(_) => ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "limit_exceeded", e.to_string()),
                RenderError::PasswordRequired => ApiError::new(StatusCode::BAD_REQUEST, "password_required", e.to_string()),
                RenderError::PdftoppmMissing => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "pdftoppm_missing", e.to_string()),
                RenderError::Network(_) => ApiError::new(StatusCode::BAD_GATEWAY, "network_error", e.to_string()),
                _ => ApiError::new(StatusCode::BAD_REQUEST, r.code(), e.to_string()),
            },
            ServiceError::LimitExceeded(_) => ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "limit_exceeded", e.to_string()),
            ServiceError::InvalidInput(_) => ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", e.to_string()),
            ServiceError::NotFound(_) => ApiError::new(StatusCode::NOT_FOUND, "not_found", e.to_string()),
            ServiceError::Cancelled => ApiError::new(StatusCode::CONFLICT, "cancelled", e.to_string()),
            ServiceError::Internal(_) => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", e.to_string()),
            ServiceError::Other(_) => ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", e.to_string()),
        }
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    ab.ct_eq(bb).into()
}

fn token_from_headers(headers: &HeaderMap) -> Option<String> {
    if let Some(v) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = v.strip_prefix("Bearer ") {
            return Some(tok.trim().to_string());
        }
    }
    if let Some(v) = headers.get("x-openprint-token").and_then(|v| v.to_str().ok()) {
        return Some(v.trim().to_string());
    }
    None
}

async fn auth_middleware(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if path == "/health" || path == "/openapi.json" {
        return next.run(request).await;
    }
    let headers = request.headers();
    let bearer = token_from_headers(headers);
    let webhook_secret = headers
        .get("x-openprint-webhook-secret")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string());
    let authorized = bearer
        .as_deref()
        .map(|t| constant_time_eq(t, &state.token))
        .unwrap_or(false)
        || webhook_secret
            .as_deref()
            .map(|t| constant_time_eq(t, &state.token))
            .unwrap_or(false);
    if !authorized {
        return ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Missing or invalid bearer token").into_response();
    }
    next.run(request).await
}

async fn rate_middleware(
    State(state): State<Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    if !state.rate.check() {
        return ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Rate limit exceeded; retry shortly").into_response();
    }
    next.run(request).await
}

async fn health(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "openprint-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "emulator": state.config.emulator,
    }))
}

async fn openapi_handler() -> Json<Value> {
    Json(openapi_spec())
}

// ---------------------------------------------------------------------------
// Request shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct TextReq {
    text: String,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct MarkdownReq {
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct HtmlReq {
    #[serde(default)]
    html: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct SvgReq {
    #[serde(default)]
    svg: Option<String>,
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct TextValueReq {
    text: String,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct UrlReq {
    url: String,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct RandomReq {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    seed: Option<u64>,
    #[serde(default)]
    width: Option<u32>,
    #[serde(default)]
    height: Option<u32>,
    #[serde(default)]
    complexity: Option<f64>,
    #[serde(default)]
    density: Option<f64>,
    #[serde(default)]
    style: Option<String>,
    #[serde(default)]
    count: Option<u32>,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct CompositionReq {
    blocks: Value,
    #[serde(default)]
    options: RenderOptions,
}

#[derive(Debug, Deserialize)]
struct ConnectReq {
    #[serde(default)]
    device: Option<String>,
    #[serde(default)]
    profile: Option<String>,
    #[serde(default)]
    emulator: Option<bool>,
}

#[derive(Debug, Deserialize, Default)]
struct FeedReq {
    #[serde(default)]
    lines: Option<u32>,
}

#[derive(Debug, Deserialize, Default)]
struct GenericRenderReq {
    #[serde(default)]
    content_type: Option<String>,
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    data_base64: Option<String>,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    html: Option<String>,
    #[serde(default)]
    svg: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    qr: Option<String>,
    #[serde(default)]
    barcode: Option<String>,
    #[serde(default)]
    blocks: Option<Value>,
    #[serde(default)]
    template_id: Option<String>,
    #[serde(default)]
    params: Option<Value>,
    #[serde(default)]
    pages: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    options: RenderOptions,
}

fn decode_b64(s: &str) -> Result<Vec<u8>, ApiError> {
    let s = s.trim();
    let data = if let Some(idx) = s.find("base64,") { &s[idx + 7..] } else { s };
    base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_base64", format!("Invalid base64 data: {}", e)))
}

fn parse_pdf_mode(mode: Option<&str>) -> Result<PdfMode, ApiError> {
    match mode.map(|m| m.to_lowercase()).as_deref() {
        None | Some("original") => Ok(PdfMode::Original),
        Some("reflow") => Ok(PdfMode::Reflow),
        Some("poster") => Ok(PdfMode::Poster),
        Some("section") => Ok(PdfMode::Section),
        Some(other) => Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_mode", format!("Unknown PDF mode '{}'", other))),
    }
}

fn generic_to_input(req: &GenericRenderReq) -> Result<(RenderInput, RenderOptions), ApiError> {
    let mut options = req.options.clone();
    if let Some(text) = &req.text {
        return Ok((RenderInput::Text(text.clone()), options));
    }
    if let Some(md) = &req.markdown {
        return Ok((RenderInput::Markdown(md.clone()), options));
    }
    if let Some(html) = &req.html {
        return Ok((RenderInput::Html(html.clone()), options));
    }
    if let Some(svg) = &req.svg {
        return Ok((RenderInput::Svg(svg.as_bytes().to_vec()), options));
    }
    if let Some(url) = &req.url {
        return Ok((RenderInput::Url(url.clone()), options));
    }
    if let Some(qr) = &req.qr {
        return Ok((RenderInput::Qr(qr.clone()), options));
    }
    if let Some(barcode) = &req.barcode {
        return Ok((RenderInput::Barcode(barcode.clone()), options));
    }
    if let Some(blocks) = &req.blocks {
        return Ok((RenderInput::Composition(blocks.clone()), options));
    }
    if let Some(id) = &req.template_id {
        let params = req.params.clone().unwrap_or_else(|| json!({}));
        return Ok((RenderInput::Template { id: id.clone(), params }, options));
    }
    let bytes = if let Some(b64) = &req.data_base64 {
        decode_b64(b64)?
    } else if let Some(data) = &req.data {
        let ct = req.content_type.as_deref().unwrap_or("text/plain").to_lowercase();
        if ct.starts_with("text/") || ct == "markdown" || ct == "html" || ct == "svg" || ct == "qr" || ct == "barcode" {
            if ct.contains("markdown") {
                return Ok((RenderInput::Markdown(data.clone()), options));
            }
            if ct.contains("html") {
                return Ok((RenderInput::Html(data.clone()), options));
            }
            if ct.contains("svg") {
                return Ok((RenderInput::Svg(data.as_bytes().to_vec()), options));
            }
            if ct == "qr" {
                return Ok((RenderInput::Qr(data.clone()), options));
            }
            if ct == "barcode" {
                return Ok((RenderInput::Barcode(data.clone()), options));
            }
            return Ok((RenderInput::Text(data.clone()), options));
        }
        data.as_bytes().to_vec()
    } else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "Provide content fields (text, markdown, html, svg, url, qr, barcode, blocks, template_id) or content_type + data/data_base64",
        ));
    };
    let filename = req.filename.clone().unwrap_or_else(|| "input.bin".into());
    let ct_hint = req.content_type.clone();
    let detected = match ct_hint.as_deref() {
        Some(h) => ContentType::from_hint(h).unwrap_or_else(|| detect_content_type(&filename, &bytes)),
        None => detect_content_type(&filename, &bytes),
    };
    if detected == ContentType::Pdf {
        let pdf_options = PdfOptions {
            render: options.clone(),
            pages: req.pages.clone().map(PageSelection::new),
            mode: parse_pdf_mode(req.mode.as_deref())?,
            ..PdfOptions::default()
        };
        return Ok((RenderInput::Pdf { bytes, options: pdf_options }, options));
    }
    options.width_px = options.width_px.max(1);
    Ok((
        RenderInput::File {
            bytes,
            filename,
            format: ct_hint.or_else(|| Some(detected.as_str().to_string())),
        },
        options,
    ))
}

fn render_options_from_form(form: &HashMap<String, String>) -> RenderOptions {
    let mut opts = RenderOptions::default();
    let getbool = |k: &str| -> bool {
        form.get(k).map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes" | "on")).unwrap_or(false)
    };
    if let Some(a) = form.get("algorithm").or_else(|| form.get("dither")) {
        if let Ok(algo) = printer_raster::DitherAlgorithm::from_id(a) {
            opts.dither.algorithm = Some(algo);
        }
    }
    if let Some(v) = form.get("threshold").and_then(|v| v.parse::<u8>().ok()) {
        opts.threshold = Some(v);
    }
    if let Some(v) = form.get("intensity").and_then(|v| v.parse::<f64>().ok()) {
        opts.dither.intensity = Some(v);
    }
    if form.contains_key("invert") {
        opts.invert = getbool("invert");
    }
    if let Some(v) = form.get("contrast").and_then(|v| v.parse::<f64>().ok()) {
        opts.contrast = Some(v);
    }
    if let Some(v) = form.get("brightness").and_then(|v| v.parse::<f64>().ok()) {
        opts.brightness = Some(v);
    }
    if let Some(v) = form.get("gamma").and_then(|v| v.parse::<f64>().ok()) {
        opts.gamma = Some(v);
    }
    if let Some(v) = form.get("exposure").and_then(|v| v.parse::<f64>().ok()) {
        opts.exposure = Some(v);
    }
    if let Some(v) = form.get("sharpness").and_then(|v| v.parse::<f64>().ok()) {
        opts.sharpness = Some(v);
    }
    if form.contains_key("auto_contrast") {
        opts.auto_contrast = getbool("auto_contrast");
    }
    if form.contains_key("trim") {
        opts.trim = getbool("trim");
    }
    if let Some(v) = form.get("width").and_then(|v| v.parse::<u32>().ok()) {
        opts.width_px = v;
    }
    opts
}

struct ParsedUpload {
    bytes: Vec<u8>,
    filename: Option<String>,
    options: RenderOptions,
    form: HashMap<String, String>,
}

async fn parse_upload(headers: &HeaderMap, request: Request) -> Result<ParsedUpload, ApiError> {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    if ct.starts_with("multipart/form-data") {
        let mut multipart = <Multipart as FromRequest<()>>::from_request(request, &())
            .await
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_multipart", format!("Invalid multipart upload: {}", e)))?;
        let mut bytes: Option<Vec<u8>> = None;
        let mut filename: Option<String> = None;
        let mut form: HashMap<String, String> = HashMap::new();
        while let Some(field) = multipart
            .next_field()
            .await
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_multipart", format!("Multipart error: {}", e)))?
        {
            let name = field.name().unwrap_or("").to_string();
            if name == "file" {
                filename = field.file_name().map(|s| s.to_string());
                let data = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_multipart", format!("Failed reading file field: {}", e)))?;
                bytes = Some(data.to_vec());
            } else {
                let text = field
                    .text()
                    .await
                    .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_multipart", format!("Failed reading field {}: {}", name, e)))?;
                form.insert(name, text);
            }
        }
        let bytes = bytes.ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "missing_file", "Multipart upload requires a 'file' field"))?;
        let options = render_options_from_form(&form);
        Ok(ParsedUpload { bytes, filename, options, form })
    } else {
        let bytes = <Bytes as FromRequest<()>>::from_request(request, &())
            .await
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_body", format!("Failed to read body: {}", e)))?;
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, "invalid_json", format!("Invalid JSON body: {}", e)))?;
        let filename = value.get("filename").and_then(|v| v.as_str()).map(|s| s.to_string());
        let data_field = value
            .get("data_base64")
            .or_else(|| value.get("data"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "missing_file", "JSON upload requires data_base64"))?;
        let bytes = decode_b64(data_field)?;
        let options: RenderOptions = value
            .get("options")
            .and_then(|v| serde_json::from_value::<RenderOptions>(v.clone()).ok())
            .unwrap_or_default();
        let mut form = HashMap::new();
        for key in [
            "pages", "mode", "rotate", "rotate_deg", "zoom", "whitespace_removal", "page_numbers", "separators", "format",
        ] {
            if let Some(v) = value.get(key) {
                if let Some(s) = v.as_str() {
                    form.insert(key.to_string(), s.to_string());
                } else if let Some(b) = v.as_bool() {
                    form.insert(key.to_string(), b.to_string());
                } else if let Some(n) = v.as_u64() {
                    form.insert(key.to_string(), n.to_string());
                } else if let Some(f) = v.as_f64() {
                    form.insert(key.to_string(), f.to_string());
                }
            }
        }
        Ok(ParsedUpload { bytes, filename, options, form })
    }
}

fn pdf_options_for(upload: &ParsedUpload) -> Result<PdfOptions, ApiError> {
    let pages = upload.form.get("pages").cloned().map(PageSelection::new);
    let mode = parse_pdf_mode(upload.form.get("mode").map(|s| s.as_str()))?;
    let rotate_deg = upload
        .form
        .get("rotate_deg")
        .or_else(|| upload.form.get("rotate"))
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(0);
    let zoom = upload.form.get("zoom").and_then(|v| v.parse::<f64>().ok()).unwrap_or(1.0);
    let get_bool = |key: &str| -> bool {
        upload
            .form
            .get(key)
            .map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes"))
            .unwrap_or(false)
    };
    Ok(PdfOptions {
        render: upload.options.clone(),
        pages,
        mode,
        rotate_deg,
        zoom,
        crop: None,
        whitespace_removal: get_bool("whitespace_removal"),
        page_numbers: get_bool("page_numbers"),
        separators: upload
            .form
            .get("separators")
            .map(|v| matches!(v.to_lowercase().as_str(), "true" | "1" | "yes"))
            .unwrap_or(true),
    })
}

// ---------------------------------------------------------------------------
// Submission helper
// ---------------------------------------------------------------------------

async fn submit_response(
    state: &Arc<AppState>,
    input: RenderInput,
    options: RenderOptions,
) -> Result<Response, ApiError> {
    let job = state
        .service
        .submit(input, SubmitOptions { render: options, render_only: false })
        .await?;
    Ok((StatusCode::ACCEPTED, Json(json!({"job": job}))).into_response())
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct DevicesQuery {
    #[serde(default)]
    timeout_ms: Option<u64>,
}

async fn devices(
    State(state): State<Arc<AppState>>,
    Query(query): Query<DevicesQuery>,
) -> Result<Json<Value>, ApiError> {
    // 6 s default: Windows BLE discovery is noticeably slower than CoreBluetooth.
    let timeout_ms = query.timeout_ms.unwrap_or(6000).clamp(500, 15_000);
    let devices = state.service.scan(timeout_ms).await?;
    Ok(Json(json!({"devices": devices})))
}

async fn printer_status(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(serde_json::to_value(state.service.status()).unwrap_or_else(|_| json!({})))
}

async fn printer_info(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(state.service.info())
}

async fn printer_connect(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ConnectReq>,
) -> Result<Json<Value>, ApiError> {
    if let Some(profile) = &req.profile {
        if get_profile(profile).is_err() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", format!("Unknown printer profile: {}", profile)));
        }
    }
    if req.emulator == Some(true) && !state.config.emulator {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_input",
            "The emulator is selected at daemon startup with --emulator or config.emulator=true",
        ));
    }
    // An omitted device selector uses the configured device name (saved by `openprint connect`)
    // instead of letting a scan pick an arbitrary nearby BLE peripheral.
    let selector = if state.config.emulator {
        None
    } else {
        req.device
            .clone()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| state.config.device_name.clone().filter(|value| !value.trim().is_empty()))
    };
    let info = state.service.connect_with_profile(selector.as_deref(), req.profile.as_deref()).await?;
    Ok(Json(json!({"connected": true, "device": info})))
}

async fn printer_disconnect(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    state.service.disconnect().await?;
    Ok(Json(json!({"connected": false})))
}

async fn printer_feed(
    State(state): State<Arc<AppState>>,
    Json(req): Json<FeedReq>,
) -> Result<Json<Value>, ApiError> {
    let result = state.service.feed(req.lines.unwrap_or(5)).await?;
    Ok(Json(result))
}

async fn printer_test(State(state): State<Arc<AppState>>) -> Result<Response, ApiError> {
    let job = state.service.test_print().await?;
    Ok((StatusCode::ACCEPTED, Json(json!({"job": job}))).into_response())
}

async fn print_text(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TextReq>,
) -> Result<Response, ApiError> {
    submit_response(&state, RenderInput::Text(req.text), req.options).await
}

async fn print_markdown(
    State(state): State<Arc<AppState>>,
    Json(req): Json<MarkdownReq>,
) -> Result<Response, ApiError> {
    let content = req.markdown.or(req.text).ok_or_else(|| {
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", "Provide 'markdown' (or 'text')")
    })?;
    submit_response(&state, RenderInput::Markdown(content), req.options).await
}

async fn print_html(
    State(state): State<Arc<AppState>>,
    Json(req): Json<HtmlReq>,
) -> Result<Response, ApiError> {
    let content = req.html.or(req.text).ok_or_else(|| {
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", "Provide 'html'")
    })?;
    submit_response(&state, RenderInput::Html(content), req.options).await
}

async fn print_svg(
    State(state): State<Arc<AppState>>,
    Json(req): Json<SvgReq>,
) -> Result<Response, ApiError> {
    let svg = req.svg.or(req.data).ok_or_else(|| {
        ApiError::new(StatusCode::BAD_REQUEST, "invalid_input", "Provide 'svg'")
    })?;
    submit_response(&state, RenderInput::Svg(svg.into_bytes()), req.options).await
}

async fn print_qr(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TextValueReq>,
) -> Result<Response, ApiError> {
    submit_response(&state, RenderInput::Qr(req.text), req.options).await
}

async fn print_barcode(
    State(state): State<Arc<AppState>>,
    Json(req): Json<TextValueReq>,
) -> Result<Response, ApiError> {
    submit_response(&state, RenderInput::Barcode(req.text), req.options).await
}

async fn print_url(
    State(state): State<Arc<AppState>>,
    Json(req): Json<UrlReq>,
) -> Result<Response, ApiError> {
    // Validate early so SSRF errors are returned as 400 with a clear code.
    printer_core::validate_url_for_fetch(&req.url).await.map_err(ApiError::from)?;
    let _ = req.mode;
    submit_response(&state, RenderInput::Url(req.url), req.options).await
}

async fn print_random(
    State(state): State<Arc<AppState>>,
    Json(req): Json<RandomReq>,
) -> Result<Response, ApiError> {
    let params = printer_core::GenParams {
        seed: req.seed.unwrap_or(0),
        width: req.width.unwrap_or(384),
        height: req.height.unwrap_or(384),
        complexity: req.complexity.unwrap_or(0.5),
        density: req.density.unwrap_or(0.5),
        style: req.style,
        count: req.count.unwrap_or(1),
        extra: Value::Null,
    };
    submit_response(&state, RenderInput::Random { kind: req.kind, params }, req.options).await
}

async fn print_composition(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CompositionReq>,
) -> Result<Response, ApiError> {
    submit_response(&state, RenderInput::Composition(req.blocks), req.options).await
}

async fn print_image(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    let upload = parse_upload(&headers, request).await?;
    let input = RenderInput::Image {
        bytes: upload.bytes,
        filename: upload.filename.clone(),
    };
    submit_response(&state, input, upload.options).await
}

async fn print_pdf(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    let upload = parse_upload(&headers, request).await?;
    let options = pdf_options_for(&upload)?;
    let render = options.render.clone();
    let input = RenderInput::Pdf { bytes: upload.bytes, options };
    submit_response(&state, input, render).await
}

async fn print_file(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    let upload = parse_upload(&headers, request).await?;
    let filename = upload.filename.clone().unwrap_or_else(|| "upload.bin".into());
    let format = upload.form.get("format").cloned();
    let ct = match format.as_deref().and_then(ContentType::from_hint) {
        Some(c) => c,
        None => detect_content_type(&filename, &upload.bytes),
    };
    if ct == ContentType::Pdf {
        let options = pdf_options_for(&upload)?;
        return submit_response(&state, RenderInput::Pdf { bytes: upload.bytes, options: options.clone() }, options.render).await;
    }
    let input = RenderInput::File { bytes: upload.bytes, filename, format };
    submit_response(&state, input, upload.options).await
}

async fn render_endpoint(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GenericRenderReq>,
) -> Result<Json<Value>, ApiError> {
    let (input, options) = generic_to_input(&req)?;
    let (job, content) = state
        .service
        .submit_with_content(input, SubmitOptions { render: options, render_only: true })
        .await?;
    let content = content.ok_or_else(|| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", "Render did not produce content"))?;
    let png = render_png(&content).map_err(ApiError::from)?;
    Ok(Json(json!({
        "job_id": job.id,
        "png_base64": base64::engine::general_purpose::STANDARD.encode(&png),
        "width_px": content.width_px,
        "height_px": content.height_px,
        "text_preview": content.text_preview,
        "metadata": job.metadata,
        "meta": content.meta,
    })))
}

async fn preview_endpoint(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
    Json(req): Json<GenericRenderReq>,
) -> Result<Response, ApiError> {
    let (input, options) = generic_to_input(&req)?;
    let (content, png) = state.service.render_preview(input, &options).await?;
    let wants_json = query.get("format").map(|f| f == "json").unwrap_or(false)
        || headers
            .get(header::ACCEPT)
            .and_then(|v| v.to_str().ok())
            .map(|a| a.contains("application/json"))
            .unwrap_or(false);
    if wants_json {
        Ok(Json(json!({
            "png_base64": base64::engine::general_purpose::STANDARD.encode(&png),
            "width_px": content.width_px,
            "height_px": content.height_px,
            "text_preview": content.text_preview,
            "meta": content.meta,
        }))
        .into_response())
    } else {
        let mut response = Response::new(axum::body::Body::from(png));
        response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
        Ok(response)
    }
}

async fn estimate_endpoint(
    State(state): State<Arc<AppState>>,
    Json(req): Json<GenericRenderReq>,
) -> Result<Json<Value>, ApiError> {
    let (input, options) = generic_to_input(&req)?;
    let est = state.service.estimate_paper(input, &options).await?;
    Ok(Json(serde_json::to_value(est).unwrap_or_else(|_| json!({}))))
}

async fn jobs_list(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({"jobs": state.service.list_jobs()}))
}

async fn job_get(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Result<Json<Value>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "Invalid job id"))?;
    let job = state
        .service
        .get_job(&id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "not_found", "Job not found"))?;
    Ok(Json(json!({"job": job})))
}

async fn job_cancel(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Result<Json<Value>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "Invalid job id"))?;
    match state.service.cancel(&id) {
        Ok(job) => Ok(Json(json!({"job": job}))),
        Err(ServiceError::NotFound(_)) => Err(ApiError::new(StatusCode::NOT_FOUND, "not_found", "Job not found")),
        Err(e) => Err(ApiError::from(e)),
    }
}

async fn job_retry(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Result<Json<Value>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "Invalid job id"))?;
    match state.service.retry(&id) {
        Ok(job) => Ok(Json(json!({"job": job}))),
        Err(ServiceError::NotFound(_)) => Err(ApiError::new(StatusCode::NOT_FOUND, "not_found", "Job not found")),
        Err(e) => Err(ApiError::from(e)),
    }
}

async fn job_duplicate(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Result<Json<Value>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_id", "Invalid job id"))?;
    match state.service.duplicate(&id) {
        Ok(job) => Ok(Json(json!({"job": job}))),
        Err(ServiceError::NotFound(_)) => Err(ApiError::new(StatusCode::NOT_FOUND, "not_found", "Job not found")),
        Err(e) => Err(ApiError::from(e)),
    }
}

async fn jobs_cancel_all(State(state): State<Arc<AppState>>) -> Json<Value> {
    let cancelled = state.service.cancel_all();
    Json(json!({"cancelled": cancelled}))
}

async fn queue_pause(State(state): State<Arc<AppState>>) -> Json<Value> {
    state.service.pause();
    Json(json!({"paused": true}))
}

async fn queue_resume(State(state): State<Arc<AppState>>) -> Json<Value> {
    state.service.resume();
    Json(json!({"paused": false}))
}

async fn events_sse(State(state): State<Arc<AppState>>) -> Sse<impl futures::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.service.subscribe();
    let stream = futures::stream::unfold(rx, |mut rx: broadcast::Receiver<printer_core::ServiceEvent>| async move {
        loop {
            match rx.recv().await {
                Ok(event) => {
                    let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".into());
                    let sse = Event::default().event("service").data(data);
                    return Some((Ok::<_, Infallible>(sse), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(mut socket: WebSocket, state: Arc<AppState>) {
    let mut rx = state.service.subscribe();
    loop {
        tokio::select! {
            event = rx.recv() => {
                match event {
                    Ok(event) => {
                        let text = serde_json::to_string(&event).unwrap_or_else(|_| "{}".into());
                        if socket.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let t = text.trim();
                        if t == "ping" || t == "\"ping\"" {
                            let _ = socket.send(Message::Text("{\"type\":\"pong\"}".into())).await;
                        } else if t.contains("ping") {
                            let _ = socket.send(Message::Text("{\"type\":\"pong\"}".into())).await;
                        }
                    }
                    Some(Ok(Message::Ping(data))) => {
                        let _ = socket.send(Message::Pong(data)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}

async fn automations_list(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(state.automation.describe())
}

async fn automation_trigger(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
) -> Result<Json<Value>, ApiError> {
    match state.automation.trigger_manual(&id).await {
        Ok(record) => Ok(Json(record)),
        Err(e) => {
            let status = if e.contains("Unknown") { StatusCode::NOT_FOUND } else { StatusCode::BAD_REQUEST };
            Err(ApiError::new(status, "automation_error", e))
        }
    }
}

async fn webhook_trigger(
    State(state): State<Arc<AppState>>,
    AxPath(id): AxPath<String>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    match state.automation.trigger_webhook(&id, Some(&payload)).await {
        Ok(record) => Ok(Json(record)),
        Err(e) => {
            let status = if e.contains("No webhook") { StatusCode::NOT_FOUND } else { StatusCode::BAD_REQUEST };
            Err(ApiError::new(status, "automation_error", e))
        }
    }
}

async fn automations_history(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({"history": state.automation.history()}))
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

pub fn app(state: Arc<AppState>) -> Router {
    let max_body = state.config.limits.max_body_bytes;
    let remote_origins = state.config.daemon.remote_enabled;

    let protected = Router::new()
        .route("/v1/devices", get(devices))
        .route("/v1/printer/status", get(printer_status))
        .route("/v1/printer/info", get(printer_info))
        .route("/v1/printer/connect", post(printer_connect))
        .route("/v1/printer/disconnect", post(printer_disconnect))
        .route("/v1/printer/feed", post(printer_feed))
        .route("/v1/printer/test", post(printer_test))
        .route("/v1/print/text", post(print_text))
        .route("/v1/print/markdown", post(print_markdown))
        .route("/v1/print/html", post(print_html))
        .route("/v1/print/svg", post(print_svg))
        .route("/v1/print/image", post(print_image))
        .route("/v1/print/pdf", post(print_pdf))
        .route("/v1/print/file", post(print_file))
        .route("/v1/print/url", post(print_url))
        .route("/v1/print/qr", post(print_qr))
        .route("/v1/print/barcode", post(print_barcode))
        .route("/v1/print/random", post(print_random))
        .route("/v1/print/composition", post(print_composition))
        .route("/v1/render", post(render_endpoint))
        .route("/v1/preview", post(preview_endpoint))
        .route("/v1/estimate", post(estimate_endpoint))
        .route("/v1/jobs", get(jobs_list))
        .route("/v1/jobs/cancel-all", post(jobs_cancel_all))
        .route("/v1/jobs/{id}", get(job_get).delete(job_cancel))
        .route("/v1/jobs/{id}/retry", post(job_retry))
        .route("/v1/jobs/{id}/duplicate", post(job_duplicate))
        .route("/v1/queue/pause", post(queue_pause))
        .route("/v1/queue/resume", post(queue_resume))
        .route("/v1/events", get(events_sse))
        .route("/v1/ws", get(ws_handler))
        .route("/v1/automations", get(automations_list))
        .route("/v1/automations/history", get(automations_history))
        .route("/v1/automations/{id}/trigger", post(automation_trigger))
        .route("/v1/webhooks/{id}", post(webhook_trigger))
        .layer(DefaultBodyLimit::max(max_body))
        .layer(RequestBodyLimitLayer::new(max_body))
        .layer(middleware::from_fn_with_state(state.clone(), rate_middleware))
        .layer(middleware::from_fn_with_state(state.clone(), auth_middleware))
        .with_state(state.clone());

    let public = Router::new()
        .route("/health", get(health))
        .route("/openapi.json", get(openapi_handler))
        .with_state(state.clone());

    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin: &HeaderValue, _req: &axum::http::request::Parts| {
            let Ok(o) = origin.to_str() else { return false };
            let local = o == "http://localhost"
                || o.starts_with("http://localhost:")
                || o == "http://127.0.0.1"
                || o.starts_with("http://127.0.0.1:")
                || o == "https://localhost"
                || o.starts_with("https://localhost:")
                || o == "tauri://localhost"
                || o == "http://tauri.localhost"
                || o == "https://tauri.localhost";
            local || (remote_origins && o.starts_with("https://"))
        }))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            HeaderName::from_static("x-openprint-token"),
            HeaderName::from_static("x-openprint-webhook-secret"),
        ]);

    public.merge(protected).layer(cors)
}

pub fn openapi_spec() -> Value {
    let op = |summary: &str, request_body: bool, status: &str| {
        json!({
            "summary": summary,
            "security": [{"bearerAuth": []}],
            "responses": {
                status: {"description": "OK"},
                "400": {"description": "Validation error"},
                "401": {"description": "Unauthorized"},
                "409": {"description": "Printer not connected"},
                "413": {"description": "Payload too large"},
                "429": {"description": "Rate limited"}
            },
            "requestBody": if request_body { json!({"required": true, "content": {"application/json": {"schema": {"type": "object"}}}}) } else { Value::Null }
        })
    };
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": "OpenPrint Daemon API",
            "version": env!("CARGO_PKG_VERSION"),
            "description": "Local-first thermal printer daemon API. Emulator results are simulated."
        },
        "servers": [{"url": "http://127.0.0.1:8732"}],
        "components": {
            "securitySchemes": {
                "bearerAuth": {"type": "http", "scheme": "bearer", "description": "Authorization: Bearer <token> or X-OpenPrint-Token"},
                "webhookSecret": {"type": "apiKey", "in": "header", "name": "X-OpenPrint-Webhook-Secret"}
            },
            "schemas": {
                "Job": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string", "format": "uuid"},
                        "status": {"type": "string", "enum": ["pending", "rendering", "ready", "transmitting", "transmitted", "completed", "failed", "cancelled"]},
                        "progress": {"type": "number"},
                        "bytes_transmitted": {"type": "integer"},
                        "total_bytes": {"type": "integer"},
                        "error": {"type": "string", "nullable": true},
                        "metadata": {"type": "object"},
                        "result": {"type": "object", "nullable": true}
                    }
                },
                "RenderOptions": {
                    "type": "object",
                    "properties": {
                        "width_px": {"type": "integer", "default": 384},
                        "dither": {"type": "object"},
                        "threshold": {"type": "integer"},
                        "invert": {"type": "boolean"},
                        "contrast": {"type": "number"},
                        "brightness": {"type": "number"},
                        "gamma": {"type": "number"},
                        "exposure": {"type": "number"},
                        "sharpness": {"type": "number"},
                        "auto_contrast": {"type": "boolean"},
                        "trim": {"type": "boolean"},
                        "max_rows": {"type": "integer"}
                    }
                }
            }
        },
        "paths": {
            "/health": {"get": {"summary": "Health check (unauthenticated)", "responses": {"200": {"description": "OK"}}}},
            "/openapi.json": {"get": {"summary": "OpenAPI document (unauthenticated)", "responses": {"200": {"description": "OpenAPI 3.0.3 JSON"}}}},
            "/v1/devices": {"get": op("Scan BLE printers plus the simulated emulator", false, "200")},
            "/v1/printer/status": {"get": op("Printer connection, status and recent jobs", false, "200")},
            "/v1/printer/info": {"get": op("Printer profile and capabilities", false, "200")},
            "/v1/printer/connect": {"post": op("Connect to a printer", true, "200")},
            "/v1/printer/disconnect": {"post": op("Disconnect printer", false, "200")},
            "/v1/printer/feed": {"post": op("Feed blank paper", true, "200")},
            "/v1/printer/test": {"post": op("Print a test page", false, "202")},
            "/v1/print/text": {"post": op("Print plain text", true, "202")},
            "/v1/print/markdown": {"post": op("Print markdown", true, "202")},
            "/v1/print/html": {"post": op("Print HTML (reader mode)", true, "202")},
            "/v1/print/svg": {"post": op("Print SVG rasterized via resvg", true, "202")},
            "/v1/print/image": {"post": op("Print an image (multipart file or JSON base64)", true, "202")},
            "/v1/print/pdf": {"post": op("Print a PDF (multipart file or JSON base64; modes original/reflow/poster/section)", true, "202")},
            "/v1/print/file": {"post": op("Print any uploaded file with content detection", true, "202")},
            "/v1/print/url": {"post": op("Fetch and print a URL with SSRF protections", true, "202")},
            "/v1/print/qr": {"post": op("Print a QR code", true, "202")},
            "/v1/print/barcode": {"post": op("Print a Code 128B barcode", true, "202")},
            "/v1/print/random": {"post": op("Print deterministic generated content", true, "202")},
            "/v1/print/composition": {"post": op("Print composition blocks", true, "202")},
            "/v1/render": {"post": op("Render only; returns base64 PNG and metadata", true, "200")},
            "/v1/preview": {"post": op("Render preview PNG (or JSON base64 with Accept: application/json)", true, "200")},
            "/v1/estimate": {"post": op("Estimate paper usage without printing", true, "200")},
            "/v1/jobs": {"get": op("List jobs", false, "200")},
            "/v1/jobs/cancel-all": {"post": op("Cancel all active jobs", false, "200")},
            "/v1/jobs/{id}": {
                "get": op("Get a job", false, "200"),
                "delete": op("Cancel a job", false, "200")
            },
            "/v1/jobs/{id}/retry": {"post": op("Retry a job", false, "200")},
            "/v1/jobs/{id}/duplicate": {"post": op("Duplicate a job", false, "200")},
            "/v1/queue/pause": {"post": op("Pause queue processing", false, "200")},
            "/v1/queue/resume": {"post": op("Resume queue processing", false, "200")},
            "/v1/events": {"get": {"summary": "Server-Sent Events stream of service events", "security": [{"bearerAuth": []}], "responses": {"200": {"description": "text/event-stream"}}}},
            "/v1/ws": {"get": {"summary": "WebSocket event stream (sends service events, accepts ping)", "security": [{"bearerAuth": []}], "responses": {"101": {"description": "Switching Protocols"}}}},
            "/v1/automations": {"get": op("List automation rules", false, "200")},
            "/v1/automations/history": {"get": op("Automation run history", false, "200")},
            "/v1/automations/{id}/trigger": {"post": op("Trigger an automation rule manually", false, "200")},
            "/v1/webhooks/{id}": {"post": {"summary": "Trigger a webhook automation rule", "security": [{"bearerAuth": []}, {"webhookSecret": []}], "requestBody": {"content": {"application/json": {"schema": {"type": "object"}}}}, "responses": {"200": {"description": "Run record"}, "400": {"description": "Error"}}}}
        }
    })
}

fn resolve_host(options: &DaemonOptions, config: &Config) -> Result<String, String> {
    if let Some(host) = &options.host {
        if options.remote && config.daemon.remote_enabled && (host == "0.0.0.0" || host == "::") {
            return Ok(host.clone());
        }
        if host == "0.0.0.0" || host == "::" {
            if !(options.remote && config.daemon.remote_enabled) {
                return Err("Refusing to bind to a non-loopback address without both --remote and daemon.remote_enabled=true".into());
            }
        }
        return Ok(host.clone());
    }
    if options.remote {
        if !config.daemon.remote_enabled {
            return Err("--remote requires daemon.remote_enabled=true in config.json".into());
        }
        Ok(config.daemon.remote_bind.clone())
    } else {
        Ok("127.0.0.1".into())
    }
}

pub async fn run(options: DaemonOptions) -> anyhow::Result<()> {
    let path = options.config_path.clone().unwrap_or_else(config_path);
    let existed = path.exists();
    let raw_before: Option<Config> = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok());
    let mut config = Config::load(Some(&path));
    if options.emulator {
        config.emulator = true;
    }
    if let Some(token) = &options.token {
        if !token.is_empty() {
            config.daemon.token = token.clone();
        }
    }
    if !config.daemon.token.is_empty() && (!existed || raw_before.as_ref().map(|c| c.daemon.token.is_empty()).unwrap_or(true)) {
        if let Err(e) = config.save(Some(&path)) {
            eprintln!("Warning: could not save config (token will not persist): {}", e);
        }
    }
    let host = resolve_host(&options, &config).map_err(|e| anyhow::anyhow!(e))?;
    let port = options.port.unwrap_or(config.daemon.port);
    let queue_path = Some(path.parent().unwrap_or(std::path::Path::new(".")).join("jobs.json"));
    let automation_history_path = Some(path.parent().unwrap_or(std::path::Path::new(".")).join("automation-history.json"));
    let token = config.effective_token();
    let state = Arc::new(AppState::new(config.clone(), Some(path.clone()), queue_path, automation_history_path, Some(token.clone())));
    let router = app(state.clone());

    if config.automation.enabled {
        let engine = state.automation.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            loop {
                interval.tick().await;
                let _ = engine.tick(chrono::Local::now()).await;
                let _ = engine.watch_tick().await;
            }
        });
    }

    let addr = format!("{}:{}", host, port);
    let listener = tokio::net::TcpListener::bind(&addr).await.map_err(|e| anyhow::anyhow!("Failed to bind {}: {}", addr, e))?;
    // Explicit local startup banner (the only place the token is printed).
    println!("OpenPrint daemon listening on http://{}", addr);
    println!("Bearer token: {}", token);
    if config.emulator {
        println!("Printer: emulator (SIMULATED virtual device)");
    } else if let Some(dev) = &config.device_name {
        println!("Printer: configured BLE device '{}'", dev);
    } else {
        println!("Printer: not connected (use POST /v1/printer/connect or enable emulator)");
    }
    if host != "127.0.0.1" && host != "localhost" {
        println!("WARNING: remote binding enabled; protect the token and use HTTPS on untrusted networks.");
    }
    axum::serve(listener, router).await.map_err(|e| anyhow::anyhow!("Server error: {}", e))?;
    Ok(())
}
