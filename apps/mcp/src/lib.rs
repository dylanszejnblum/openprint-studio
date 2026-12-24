//! OpenPrint MCP server: JSON-RPC 2.0 over stdio (newline-delimited JSON) and HTTP.

use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use base64::Engine;
use printer_core::{
    config_path, Config, GenParams, PageSelection, PdfMode, PdfOptions, PrinterService, RenderInput,
    RenderOptions, SubmitOptions,
};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct McpOptions {
    pub config_path: Option<PathBuf>,
    pub emulator: bool,
    pub allow_print: bool,
    pub daemon_url: Option<String>,
    pub token: Option<String>,
    pub http_port: Option<u16>,
    pub verbose: bool,
}

impl Default for McpOptions {
    fn default() -> Self {
        McpOptions {
            config_path: None,
            emulator: false,
            allow_print: false,
            daemon_url: None,
            token: None,
            http_port: None,
            verbose: false,
        }
    }
}

const PRINT_TOOLS: &[&str] = &[
    "print_text",
    "print_image",
    "print_pdf",
    "print_file",
    "print_markdown",
    "print_html",
    "print_svg",
    "print_url",
    "print_qr",
    "print_barcode",
    "print_random",
    "print_composition",
];

struct Inner {
    service: Option<PrinterService>,
    allow_print: bool,
    token: String,
    daemon_url: Option<String>,
    client: reqwest::Client,
}

#[derive(Clone)]
pub struct McpServer {
    inner: Arc<Inner>,
}

fn const_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    ab.ct_eq(bb).into()
}

impl McpServer {
    pub fn new(options: &McpOptions) -> anyhow::Result<Self> {
        let path = options.config_path.clone().unwrap_or_else(config_path);
        let mut config = Config::load(Some(&path));
        if options.emulator {
            config.emulator = true;
        }
        let allow_print = options.allow_print
            || config.mcp.allow_print
            || std::env::var("OPENPRINT_MCP_ALLOW_PRINT")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false);
        let token = options
            .token
            .clone()
            .filter(|t| !t.is_empty())
            .or_else(|| std::env::var("OPENPRINT_TOKEN").ok().filter(|t| !t.is_empty()))
            .unwrap_or_else(|| config.effective_token());
        let daemon_url = options
            .daemon_url
            .clone()
            .filter(|u| !u.is_empty())
            .or_else(|| std::env::var("OPENPRINT_DAEMON_URL").ok().filter(|u| !u.is_empty()))
            .map(|u| u.trim_end_matches('/').to_string());
        let service = if daemon_url.is_some() {
            None
        } else {
            Some(PrinterService::new(config.clone(), Some(path), None))
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()?;
        let _ = &config;
        Ok(McpServer {
            inner: Arc::new(Inner { service, allow_print, token, daemon_url, client }),
        })
    }

    fn service(&self) -> Result<&PrinterService, String> {
        self.inner
            .service
            .as_ref()
            .ok_or_else(|| "Internal error: in-process service unavailable".to_string())
    }

    pub fn allow_print(&self) -> bool {
        self.inner.allow_print
    }

    // ------------------------------------------------------------------
    // JSON-RPC dispatch
    // ------------------------------------------------------------------

    pub async fn handle_value(&self, request: Value) -> Option<Value> {
        if let Some(arr) = request.as_array() {
            let mut responses = Vec::new();
            for item in arr {
                if let Some(r) = self.handle_single(item.clone()).await {
                    responses.push(r);
                }
            }
            if responses.is_empty() {
                None
            } else {
                Some(Value::Array(responses))
            }
        } else {
            self.handle_single(request).await
        }
    }

    async fn handle_single(&self, request: Value) -> Option<Value> {
        let id = request.get("id").cloned();
        let method = request.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
        if method.starts_with("notifications/") {
            return None;
        }
        if id.is_none() && !method.is_empty() {
            // Notification without id: do not respond.
            return None;
        }
        let response = match method {
            "initialize" => {
                let protocol_version = params
                    .get("protocolVersion")
                    .and_then(|v| v.as_str())
                    .unwrap_or("2024-11-05");
                let _ = protocol_version;
                json!({
                    "protocolVersion": "2024-11-05",
                    "serverInfo": {"name": "openprint", "version": env!("CARGO_PKG_VERSION")},
                    "capabilities": {"tools": {}},
                    "instructions": "OpenPrint local-first thermal printer tools. Emulator output is simulated. Print tools require --allow-print."
                })
            }
            "ping" => json!({}),
            "tools/list" => json!({"tools": tool_definitions()}),
            "tools/call" => match self.call_tool(&params).await {
                Ok(result) => result,
                Err(message) => error_tool_result(&message),
            },
            _ => {
                return Some(json!({
                    "jsonrpc": "2.0",
                    "id": id.unwrap_or(Value::Null),
                    "error": {"code": -32601, "message": format!("Method not found: {}", method)}
                }));
            }
        };
        Some(json!({
            "jsonrpc": "2.0",
            "id": id.unwrap_or(Value::Null),
            "result": response
        }))
    }

    // ------------------------------------------------------------------
    // Tool dispatch
    // ------------------------------------------------------------------

    async fn call_tool(&self, params: &Value) -> Result<Value, String> {
        let name = params
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "tools/call requires params.name".to_string())?;
        let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
        if PRINT_TOOLS.contains(&name) && !self.inner.allow_print {
            return Ok(error_tool_result(
                "Print tools are disabled. Enable them by passing --allow-print, setting mcp.allow_print=true in config.json, or setting OPENPRINT_MCP_ALLOW_PRINT=1. Non-printing tools (render_preview, estimate_paper, list_print_jobs, cancel_print_job, printer_status, printer_info) remain available.",
            ));
        }
        let value = match name {
            "discover_printers" => self.tool_discover().await?,
            "connect_printer" => self.tool_connect(&args).await?,
            "printer_status" => self.tool_status().await?,
            "printer_info" => self.tool_info().await?,
            "print_text" => self.tool_print_text(&args).await?,
            "print_markdown" => self.tool_print_markdown(&args).await?,
            "print_html" => self.tool_print_html(&args).await?,
            "print_svg" => self.tool_print_svg(&args).await?,
            "print_image" => self.tool_print_image(&args).await?,
            "print_pdf" => self.tool_print_pdf(&args).await?,
            "print_file" => self.tool_print_file(&args).await?,
            "print_url" => self.tool_print_url(&args).await?,
            "print_qr" => self.tool_print_qr(&args).await?,
            "print_barcode" => self.tool_print_barcode(&args).await?,
            "print_random" => self.tool_print_random(&args).await?,
            "print_composition" => self.tool_print_composition(&args).await?,
            "render_preview" => self.tool_render_preview(&args).await?,
            "estimate_paper" => self.tool_estimate(&args).await?,
            "list_print_jobs" => self.tool_list_jobs().await?,
            "cancel_print_job" => self.tool_cancel_job(&args).await?,
            other => return Err(format!("Unknown tool: {}", other)),
        };
        Ok(ok_tool_result(&value))
    }

    async fn daemon_request(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
        let base = self
            .inner
            .daemon_url
            .as_ref()
            .ok_or_else(|| "No daemon URL configured".to_string())?;
        let url = format!("{}{}", base, path);
        let mut req = self
            .inner
            .client
            .request(method, &url)
            .bearer_auth(&self.inner.token);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let resp = req.send().await.map_err(|e| format!("Daemon request failed: {}", e))?;
        let status = resp.status();
        let bytes = resp.bytes().await.map_err(|e| format!("Failed to read daemon response: {}", e))?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({"raw": String::from_utf8_lossy(&bytes)}));
        if !status.is_success() {
            let message = value
                .get("message")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Daemon returned HTTP {}", status.as_u16()));
            return Err(message);
        }
        Ok(value)
    }

    fn use_daemon(&self) -> bool {
        self.inner.daemon_url.is_some()
    }

    async fn tool_discover(&self) -> Result<Value, String> {
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::GET, "/v1/devices", None).await
        } else {
            let devices = self.service()?.scan(2000).await.map_err(|e| e.to_string())?;
            Ok(json!({"devices": devices}))
        }
    }

    async fn tool_connect(&self, args: &Value) -> Result<Value, String> {
        let device = args.get("device").and_then(|v| v.as_str());
        let profile = args.get("profile").and_then(|v| v.as_str());
        if self.use_daemon() {
            self.daemon_request(
                reqwest::Method::POST,
                "/v1/printer/connect",
                Some(json!({"device": device, "profile": profile})),
            )
            .await
        } else {
            let info = self
                .service()?
                .connect_with_profile(device, profile)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({"connected": true, "device": info}))
        }
    }

    async fn tool_status(&self) -> Result<Value, String> {
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::GET, "/v1/printer/status", None).await
        } else {
            Ok(serde_json::to_value(self.service()?.status()).map_err(|e| e.to_string())?)
        }
    }

    async fn tool_info(&self) -> Result<Value, String> {
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::GET, "/v1/printer/info", None).await
        } else {
            Ok(self.service()?.info())
        }
    }

    fn parse_options(args: &Value) -> RenderOptions {
        args.get("options")
            .and_then(|v| serde_json::from_value::<RenderOptions>(v.clone()).ok())
            .unwrap_or_default()
    }

    async fn submit_in_process(&self, input: RenderInput, options: RenderOptions) -> Result<Value, String> {
        let job = self
            .service()?
            .submit(input, SubmitOptions { render: options, render_only: false })
            .await
            .map_err(|e| e.to_string())?;
        Ok(json!({"job": job}))
    }

    async fn tool_print_text(&self, args: &Value) -> Result<Value, String> {
        let text = args.get("text").and_then(|v| v.as_str()).ok_or("print_text requires 'text'")?.to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/text", Some(json!({"text": text, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Text(text), options).await
        }
    }

    async fn tool_print_markdown(&self, args: &Value) -> Result<Value, String> {
        let md = args
            .get("markdown")
            .or_else(|| args.get("text"))
            .and_then(|v| v.as_str())
            .ok_or("print_markdown requires 'markdown' or 'text'")?
            .to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/markdown", Some(json!({"markdown": md, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Markdown(md), options).await
        }
    }

    async fn tool_print_html(&self, args: &Value) -> Result<Value, String> {
        let html = args
            .get("html")
            .or_else(|| args.get("text"))
            .and_then(|v| v.as_str())
            .ok_or("print_html requires 'html'")?
            .to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/html", Some(json!({"html": html, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Html(html), options).await
        }
    }

    async fn tool_print_svg(&self, args: &Value) -> Result<Value, String> {
        let svg = args.get("svg").and_then(|v| v.as_str()).ok_or("print_svg requires 'svg'")?.to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/svg", Some(json!({"svg": svg, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Svg(svg.into_bytes()), options).await
        }
    }

    fn load_binary(args: &Value) -> Result<(Vec<u8>, String), String> {
        if let Some(b64) = args.get("data_base64").and_then(|v| v.as_str()) {
            let s = b64.trim();
            let data = if let Some(idx) = s.find("base64,") { &s[idx + 7..] } else { s };
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data.trim())
                .map_err(|e| format!("Invalid data_base64: {}", e))?;
            let filename = args
                .get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("upload.bin")
                .to_string();
            Ok((bytes, filename))
        } else if let Some(path) = args.get("path").and_then(|v| v.as_str()) {
            let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
            let filename = args
                .get("filename")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| std::path::Path::new(path).file_name().and_then(|n| n.to_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| "upload.bin".into());
            Ok((bytes, filename))
        } else {
            Err("Provide 'data_base64' or a local 'path'".into())
        }
    }

    async fn tool_print_image(&self, args: &Value) -> Result<Value, String> {
        let (bytes, filename) = Self::load_binary(args)?;
        let options = Self::parse_options(args);
        if self.use_daemon() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            self.daemon_request(
                reqwest::Method::POST,
                "/v1/print/image",
                Some(json!({"filename": filename, "data_base64": b64, "options": options})),
            )
            .await
        } else {
            self.submit_in_process(
                RenderInput::Image { bytes, filename: Some(filename) },
                options,
            )
            .await
        }
    }

    fn pdf_options_from_args(args: &Value, options: &RenderOptions) -> PdfOptions {
        let pages = args.get("pages").and_then(|v| v.as_str()).map(PageSelection::new);
        let mode = match args.get("mode").and_then(|v| v.as_str()).map(|m| m.to_lowercase()).as_deref() {
            Some("reflow") => PdfMode::Reflow,
            Some("poster") => PdfMode::Poster,
            Some("section") => PdfMode::Section,
            _ => PdfMode::Original,
        };
        PdfOptions {
            render: options.clone(),
            pages,
            mode,
            rotate_deg: args.get("rotate_deg").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
            zoom: args.get("zoom").and_then(|v| v.as_f64()).unwrap_or(1.0),
            crop: None,
            whitespace_removal: args.get("whitespace_removal").and_then(|v| v.as_bool()).unwrap_or(false),
            page_numbers: args.get("page_numbers").and_then(|v| v.as_bool()).unwrap_or(false),
            separators: args.get("separators").and_then(|v| v.as_bool()).unwrap_or(true),
        }
    }

    async fn tool_print_pdf(&self, args: &Value) -> Result<Value, String> {
        let (bytes, filename) = Self::load_binary(args)?;
        let options = Self::parse_options(args);
        let pdf_options = Self::pdf_options_from_args(args, &options);
        if self.use_daemon() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            let mut body = serde_json::to_value(&pdf_options).unwrap_or_else(|_| json!({}));
            if let Some(obj) = body.as_object_mut() {
                obj.insert("filename".into(), json!(filename));
                obj.insert("data_base64".into(), json!(b64));
                obj.insert("options".into(), json!(options));
            }
            self.daemon_request(reqwest::Method::POST, "/v1/print/pdf", Some(body)).await
        } else {
            self.submit_in_process(RenderInput::Pdf { bytes, options: pdf_options }, options).await
        }
    }

    async fn tool_print_file(&self, args: &Value) -> Result<Value, String> {
        let (bytes, filename) = Self::load_binary(args)?;
        let options = Self::parse_options(args);
        let format = args.get("format").and_then(|v| v.as_str()).map(|s| s.to_string());
        if self.use_daemon() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            self.daemon_request(
                reqwest::Method::POST,
                "/v1/print/file",
                Some(json!({"filename": filename, "data_base64": b64, "options": options, "format": format})),
            )
            .await
        } else {
            self.submit_in_process(RenderInput::File { bytes, filename, format }, options).await
        }
    }

    async fn tool_print_url(&self, args: &Value) -> Result<Value, String> {
        let url = args.get("url").and_then(|v| v.as_str()).ok_or("print_url requires 'url'")?.to_string();
        let options = Self::parse_options(args);
        let mode = args.get("mode").and_then(|v| v.as_str());
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/url", Some(json!({"url": url, "mode": mode, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Url(url), options).await
        }
    }

    async fn tool_print_qr(&self, args: &Value) -> Result<Value, String> {
        let text = args.get("text").and_then(|v| v.as_str()).ok_or("print_qr requires 'text'")?.to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/qr", Some(json!({"text": text, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Qr(text), options).await
        }
    }

    async fn tool_print_barcode(&self, args: &Value) -> Result<Value, String> {
        let text = args.get("text").and_then(|v| v.as_str()).ok_or("print_barcode requires 'text'")?.to_string();
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/barcode", Some(json!({"text": text, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Barcode(text), options).await
        }
    }

    fn gen_params_from_args(args: &Value) -> GenParams {
        GenParams {
            seed: args.get("seed").and_then(|v| v.as_u64()).unwrap_or(0),
            width: args.get("width").and_then(|v| v.as_u64()).unwrap_or(384) as u32,
            height: args.get("height").and_then(|v| v.as_u64()).unwrap_or(384) as u32,
            complexity: args.get("complexity").and_then(|v| v.as_f64()).unwrap_or(0.5),
            density: args.get("density").and_then(|v| v.as_f64()).unwrap_or(0.5),
            style: args.get("style").and_then(|v| v.as_str()).map(|s| s.to_string()),
            count: args.get("count").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            extra: Value::Null,
        }
    }

    async fn tool_print_random(&self, args: &Value) -> Result<Value, String> {
        let kind = args
            .get("type")
            .or_else(|| args.get("kind"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let params = Self::gen_params_from_args(args);
        let options = Self::parse_options(args);
        if self.use_daemon() {
            let mut body = json!({"seed": params.seed, "width": params.width, "height": params.height, "complexity": params.complexity, "density": params.density, "style": params.style, "count": params.count, "options": options});
            if let Some(k) = &kind {
                body["type"] = json!(k);
            }
            self.daemon_request(reqwest::Method::POST, "/v1/print/random", Some(body)).await
        } else {
            self.submit_in_process(RenderInput::Random { kind, params }, options).await
        }
    }

    async fn tool_print_composition(&self, args: &Value) -> Result<Value, String> {
        let blocks = args
            .get("blocks")
            .cloned()
            .ok_or("print_composition requires 'blocks'")?;
        let options = Self::parse_options(args);
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::POST, "/v1/print/composition", Some(json!({"blocks": blocks, "options": options}))).await
        } else {
            self.submit_in_process(RenderInput::Composition(blocks), options).await
        }
    }

    fn generic_input_from_args(args: &Value) -> Result<(RenderInput, RenderOptions), String> {
        let options = Self::parse_options(args);
        if let Some(text) = args.get("text").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Text(text.to_string()), options));
        }
        if let Some(md) = args.get("markdown").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Markdown(md.to_string()), options));
        }
        if let Some(html) = args.get("html").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Html(html.to_string()), options));
        }
        if let Some(svg) = args.get("svg").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Svg(svg.as_bytes().to_vec()), options));
        }
        if let Some(url) = args.get("url").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Url(url.to_string()), options));
        }
        if let Some(qr) = args.get("qr").or_else(|| if args.get("type").and_then(|v| v.as_str()) == Some("qr") { args.get("text") } else { None }).and_then(|v| v.as_str()) {
            return Ok((RenderInput::Qr(qr.to_string()), options));
        }
        if let Some(bc) = args.get("barcode").and_then(|v| v.as_str()) {
            return Ok((RenderInput::Barcode(bc.to_string()), options));
        }
        if let Some(blocks) = args.get("blocks") {
            return Ok((RenderInput::Composition(blocks.clone()), options));
        }
        if let Some(id) = args.get("template_id").and_then(|v| v.as_str()) {
            let params = args.get("params").cloned().unwrap_or_else(|| json!({}));
            return Ok((RenderInput::Template { id: id.to_string(), params }, options));
        }
        if let Some(path) = args.get("path").and_then(|v| v.as_str()) {
            let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
            let filename = std::path::Path::new(path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();
            return Ok((RenderInput::File { bytes, filename, format: None }, options));
        }
        if let Some(b64) = args.get("data_base64").and_then(|v| v.as_str()) {
            let (bytes, filename) = Self::load_binary(args)?;
            let ct = args.get("content_type").and_then(|v| v.as_str()).unwrap_or("");
            if ct.contains("pdf") {
                let pdf_options = Self::pdf_options_from_args(args, &options);
                return Ok((RenderInput::Pdf { bytes, options: pdf_options }, options));
            }
            let format = if ct.is_empty() { None } else { Some(ct.to_string()) };
            let _ = b64;
            return Ok((RenderInput::File { bytes, filename, format }, options));
        }
        if let Some(ct) = args.get("content_type").and_then(|v| v.as_str()) {
            if let Some(data) = args.get("data").and_then(|v| v.as_str()) {
                match ct.to_lowercase().as_str() {
                    "markdown" | "text/markdown" => return Ok((RenderInput::Markdown(data.to_string()), options)),
                    "html" | "text/html" => return Ok((RenderInput::Html(data.to_string()), options)),
                    "svg" | "image/svg+xml" => return Ok((RenderInput::Svg(data.as_bytes().to_vec()), options)),
                    "qr" => return Ok((RenderInput::Qr(data.to_string()), options)),
                    "barcode" => return Ok((RenderInput::Barcode(data.to_string()), options)),
                    _ => return Ok((RenderInput::Text(data.to_string()), options)),
                }
            }
        }
        Err("Provide content fields (text, markdown, html, svg, url, qr, barcode, blocks, template_id, path or data_base64)".into())
    }

    async fn tool_render_preview(&self, args: &Value) -> Result<Value, String> {
        if self.use_daemon() {
            let options = Self::parse_options(args);
            let mut body = serde_json::Map::new();
            for key in [
                "text", "markdown", "html", "svg", "url", "qr", "barcode", "blocks", "template_id", "params",
                "content_type", "data", "data_base64", "filename", "pages", "mode",
            ] {
                if let Some(v) = args.get(key) {
                    body.insert(key.to_string(), v.clone());
                }
            }
            if args.get("path").is_some() && args.get("data_base64").is_none() {
                let (bytes, filename) = Self::load_binary(args)?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                body.insert("data_base64".into(), json!(b64));
                body.insert("filename".into(), json!(filename));
                body.remove("path");
            }
            body.insert("options".into(), serde_json::to_value(options).unwrap_or_else(|_| json!({})));
            let result = self.daemon_request(reqwest::Method::POST, "/v1/render", Some(Value::Object(body))).await?;
            return Ok(result);
        }
        let (input, options) = Self::generic_input_from_args(args)?;
        let (content, png) = self.service()?.render_preview(input, &options).await.map_err(|e| e.to_string())?;
        Ok(json!({
            "png_base64": base64::engine::general_purpose::STANDARD.encode(&png),
            "width_px": content.width_px,
            "height_px": content.height_px,
            "text_preview": content.text_preview,
            "meta": content.meta,
        }))
    }

    async fn tool_estimate(&self, args: &Value) -> Result<Value, String> {
        if self.use_daemon() {
            let options = Self::parse_options(args);
            let mut body = serde_json::Map::new();
            for key in [
                "text", "markdown", "html", "svg", "url", "qr", "barcode", "blocks", "template_id", "params",
                "content_type", "data", "data_base64", "filename", "pages", "mode",
            ] {
                if let Some(v) = args.get(key) {
                    body.insert(key.to_string(), v.clone());
                }
            }
            if args.get("path").is_some() && args.get("data_base64").is_none() {
                let (bytes, filename) = Self::load_binary(args)?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                body.insert("data_base64".into(), json!(b64));
                body.insert("filename".into(), json!(filename));
                body.remove("path");
            }
            body.insert("options".into(), serde_json::to_value(options).unwrap_or_else(|_| json!({})));
            return self.daemon_request(reqwest::Method::POST, "/v1/estimate", Some(Value::Object(body))).await;
        }
        let (input, options) = Self::generic_input_from_args(args)?;
        let est = self.service()?.estimate_paper(input, &options).await.map_err(|e| e.to_string())?;
        serde_json::to_value(est).map_err(|e| e.to_string())
    }

    async fn tool_list_jobs(&self) -> Result<Value, String> {
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::GET, "/v1/jobs", None).await
        } else {
            Ok(json!({"jobs": self.service()?.list_jobs()}))
        }
    }

    async fn tool_cancel_job(&self, args: &Value) -> Result<Value, String> {
        let id_str = args
            .get("job_id")
            .or_else(|| args.get("id"))
            .and_then(|v| v.as_str())
            .ok_or("cancel_print_job requires 'job_id'")?;
        if self.use_daemon() {
            self.daemon_request(reqwest::Method::DELETE, &format!("/v1/jobs/{}", id_str), None).await
        } else {
            let id = Uuid::parse_str(id_str).map_err(|_| "Invalid job id".to_string())?;
            let job = self.service()?.cancel(&id).map_err(|e| e.to_string())?;
            Ok(json!({"job": job}))
        }
    }
}

fn ok_tool_result(value: &Value) -> Value {
    let text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{"type": "text", "text": text}],
        "isError": false
    })
}

fn error_tool_result(message: &str) -> Value {
    json!({
        "content": [{"type": "text", "text": message}],
        "isError": true
    })
}

fn schema(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": true
    })
}

fn options_property() -> Value {
    json!({
        "type": "object",
        "description": "RenderOptions: width_px, dither, threshold, invert, contrast, brightness, gamma, exposure, sharpness, auto_contrast, trim, max_rows"
    })
}

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({"name": "discover_printers", "description": "Scan for nearby BLE printers and the simulated emulator.", "inputSchema": schema(json!({}), &[])}),
        json!({"name": "connect_printer", "description": "Connect to a printer by device selector (and optional profile id).", "inputSchema": schema(json!({"device": {"type": "string"}, "profile": {"type": "string"}}), &[])}),
        json!({"name": "printer_status", "description": "Get connection state, printer status, queue length and recent jobs.", "inputSchema": schema(json!({}), &[])}),
        json!({"name": "printer_info", "description": "Get printer profile, capabilities and firmware/simulation notes.", "inputSchema": schema(json!({}), &[])}),
        json!({"name": "print_text", "description": "Print plain text (requires allow-print).", "inputSchema": schema(json!({"text": {"type": "string"}, "options": options_property()}), &["text"])}),
        json!({"name": "print_image", "description": "Print an image from base64 or a local path (requires allow-print).", "inputSchema": schema(json!({"data_base64": {"type": "string"}, "path": {"type": "string"}, "filename": {"type": "string"}, "options": options_property()}), &[])}),
        json!({"name": "print_pdf", "description": "Print a PDF from base64 or a local path with original/reflow/poster/section modes (requires allow-print).", "inputSchema": schema(json!({"data_base64": {"type": "string"}, "path": {"type": "string"}, "filename": {"type": "string"}, "pages": {"type": "string"}, "mode": {"type": "string", "enum": ["original", "reflow", "poster", "section"]}, "rotate_deg": {"type": "integer"}, "zoom": {"type": "number"}, "whitespace_removal": {"type": "boolean"}, "page_numbers": {"type": "boolean"}, "separators": {"type": "boolean"}, "options": options_property()}), &[])}),
        json!({"name": "print_file", "description": "Print any file (detect type by name/bytes) from base64 or a local path (requires allow-print).", "inputSchema": schema(json!({"data_base64": {"type": "string"}, "path": {"type": "string"}, "filename": {"type": "string"}, "format": {"type": "string"}, "options": options_property()}), &[])}),
        json!({"name": "print_markdown", "description": "Print markdown (requires allow-print).", "inputSchema": schema(json!({"markdown": {"type": "string"}, "text": {"type": "string"}, "options": options_property()}), &[])}),
        json!({"name": "print_html", "description": "Print HTML in reader mode (requires allow-print).", "inputSchema": schema(json!({"html": {"type": "string"}, "options": options_property()}), &["html"])}),
        json!({"name": "print_svg", "description": "Print SVG rasterized via resvg (requires allow-print).", "inputSchema": schema(json!({"svg": {"type": "string"}, "options": options_property()}), &["svg"])}),
        json!({"name": "print_url", "description": "Fetch a URL (SSRF-protected) and print it; HTML is stripped to reader text (requires allow-print).", "inputSchema": schema(json!({"url": {"type": "string"}, "mode": {"type": "string"}, "options": options_property()}), &["url"])}),
        json!({"name": "print_qr", "description": "Print a QR code (requires allow-print).", "inputSchema": schema(json!({"text": {"type": "string"}, "options": options_property()}), &["text"])}),
        json!({"name": "print_barcode", "description": "Print a Code 128B barcode (ASCII only; requires allow-print).", "inputSchema": schema(json!({"text": {"type": "string"}, "options": options_property()}), &["text"])}),
        json!({"name": "print_random", "description": "Print deterministic generated content (requires allow-print).", "inputSchema": schema(json!({"type": {"type": "string"}, "seed": {"type": "integer"}, "width": {"type": "integer"}, "height": {"type": "integer"}, "complexity": {"type": "number"}, "density": {"type": "number"}, "style": {"type": "string"}, "count": {"type": "integer"}, "options": options_property()}), &[])}),
        json!({"name": "print_composition", "description": "Print composition blocks (requires allow-print).", "inputSchema": schema(json!({"blocks": {}, "options": options_property()}), &["blocks"])}),
        json!({"name": "render_preview", "description": "Render content to a base64 PNG without printing.", "inputSchema": schema(json!({"text": {"type": "string"}, "markdown": {"type": "string"}, "html": {"type": "string"}, "svg": {"type": "string"}, "url": {"type": "string"}, "qr": {"type": "string"}, "barcode": {"type": "string"}, "blocks": {}, "template_id": {"type": "string"}, "params": {}, "path": {"type": "string"}, "data_base64": {"type": "string"}, "filename": {"type": "string"}, "content_type": {"type": "string"}, "data": {"type": "string"}, "options": options_property()}), &[])}),
        json!({"name": "estimate_paper", "description": "Estimate paper length, bytes, duration and ink coverage without printing.", "inputSchema": schema(json!({"text": {"type": "string"}, "markdown": {"type": "string"}, "html": {"type": "string"}, "svg": {"type": "string"}, "url": {"type": "string"}, "qr": {"type": "string"}, "barcode": {"type": "string"}, "blocks": {}, "template_id": {"type": "string"}, "params": {}, "path": {"type": "string"}, "data_base64": {"type": "string"}, "filename": {"type": "string"}, "content_type": {"type": "string"}, "data": {"type": "string"}, "options": options_property()}), &[])}),
        json!({"name": "list_print_jobs", "description": "List print jobs and their statuses.", "inputSchema": schema(json!({}), &[])}),
        json!({"name": "cancel_print_job", "description": "Cancel a queued or active print job by id.", "inputSchema": schema(json!({"job_id": {"type": "string"}}), &["job_id"])}),
    ]
}

// ---------------------------------------------------------------------------
// Transports
// ---------------------------------------------------------------------------

pub async fn run_stdio(options: McpOptions) -> anyhow::Result<()> {
    let server = McpServer::new(&options)?;
    let stdin = tokio::io::stdin();
    let mut reader = BufReader::new(stdin);
    let mut stdout = tokio::io::stdout();
    let mut line = String::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line).await?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let response = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {"code": -32700, "message": format!("Parse error: {}", e)}
                });
                stdout.write_all(serde_json::to_string(&response)?.as_bytes()).await?;
                stdout.write_all(b"\n").await?;
                stdout.flush().await?;
                continue;
            }
        };
        if let Some(response) = server.handle_value(request).await {
            stdout.write_all(serde_json::to_string(&response)?.as_bytes()).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
        }
    }
    Ok(())
}

async fn http_mcp_handler(
    State(server): State<Arc<McpServer>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Response {
    let token = server.inner.token.clone();
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string())
        .or_else(|| headers.get("x-openprint-token").and_then(|v| v.to_str().ok()).map(|s| s.trim().to_string()));
    let authorized = supplied.map(|t| const_eq(&t, &token)).unwrap_or(false);
    if !authorized {
        return (StatusCode::UNAUTHORIZED, Json(json!({"error": "unauthorized"}))).into_response();
    }
    match server.handle_value(request).await {
        Some(response) => (StatusCode::OK, Json(response)).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

pub async fn run_http(options: McpOptions) -> anyhow::Result<()> {
    let port = options.http_port.unwrap_or(8790);
    let server = Arc::new(McpServer::new(&options)?);
    let token = server.inner.token.clone();
    let router = Router::new()
        .route("/mcp", post(http_mcp_handler))
        .with_state(server);
    let addr = format!("127.0.0.1:{}", port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    eprintln!("OpenPrint MCP HTTP server listening on http://{}", addr);
    eprintln!("POST /mcp with Authorization: Bearer <token>");
    eprintln!("Bearer token: {}", token);
    axum::serve(listener, router).await?;
    Ok(())
}

pub async fn run(options: McpOptions) -> anyhow::Result<()> {
    if options.http_port.is_some() {
        run_http(options).await
    } else {
        run_stdio(options).await
    }
}
