//! PrinterService: configuration, rendering, queue, transmission and events.

use crate::config::Config;
use crate::generators::{generate, random_kind, render_generated, GenParams};
use crate::queue::{JobStatus, PrintJob, PrintQueue};
use crate::render::{
    render_barcode, render_composition, render_file, render_html, render_image_bytes, render_markdown,
    render_pdf, render_png as core_render_png, render_qr, render_svg, render_url, PdfOptions,
};
use crate::templates::render_template;
use crate::text::render_text;
use crate::render_inputs::{RenderError, RenderOptions, RenderedContent};
use printer_protocol::*;
use printer_raster::{bitmap_to_gray, encode_png_bitmap, process_gray_image, GrayImage, DitherOptions, DitherAlgorithm};
use printer_transport::{create_transport, DeviceInfo, Notification, Transport};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, Notify};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrinterStatusSnapshot {
    pub connected: bool,
    pub simulated: bool,
    pub device_name: Option<String>,
    pub profile_id: String,
    pub protocol: String,
    pub status: PrinterStatus,
    pub queue_length: usize,
    pub active_job: Option<Uuid>,
    pub bytes_transmitted: u64,
    pub recent_jobs: Vec<PrintJob>,
    pub paused: bool,
    pub transport: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServiceEvent {
    JobUpdate { job: PrintJob },
    PrinterStatus { status: PrinterStatusSnapshot },
    Log { level: String, message: String },
    Automation { rule_id: String, action: String, detail: Value },
}

#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    #[error("{0}")]
    NotConnected(String),
    #[error("{0}")]
    Render(#[from] RenderError),
    #[error("{0}")]
    LimitExceeded(String),
    #[error("{0}")]
    Transport(String),
    #[error("{0}")]
    InvalidInput(String),
    #[error("{0}")]
    NotFound(String),
    #[error("Job cancelled")]
    Cancelled,
    #[error("{0}")]
    Internal(String),
    #[error("{0}")]
    Other(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaperEstimateResult {
    #[serde(flatten)]
    pub estimate: PaperEstimate,
    pub job_metadata: JobMetadata,
    pub profile_id: String,
    pub protocol: String,
    pub height_px: u32,
    pub estimated_ms: u64,
    pub data_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct SubmitOptions {
    pub render: RenderOptions,
    pub render_only: bool,
}

impl Default for SubmitOptions {
    fn default() -> Self {
        SubmitOptions { render: RenderOptions::default(), render_only: false }
    }
}

/// Render input variants accepted by the service, CLI, daemon and MCP.
#[derive(Debug, Clone)]
pub enum RenderInput {
    Text(String),
    Markdown(String),
    Html(String),
    Svg(Vec<u8>),
    Image { bytes: Vec<u8>, filename: Option<String> },
    Pdf { bytes: Vec<u8>, options: PdfOptions },
    File { bytes: Vec<u8>, filename: String, format: Option<String> },
    Url(String),
    Qr(String),
    Barcode(String),
    Random { kind: Option<String>, params: GenParams },
    Composition(Value),
    Template { id: String, params: Value },
}

impl RenderInput {
    pub fn content_type(&self) -> String {
        match self {
            RenderInput::Text(_) => "text".into(),
            RenderInput::Markdown(_) => "markdown".into(),
            RenderInput::Html(_) => "html".into(),
            RenderInput::Svg(_) => "svg".into(),
            RenderInput::Image { .. } => "image".into(),
            RenderInput::Pdf { .. } => "pdf".into(),
            RenderInput::File { filename, .. } => format!("file:{}", filename),
            RenderInput::Url(_) => "url".into(),
            RenderInput::Qr(_) => "qr".into(),
            RenderInput::Barcode(_) => "barcode".into(),
            RenderInput::Random { kind, params } => {
                format!("generated:{}", kind.clone().unwrap_or_else(|| random_kind(params.seed).to_string()))
            }
            RenderInput::Composition(_) => "composition".into(),
            RenderInput::Template { id, .. } => format!("template:{}", id),
        }
    }

    pub fn source(&self) -> String {
        let truncate = |s: &str| -> String {
            let t: String = s.chars().take(80).collect();
            if s.chars().count() > 80 { format!("{}…", t) } else { t }
        };
        match self {
            RenderInput::Text(t) => truncate(t),
            RenderInput::Markdown(t) => truncate(t),
            RenderInput::Html(t) => truncate(t),
            RenderInput::Svg(_) => "inline svg".into(),
            RenderInput::Image { filename, .. } => filename.clone().unwrap_or_else(|| "image".into()),
            RenderInput::Pdf { .. } => "pdf".into(),
            RenderInput::File { filename, .. } => filename.clone(),
            RenderInput::Url(u) => u.clone(),
            RenderInput::Qr(t) => truncate(t),
            RenderInput::Barcode(t) => truncate(t),
            RenderInput::Random { kind, params } => {
                format!("generator:{}", kind.clone().unwrap_or_else(|| random_kind(params.seed).to_string()))
            }
            RenderInput::Composition(_) => "composition".into(),
            RenderInput::Template { id, .. } => format!("template:{}", id),
        }
    }

    pub fn stored_content(&self, rendered: &RenderedContent) -> Value {
        match self {
            RenderInput::Text(t) => json!({"text": t}),
            RenderInput::Markdown(t) => json!({"markdown": t}),
            RenderInput::Html(t) => json!({"html": t}),
            RenderInput::Svg(b) => json!({"svg_base64": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b)}),
            RenderInput::Image { bytes, filename } => json!({"filename": filename, "size_bytes": bytes.len()}),
            RenderInput::Pdf { bytes, options } => json!({
                "size_bytes": bytes.len(),
                "pages": options.pages,
                "mode": options.mode,
            }),
            RenderInput::File { filename, bytes, format } => json!({
                "filename": filename, "size_bytes": bytes.len(), "format": format
            }),
            RenderInput::Url(u) => json!({"url": u, "meta": rendered.meta}),
            RenderInput::Qr(t) => json!({"text": t}),
            RenderInput::Barcode(t) => json!({"text": t}),
            RenderInput::Random { kind, params } => json!({"kind": kind, "params": params}),
            RenderInput::Composition(v) => json!({"blocks": v}),
            RenderInput::Template { id, params } => json!({"template_id": id, "params": params}),
        }
    }

    pub async fn render_content(&self, options: &RenderOptions) -> Result<RenderedContent, RenderError> {
        match self {
            RenderInput::Text(t) => render_text(t, options),
            RenderInput::Markdown(t) => render_markdown(t, options),
            RenderInput::Html(t) => render_html(t, options),
            RenderInput::Svg(b) => render_svg(b, options),
            RenderInput::Image { bytes, .. } => render_image_bytes(bytes, options),
            RenderInput::Pdf { bytes, options: pdf_options } => {
                let mut po = pdf_options.clone();
                po.render = options.clone();
                render_pdf(bytes, &po)
            }
            RenderInput::File { bytes, filename, format } => render_file(bytes, filename, format.as_deref(), options),
            RenderInput::Url(u) => render_url(u, options).await,
            RenderInput::Qr(t) => render_qr(t, options),
            RenderInput::Barcode(t) => render_barcode(t, options),
            RenderInput::Random { kind, params } => {
                let k = kind.clone().unwrap_or_else(|| random_kind(params.seed).to_string());
                let mut p = params.clone();
                p.width = options.width_px;
                let output = generate(&k, p).map_err(RenderError::InvalidInput)?;
                render_generated(&output, options)
            }
            RenderInput::Composition(v) => render_composition(v, options),
            RenderInput::Template { id, params } => render_template(id, params, options),
        }
    }
}

struct PreparedJob {
    encoded: EncodedJob,
}

struct Cached {
    transport_kind: String,
    connected: bool,
    profile: PrinterProfile,
    device: Option<DeviceInfo>,
    status: PrinterStatus,
    bytes_transmitted: u64,
    active_job: Option<Uuid>,
    packet_log: VecDeque<String>,
    last_error: Option<String>,
}

struct Inner {
    config: RwLock<Config>,
    config_path: Option<PathBuf>,
    queue: PrintQueue,
    events: broadcast::Sender<ServiceEvent>,
    transport: tokio::sync::Mutex<Box<dyn Transport>>,
    cached: RwLock<Cached>,
    prepared: Mutex<HashMap<Uuid, PreparedJob>>,
    worker_started: AtomicBool,
    notify: Notify,
    /// Explicit profile override (e.g. CLI `--profile`) that wins over device auto-resolution.
    forced_profile: RwLock<Option<String>>,
}

#[derive(Clone)]
pub struct PrinterService {
    inner: Arc<Inner>,
}

fn protocol_str(profile: &PrinterProfile) -> String {
    match profile.protocol {
        Protocol::Mxw01 => "mxw01".into(),
        Protocol::Cat5178 => "cat-51-78".into(),
    }
}

fn default_profile_for(config: &Config) -> PrinterProfile {
    get_profile(&config.default_profile).unwrap_or_else(|_| get_profile(DEFAULT_PROFILE_ID).unwrap())
}

/// Explicit profile (UI/API/CLI `--profile`) wins; otherwise use the transport's auto-resolved
/// profile (e.g. BLE name/service detection), falling back to the configured default.
fn select_connection_profile(
    explicit: Option<&PrinterProfile>,
    fallback: &PrinterProfile,
    resolved: Option<&PrinterProfile>,
) -> PrinterProfile {
    if let Some(profile) = explicit {
        return profile.clone();
    }
    if let Some(profile) = resolved {
        return profile.clone();
    }
    fallback.clone()
}

impl PrinterService {
    pub fn new(config: Config, config_path: Option<PathBuf>, queue_path: Option<PathBuf>) -> Self {
        let retain = config.retain_content;
        let queue = PrintQueue::new(queue_path, retain);
        let (events, _) = broadcast::channel(512);
        let profile = default_profile_for(&config);
        let mut transport: Box<dyn Transport> = create_transport(config.emulator);
        let mut device = None;
        let mut connected = false;
        if config.emulator {
            if let Ok(info) = futures::executor::block_on(transport.connect(None, &profile, false)) {
                device = Some(info);
                connected = true;
            }
        }
        let transport_kind = transport.kind().to_string();
        let mut cached = Cached {
            transport_kind,
            connected,
            profile,
            device,
            status: PrinterStatus::default(),
            bytes_transmitted: 0,
            active_job: None,
            packet_log: VecDeque::new(),
            last_error: None,
        };
        if config.emulator && cached.device.is_none() {
            cached.connected = true;
        }
        let inner = Arc::new(Inner {
            config: RwLock::new(config),
            config_path,
            queue,
            events,
            transport: tokio::sync::Mutex::new(transport),
            cached: RwLock::new(cached),
            prepared: Mutex::new(HashMap::new()),
            worker_started: AtomicBool::new(false),
            notify: Notify::new(),
            forced_profile: RwLock::new(None),
        });
        PrinterService { inner }
    }

    pub fn from_config(config: Config) -> Self {
        Self::new(config, None, None)
    }

    /// Pin the profile used for connections that do not specify one explicitly (CLI `--profile`).
    pub fn set_forced_profile(&self, profile: Option<String>) {
        *self.inner.forced_profile.write() = profile.filter(|p| !p.trim().is_empty());
    }

    pub fn config(&self) -> Config {
        self.inner.config.read().clone()
    }

    pub fn config_path(&self) -> Option<PathBuf> {
        self.inner.config_path.clone()
    }

    pub fn queue(&self) -> PrintQueue {
        self.inner.queue.clone()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServiceEvent> {
        self.inner.events.subscribe()
    }

    fn emit(&self, event: ServiceEvent) {
        let _ = self.inner.events.send(event);
    }

    pub fn emit_event(&self, event: ServiceEvent) {
        self.emit(event);
    }

    fn emit_job(&self, job: &PrintJob) {
        self.emit(ServiceEvent::JobUpdate { job: job.clone() });
    }

    fn emit_status(&self) {
        let snap = self.status();
        self.emit(ServiceEvent::PrinterStatus { status: snap });
    }

    pub fn active_profile(&self) -> PrinterProfile {
        let cached = self.inner.cached.read();
        if cached.connected {
            cached.profile.clone()
        } else {
            drop(cached);
            default_profile_for(&self.inner.config.read())
        }
    }

    pub fn status(&self) -> PrinterStatusSnapshot {
        let cached = self.inner.cached.read();
        let config = self.inner.config.read();
        let jobs = self.inner.queue.list();
        let queue_length = jobs.iter().filter(|j| !j.status.is_terminal()).count();
        let mut recent = jobs.clone();
        recent.reverse();
        recent.truncate(5);
        let simulated = cached
            .device
            .as_ref()
            .map(|d| d.simulated)
            .unwrap_or(config.emulator);
        PrinterStatusSnapshot {
            connected: cached.connected,
            simulated,
            device_name: cached.device.as_ref().and_then(|d| d.name.clone()),
            profile_id: cached.profile.id.clone(),
            protocol: protocol_str(&cached.profile),
            status: cached.status.clone(),
            queue_length,
            active_job: cached.active_job,
            bytes_transmitted: cached.bytes_transmitted,
            recent_jobs: recent,
            paused: self.inner.queue.is_paused(),
            transport: cached.transport_kind.clone(),
        }
    }

    pub fn info(&self) -> Value {
        let cached = self.inner.cached.read();
        let config = self.inner.config.read();
        let profile = if cached.connected { cached.profile.clone() } else { default_profile_for(&config) };
        let simulated = cached.device.as_ref().map(|d| d.simulated).unwrap_or(config.emulator);
        let firmware = if simulated {
            Some("OpenPrint Emulator 1.0 (simulated)".to_string())
        } else {
            cached.device.as_ref().map(|_| "not queried".to_string())
        };
        let mut capabilities = vec!["raster-1bit", "notifications"];
        if profile.protocol == Protocol::Cat5178 {
            capabilities.push("flow-control");
        }
        if profile.protocol == Protocol::Mxw01 {
            capabilities.push("status-reply");
            capabilities.push("completion-ack");
        }
        capabilities.push("feed");
        json!({
            "device_name": cached.device.as_ref().and_then(|d| d.name.clone()),
            "profile": profile,
            "protocol": protocol_str(&profile),
            "firmware": firmware,
            "capabilities": capabilities,
            "simulated": simulated,
            "connected": cached.connected,
            "notes": if simulated {
                format!("{} — SIMULATED virtual device; no physical hardware involved.", profile.notes)
            } else {
                profile.notes.clone()
            },
        })
    }

    pub fn diagnostics(&self) -> Value {
        let cached = self.inner.cached.read();
        let profile = cached.profile.clone();
        json!({
            "transport": cached.transport_kind,
            "connected": cached.connected,
            "simulated": cached.device.as_ref().map(|d| d.simulated).unwrap_or(true),
            "profile_id": profile.id,
            "protocol": protocol_str(&profile),
            "device": cached.device,
            "gatt": {
                "service_uuids": profile.service_uuids,
                "write_uuid": profile.write_uuid,
                "notify_uuid": profile.notify_uuid,
                "data_uuid": profile.data_uuid,
            },
            "recent_packets": cached.packet_log.iter().cloned().collect::<Vec<_>>(),
            "last_error": cached.last_error,
            "notes": "Physical BLE hardware has not been verified in this build. Emulator results are simulated.",
        })
    }

    fn log_packet(&self, direction: &str, channel: Channel, data: &[u8], label: &str) {
        let preview = if data.len() <= 24 {
            hex(data, " ")
        } else {
            format!("{} … ({} bytes)", hex(&data[..24], " "), data.len())
        };
        let entry = format!(
            "{} {:?} {} {} [{}]",
            chrono::Utc::now().format("%H:%M:%S%.3f"),
            channel,
            direction,
            label,
            preview
        );
        let mut cached = self.inner.cached.write();
        if cached.packet_log.len() >= 200 {
            cached.packet_log.pop_front();
        }
        cached.packet_log.push_back(entry);
    }

    pub async fn scan(&self, timeout_ms: u64) -> Result<Vec<DeviceInfo>, ServiceError> {
        let transport = self.inner.transport.lock().await;
        let mut devices = transport.scan(timeout_ms).await.map_err(ServiceError::Transport)?;
        let has_emulator = devices.iter().any(|d| d.simulated);
        if !has_emulator && transport.kind() != "emulator" {
            let profile = self.active_profile();
            devices.push(DeviceInfo {
                id: "emulator".into(),
                name: Some("OpenPrint Emulator (simulated)".into()),
                rssi: None,
                service_uuids: profile.service_uuids.clone(),
                simulated: true,
            });
        }
        Ok(devices)
    }

    pub async fn connect(&self, selector: Option<&str>) -> Result<DeviceInfo, ServiceError> {
        self.connect_with_profile(selector, None).await
    }

    pub async fn connect_with_profile(
        &self,
        selector: Option<&str>,
        profile_id: Option<&str>,
    ) -> Result<DeviceInfo, ServiceError> {
        let config = self.config();
        let forced = self.inner.forced_profile.read().clone();
        let explicit_id = profile_id.map(|s| s.to_string()).or(forced);
        let fallback_profile = match explicit_id.as_deref() {
            Some(id) => get_profile(id).map_err(ServiceError::InvalidInput)?,
            None => default_profile_for(&config),
        };
        let auto_resolve = explicit_id.is_none();
        let explicit_profile = explicit_id.as_ref().map(|_| fallback_profile.clone());
        let mut transport = self.inner.transport.lock().await;
        let info = transport
            .connect(selector, &fallback_profile, auto_resolve)
            .await
            .map_err(|e| {
                let mut cached = self.inner.cached.write();
                cached.last_error = Some(e.clone());
                ServiceError::Transport(e)
            })?;
        let resolved_profile = transport.active_profile();
        let profile = select_connection_profile(
            explicit_profile.as_ref(),
            &fallback_profile,
            resolved_profile.as_ref(),
        );
        {
            let mut cached = self.inner.cached.write();
            cached.connected = true;
            cached.profile = profile.clone();
            cached.device = Some(info.clone());
            cached.status = PrinterStatus::default();
            cached.last_error = None;
        }
        if let Some(sel) = selector {
            if !info.simulated {
                let mut cfg = self.inner.config.write();
                cfg.device_name = Some(sel.to_string());
                if let Some(path) = &self.inner.config_path {
                    let _ = cfg.save(Some(path));
                }
            }
        }
        if let Some(id) = profile_id {
            let mut cfg = self.inner.config.write();
            cfg.default_profile = id.to_string();
            if let Some(path) = &self.inner.config_path {
                let _ = cfg.save(Some(path));
            }
        }
        drop(transport);
        self.emit_status();
        Ok(info)
    }

    pub async fn disconnect(&self) -> Result<(), ServiceError> {
        {
            let mut transport = self.inner.transport.lock().await;
            transport.disconnect().await.map_err(ServiceError::Transport)?;
        }
        {
            let mut cached = self.inner.cached.write();
            cached.connected = false;
            cached.active_job = None;
            cached.status = PrinterStatus::default();
        }
        self.emit_status();
        Ok(())
    }

    async fn ensure_connected(&self) -> Result<(), ServiceError> {
        if self.inner.cached.read().connected {
            return Ok(());
        }
        let config = self.config();
        if config.emulator {
            self.connect(None).await?;
            Ok(())
        } else if let Some(device) = config.device_name.clone() {
            self.connect(Some(&device)).await?;
            Ok(())
        } else {
            Err(ServiceError::NotConnected(
                "No printer connected. Run `openprint connect --device <name>` or enable the emulator.".into(),
            ))
        }
    }

    fn apply_notification(&self, notification: &Notification, profile: &PrinterProfile) -> Option<&'static str> {
        self.log_packet("RX", notification.channel, &notification.data, "notification");
        let parsed = parse_frames(
            &notification.data,
            profile.protocol,
            profile.protocol == Protocol::Cat5178,
        );
        let mut flow = None;
        for frame in &parsed.frames {
            match profile.protocol {
                Protocol::Cat5178 => {
                    if is_cat_status_frame(frame) {
                        let flags = frame.payload[0];
                        let status = parse_cat_status_flags(flags);
                        let mut cached = self.inner.cached.write();
                        cached.status = merge_status(&cached.status, &status);
                        drop(cached);
                        if let Some(f) = is_flow_control(frame) {
                            flow = Some(f);
                        }
                    }
                }
                Protocol::Mxw01 => {
                    if is_mxw01_status_frame(frame) {
                        let status = parse_mxw01_status_payload(&frame.payload);
                        let mut cached = self.inner.cached.write();
                        cached.status = merge_status(&cached.status, &status);
                    }
                }
            }
        }
        flow
    }

    async fn await_resume(&self, rx: &mut broadcast::Receiver<Notification>, profile: &PrinterProfile) -> Result<(), ServiceError> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(ServiceError::Transport("Timed out waiting for printer resume (flow control)".into()));
            }
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Ok(n)) => {
                    if let Some(flow) = self.apply_notification(&n, profile) {
                        if flow == "resume" {
                            return Ok(());
                        }
                    }
                }
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                Ok(Err(broadcast::error::RecvError::Closed)) => {
                    return Err(ServiceError::Transport("Notification channel closed".into()))
                }
                Err(_) => {
                    return Err(ServiceError::Transport("Timed out waiting for printer resume (flow control)".into()))
                }
            }
        }
    }

    async fn wait_for_condition(
        &self,
        rx: &mut broadcast::Receiver<Notification>,
        profile: &PrinterProfile,
        wait: &WaitCondition,
    ) -> Result<(), ServiceError> {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait.timeout_ms);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                let msg = wait
                    .description
                    .clone()
                    .unwrap_or_else(|| format!("command 0x{:02x}", wait.command));
                return Err(ServiceError::Transport(format!(
                    "Timed out after {} ms waiting for {}",
                    wait.timeout_ms, msg
                )));
            }
            match tokio::time::timeout(remaining, rx.recv()).await {
                Ok(Ok(n)) => {
                    self.log_packet("RX", n.channel, &n.data, "wait");
                    let parsed = parse_frames(&n.data, profile.protocol, profile.protocol == Protocol::Cat5178);
                    for frame in &parsed.frames {
                        match profile.protocol {
                            Protocol::Cat5178 => {
                                if is_cat_status_frame(frame) {
                                    let status = parse_cat_status_flags(frame.payload[0]);
                                    let mut cached = self.inner.cached.write();
                                    cached.status = merge_status(&cached.status, &status);
                                }
                            }
                            Protocol::Mxw01 => {
                                if is_mxw01_status_frame(frame) {
                                    let status = parse_mxw01_status_payload(&frame.payload);
                                    let mut cached = self.inner.cached.write();
                                    cached.status = merge_status(&cached.status, &status);
                                }
                            }
                        }
                        if frame.command == wait.command && wait.accepts(&frame.payload) {
                            return Ok(());
                        }
                    }
                }
                Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
                Ok(Err(broadcast::error::RecvError::Closed)) => {
                    return Err(ServiceError::Transport("Notification channel closed".into()))
                }
                Err(_) => {
                    let msg = wait
                        .description
                        .clone()
                        .unwrap_or_else(|| format!("command 0x{:02x}", wait.command));
                    return Err(ServiceError::Transport(format!(
                        "Timed out after {} ms waiting for {}",
                        wait.timeout_ms, msg
                    )));
                }
            }
        }
    }

    fn ensure_worker(&self) {
        if self
            .inner
            .worker_started
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            let svc = self.clone();
            tokio::spawn(async move {
                loop {
                    svc.inner.notify.notified().await;
                    svc.worker_cycle().await;
                }
            });
        }
    }

    async fn worker_cycle(&self) {
        loop {
            if self.inner.queue.is_paused() {
                break;
            }
            let next_id = self.inner.queue.pending_ids().first().copied();
            let Some(job_id) = next_id else { break };
            let prepared = self.inner.prepared.lock().get(&job_id).map(|p| p.encoded.clone());
            let Some(encoded) = prepared else {
                if let Some(job) = self.inner.queue.update(&job_id, |j| {
                    j.status = JobStatus::Failed;
                    j.error = Some("Prepared job data is unavailable; re-submit the job".into());
                }) {
                    self.emit_job(&job);
                }
                continue;
            };
            let profile = self.inner.cached.read().profile.clone();
            let outcome = self.transmit_job(job_id, &profile, &encoded).await;
            if let Err(e) = outcome {
                let is_cancelled = self
                    .inner
                    .queue
                    .get(&job_id)
                    .map(|j| j.status == JobStatus::Cancelled)
                    .unwrap_or(true);
                if !is_cancelled && !matches!(e, ServiceError::Cancelled) {
                    if let Some(job) = self.inner.queue.update(&job_id, |j| {
                        j.status = JobStatus::Failed;
                        j.error = Some(e.to_string());
                        j.progress = 0.0;
                    }) {
                        let mut cached = self.inner.cached.write();
                        cached.active_job = None;
                        cached.last_error = Some(e.to_string());
                        drop(cached);
                        self.emit_job(&job);
                    }
                }
            }
        }
        self.emit_status();
    }

    async fn transmit_job(
        &self,
        job_id: Uuid,
        profile: &PrinterProfile,
        encoded: &EncodedJob,
    ) -> Result<(), ServiceError> {
        let mut transport = self.inner.transport.lock().await;
        if !transport.is_connected() {
            return Err(ServiceError::NotConnected("Printer disconnected before transmission".into()));
        }
        let mut rx = transport.subscribe();
        if let Some(job) = self.inner.queue.update(&job_id, |j| {
            j.status = JobStatus::Transmitting;
            j.progress = 0.0;
            j.bytes_transmitted = 0;
            j.error = None;
        }) {
            self.emit_job(&job);
        }
        {
            let mut cached = self.inner.cached.write();
            cached.active_job = Some(job_id);
        }
        self.emit_status();
        let total_bytes = encoded.total_bytes;
        let mut bytes_sent = 0u64;
        let mut paused = false;
        let mut last_emitted_progress = 0.0f64;

        for step in &encoded.steps {
            let currently_cancelled = self
                .inner
                .queue
                .get(&job_id)
                .map(|j| j.status == JobStatus::Cancelled)
                .unwrap_or(false);
            if currently_cancelled {
                return Err(ServiceError::Cancelled);
            }
            if profile.protocol == Protocol::Cat5178 && profile.flow_control {
                loop {
                    match rx.try_recv() {
                        Ok(n) => {
                            if let Some(flow) = self.apply_notification(&n, profile) {
                                paused = flow == "pause";
                            }
                        }
                        Err(broadcast::error::TryRecvError::Empty) => break,
                        Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
                        Err(broadcast::error::TryRecvError::Closed) => break,
                    }
                }
                if paused {
                    self.await_resume(&mut rx, profile).await?;
                    paused = false;
                }
            }
            if !step.data.is_empty() {
                transport
                    .write(step.channel, &step.data)
                    .await
                    .map_err(ServiceError::Transport)?;
                self.log_packet("TX", step.channel, &step.data, &step.label);
                bytes_sent += step.data.len() as u64;
                {
                    let mut cached = self.inner.cached.write();
                    cached.bytes_transmitted += step.data.len() as u64;
                }
                let progress = step
                    .progress
                    .map(|p| p as f64)
                    .unwrap_or_else(|| if total_bytes > 0 { bytes_sent as f64 / total_bytes as f64 } else { 0.0 });
                if let Some(job) = self.inner.queue.update_progress(&job_id, progress, bytes_sent) {
                    if progress - last_emitted_progress >= 0.05 || progress >= 1.0 {
                        last_emitted_progress = progress;
                        self.emit_job(&job);
                    }
                }
            }
            if let Some(wait) = &step.wait_for {
                self.wait_for_condition(&mut rx, profile, wait).await?;
            }
            if step.delay_after_ms > 0 {
                tokio::time::sleep(Duration::from_millis(step.delay_after_ms)).await;
            }
        }

        let (final_status, physical_confirmation) = match profile.protocol {
            Protocol::Mxw01 => (JobStatus::Completed, true),
            Protocol::Cat5178 => (JobStatus::Transmitted, false),
        };
        let simulated = transport.device_info().map(|d| d.simulated).unwrap_or(false);
        let result = json!({
            "physical_confirmation": physical_confirmation,
            "profile_id": profile.id,
            "protocol": protocol_str(profile),
            "total_bytes": encoded.total_bytes,
            "data_bytes": encoded.data_bytes,
            "estimated_ms": encoded.estimated_ms,
            "simulated": simulated,
            "warnings": encoded.metadata.warnings,
        });
        if let Some(job) = self.inner.queue.update(&job_id, |j| {
            j.status = final_status;
            j.progress = 1.0;
            j.bytes_transmitted = total_bytes;
            j.error = None;
            j.result = Some(result.clone());
        }) {
            let mut cached = self.inner.cached.write();
            cached.active_job = None;
            drop(cached);
            self.emit_job(&job);
        }
        drop(transport);
        self.emit_status();
        Ok(())
    }

    fn finalize_render(&self, content: &RenderedContent, profile: &PrinterProfile) -> Result<(EncodedJob, PaperEstimate, Vec<String>), ServiceError> {
        if content.bitmap.width != profile.width_px {
            return Err(ServiceError::InvalidInput(format!(
                "Rendered width {} does not match printer head width {}",
                content.bitmap.width, profile.width_px
            )));
        }
        let limits = self.inner.config.read().limits.clone();
        if content.bitmap.height > limits.max_rows {
            return Err(ServiceError::LimitExceeded(format!(
                "Rendered content is {} rows; limit is {} rows",
                content.bitmap.height, limits.max_rows
            )));
        }
        let enc_opts = EncodeOptions::default();
        let mut encoded = encode_job(&content.bitmap, profile, &enc_opts).map_err(ServiceError::InvalidInput)?;
        let est = estimate_paper(&content.bitmap, profile, &enc_opts).map_err(ServiceError::InvalidInput)?;
        if est.paper_length_mm > limits.max_paper_mm {
            return Err(ServiceError::LimitExceeded(format!(
                "Job would use {:.1} mm of paper; configured limit is {:.1} mm",
                est.paper_length_mm, limits.max_paper_mm
            )));
        }
        let mut warnings = Vec::new();
        if est.high_density {
            warnings.push(format!("High ink density ({:.1}% black pixels)", est.black_percent));
        }
        if est.long_job {
            warnings.push(format!("Long job ({:.0} mm of paper)", est.paper_length_mm));
        }
        encoded.metadata.warnings = warnings.clone();
        Ok((encoded, est, warnings))
    }

    async fn render_for_profile(&self, input: &RenderInput, options: &RenderOptions) -> Result<(RenderedContent, PrinterProfile, RenderOptions), ServiceError> {
        let profile = self.active_profile();
        let limits = self.inner.config.read().limits.clone();
        let mut opts = options.clone();
        opts.width_px = profile.width_px;
        let content = input.render_content(&opts).await?;
        if content.bitmap.height > limits.max_rows {
            return Err(ServiceError::LimitExceeded(format!(
                "Rendered content is {} rows; limit is {} rows",
                content.bitmap.height, limits.max_rows
            )));
        }
        Ok((content, profile, opts))
    }

    pub async fn submit_with_content(
        &self,
        input: RenderInput,
        options: SubmitOptions,
    ) -> Result<(PrintJob, Option<RenderedContent>), ServiceError> {
        if !options.render_only {
            self.ensure_connected().await?;
        }
        let (content, profile, _opts) = self.render_for_profile(&input, &options.render).await?;
        let (encoded, _est, _warnings) = self.finalize_render(&content, &profile)?;
        let config = self.config();
        let mut job = PrintJob::new(&input.content_type(), &input.source(), Some(profile.id.clone()));
        job.metadata = encoded.metadata.clone();
        job.total_bytes = encoded.total_bytes;
        job.status = if options.render_only { JobStatus::Ready } else { JobStatus::Pending };
        if config.retain_content {
            job.content = Some(input.stored_content(&content));
        }
        if !options.render_only {
            self.inner.prepared.lock().insert(job.id, PreparedJob { encoded });
        }
        let job = self.inner.queue.enqueue(job);
        self.emit_job(&job);
        if options.render_only {
            return Ok((job, Some(content)));
        }
        self.ensure_worker();
        self.inner.notify.notify_one();
        Ok((job, Some(content)))
    }

    pub async fn submit(&self, input: RenderInput, options: SubmitOptions) -> Result<PrintJob, ServiceError> {
        let (job, _) = self.submit_with_content(input, options).await?;
        Ok(job)
    }

    /// Render and transmit synchronously (CLI use), waiting until the job reaches a terminal state.
    pub async fn submit_sync(
        &self,
        input: RenderInput,
        options: SubmitOptions,
    ) -> Result<(PrintJob, Option<RenderedContent>), ServiceError> {
        let (job, content) = self.submit_with_content(input, options).await?;
        if job.status.is_terminal() {
            return Ok((job, content));
        }
        let timeout_secs = (job.total_bytes / 1024).max(10) + 30;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
        loop {
            if let Some(current) = self.inner.queue.get(&job.id) {
                if current.status.is_terminal() {
                    return Ok((current, content));
                }
            }
            if tokio::time::Instant::now() >= deadline {
                let latest = self.inner.queue.get(&job.id).unwrap_or(job);
                return Ok((latest, content));
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }

    pub async fn render_content(&self, input: RenderInput, options: &RenderOptions) -> Result<(RenderedContent, PrinterProfile), ServiceError> {
        let (content, profile, _) = self.render_for_profile(&input, options).await?;
        Ok((content, profile))
    }

    pub async fn render_preview(
        &self,
        input: RenderInput,
        options: &RenderOptions,
    ) -> Result<(RenderedContent, Vec<u8>), ServiceError> {
        let (content, _profile) = self.render_content(input, options).await?;
        let png = encode_png_bitmap(&content.bitmap).map_err(ServiceError::Internal)?;
        Ok((content, png))
    }

    pub async fn render_png(&self, input: RenderInput, options: &RenderOptions) -> Result<Vec<u8>, ServiceError> {
        let (content, _profile) = self.render_content(input, options).await?;
        core_render_png(&content).map_err(ServiceError::Render)
    }

    pub async fn estimate_paper(
        &self,
        input: RenderInput,
        options: &RenderOptions,
    ) -> Result<PaperEstimateResult, ServiceError> {
        let (content, profile, _) = self.render_for_profile(&input, options).await?;
        let (_encoded, est, warnings) = self.finalize_render(&content, &profile)?;
        let encoded = encode_job(&content.bitmap, &profile, &EncodeOptions::default())
            .map_err(ServiceError::InvalidInput)?;
        Ok(PaperEstimateResult {
            estimate: est,
            job_metadata: encoded.metadata.clone(),
            profile_id: profile.id.clone(),
            protocol: protocol_str(&profile),
            height_px: content.bitmap.height,
            estimated_ms: encoded.estimated_ms,
            data_bytes: encoded.data_bytes,
            warnings,
        })
    }

    async fn send_steps_direct(
        &self,
        profile: &PrinterProfile,
        encoded: &EncodedJob,
    ) -> Result<(), ServiceError> {
        let mut transport = self.inner.transport.lock().await;
        if !transport.is_connected() {
            return Err(ServiceError::NotConnected("Printer is not connected".into()));
        }
        let mut rx = transport.subscribe();
        for step in &encoded.steps {
            if !step.data.is_empty() {
                transport
                    .write(step.channel, &step.data)
                    .await
                    .map_err(ServiceError::Transport)?;
                self.log_packet("TX", step.channel, &step.data, &step.label);
            }
            if let Some(wait) = &step.wait_for {
                self.wait_for_condition(&mut rx, profile, wait).await?;
            }
            if step.delay_after_ms > 0 {
                tokio::time::sleep(Duration::from_millis(step.delay_after_ms)).await;
            }
        }
        Ok(())
    }

    pub async fn feed(&self, lines: u32) -> Result<Value, ServiceError> {
        if lines == 0 {
            return Err(ServiceError::InvalidInput("lines must be at least 1".into()));
        }
        let lines = lines.min(500);
        self.ensure_connected().await?;
        let profile = self.inner.cached.read().profile.clone();
        let rows = (lines * 24).min(0xffff) as u16;
        match profile.protocol {
            Protocol::Cat5178 => {
                let frame = cat_frame(cat_cmd::FEED, &u16le(rows), 0);
                let mut transport = self.inner.transport.lock().await;
                transport.write(Channel::Control, &frame).await.map_err(ServiceError::Transport)?;
                self.log_packet("TX", Channel::Control, &frame, "feed");
                Ok(json!({"fed_lines": lines, "fed_rows": rows, "protocol": "cat-51-78"}))
            }
            Protocol::Mxw01 => {
                // MXW01 has no documented feed command: print a blank raster of the requested height.
                let height = (lines * 24).max(profile.min_rows.unwrap_or(90)).min(0xffff);
                let stride = (profile.width_px as usize + 7) / 8;
                let bitmap = PackedBitmap {
                    width: profile.width_px,
                    height,
                    data: vec![0u8; stride * height as usize],
                };
                let encoded = encode_job(&bitmap, &profile, &EncodeOptions::default())
                    .map_err(ServiceError::InvalidInput)?;
                self.send_steps_direct(&profile, &encoded).await?;
                Ok(json!({
                    "fed_lines": lines,
                    "fed_rows": height,
                    "protocol": "mxw01",
                    "note": "MXW01 has no feed command; a blank raster was printed instead (simulated unless BLE printer connected)"
                }))
            }
        }
    }

    fn build_test_bitmap(&self, profile: &PrinterProfile) -> Result<PackedBitmap, ServiceError> {
        use crate::text::{render_text_content, TextAlign};
        let width = profile.width_px;
        let mut opts = RenderOptions::default();
        opts.width_px = width;
        let text = "OPENPRINT TEST\nAlignment / pattern check\n\n0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n\nIf you can read this, the raster pipeline works.";
        let text_content = render_text_content(text, &opts, 2, false, false, TextAlign::Left)?;
        let text_gray = bitmap_to_gray(&text_content.bitmap, 255, 0);
        let checker_h = 64u32;
        let mut canvas = GrayImage::new(width, text_gray.height + checker_h + 32, 255).map_err(ServiceError::InvalidInput)?;
        for y in 0..text_gray.height {
            for x in 0..width {
                let v = text_gray.pixel(x, y);
                if v < canvas.data[y as usize * width as usize + x as usize] {
                    canvas.data[y as usize * width as usize + x as usize] = v;
                }
            }
        }
        let checker_y0 = text_gray.height + 8;
        for y in 0..checker_h {
            for x in 0..width {
                let cell = 8;
                let black = ((x / cell) + (y / cell)) % 2 == 0;
                if black {
                    canvas.data[(checker_y0 + y) as usize * width as usize + x as usize] = 0;
                }
            }
        }
        let bar_y = checker_y0 + checker_h + 8;
        for x in 0..width {
            canvas.data[bar_y as usize * width as usize + x as usize] = 0;
        }
        let mut settings = crate::render_inputs::RenderOptions::default().raster_settings(None);
        settings.dither = DitherOptions {
            algorithm: Some(DitherAlgorithm::Threshold),
            threshold: Some(128),
            ..Default::default()
        };
        let result = process_gray_image(&canvas, &settings).map_err(ServiceError::InvalidInput)?;
        Ok(result.bitmap)
    }

    pub async fn test_print(&self) -> Result<PrintJob, ServiceError> {
        self.ensure_connected().await?;
        let profile = self.inner.cached.read().profile.clone();
        let bitmap = self.build_test_bitmap(&profile)?;
        let enc_opts = EncodeOptions::default();
        let encoded = encode_job(&bitmap, &profile, &enc_opts).map_err(ServiceError::InvalidInput)?;
        let mut job = PrintJob::new("test", "test_print", Some(profile.id.clone()));
        job.metadata = encoded.metadata.clone();
        job.total_bytes = encoded.total_bytes;
        self.inner.prepared.lock().insert(job.id, PreparedJob { encoded });
        let job = self.inner.queue.enqueue(job);
        self.emit_job(&job);
        self.ensure_worker();
        self.inner.notify.notify_one();
        Ok(job)
    }

    pub fn get_job(&self, id: &Uuid) -> Option<PrintJob> {
        self.inner.queue.get(id)
    }

    pub fn list_jobs(&self) -> Vec<PrintJob> {
        self.inner.queue.list()
    }

    pub fn cancel(&self, id: &Uuid) -> Result<PrintJob, ServiceError> {
        let job = self.inner.queue.cancel(id).map_err(ServiceError::InvalidInput)?;
        self.emit_job(&job);
        Ok(job)
    }

    pub fn cancel_all(&self) -> usize {
        let count = self.inner.queue.cancel_all();
        for job in self.inner.queue.list() {
            if job.status == JobStatus::Cancelled {
                self.emit_job(&job);
            }
        }
        count
    }

    pub fn retry(&self, id: &Uuid) -> Result<PrintJob, ServiceError> {
        let exists = self.inner.queue.get(id).ok_or_else(|| ServiceError::NotFound("Job not found".into()))?;
        if !self.inner.prepared.lock().contains_key(id) {
            return Err(ServiceError::InvalidInput(format!(
                "Job {} ({}) cannot be re-transmitted in this process because its rendered raster was not retained; submit it again.",
                exists.id, exists.status.as_str()
            )));
        }
        self.ensure_worker();
        let job = self.inner.queue.retry(id).map_err(ServiceError::InvalidInput)?;
        self.emit_job(&job);
        self.inner.notify.notify_one();
        Ok(job)
    }

    pub fn duplicate(&self, id: &Uuid) -> Result<PrintJob, ServiceError> {
        let prepared = self.inner.prepared.lock().get(id).map(|p| p.encoded.clone());
        let job = self.inner.queue.duplicate(id).map_err(ServiceError::InvalidInput)?;
        if let Some(encoded) = prepared {
            self.inner.prepared.lock().insert(job.id, PreparedJob { encoded });
            self.ensure_worker();
            self.inner.notify.notify_one();
        }
        self.emit_job(&job);
        Ok(job)
    }

    pub fn pause(&self) {
        self.inner.queue.pause();
        self.emit_status();
    }

    pub fn resume(&self) {
        self.inner.queue.resume();
        self.ensure_worker();
        self.inner.notify.notify_one();
        self.emit_status();
    }

    pub fn reorder(&self, ids: &[Uuid]) -> bool {
        self.inner.queue.reorder(ids)
    }

    pub async fn wait_for_job(&self, id: &Uuid, timeout: Duration) -> Option<PrintJob> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Some(job) = self.inner.queue.get(id) {
                if job.status.is_terminal() {
                    return Some(job);
                }
            }
            if tokio::time::Instant::now() >= deadline {
                return self.inner.queue.get(id);
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connection_profile_precedence() {
        let explicit = get_profile("gt01").unwrap();
        let fallback = get_profile("c9-mxw01").unwrap();
        let resolved = get_profile("generic-cat").unwrap();
        assert_eq!(
            select_connection_profile(Some(&explicit), &fallback, Some(&resolved)).id,
            "gt01"
        );
        assert_eq!(
            select_connection_profile(None, &fallback, Some(&resolved)).id,
            "generic-cat"
        );
        assert_eq!(select_connection_profile(None, &fallback, None).id, "c9-mxw01");
    }

    #[tokio::test]
    async fn forced_profile_applies_to_connections_without_explicit_profile() {
        let mut config = Config::default();
        config.emulator = true;
        let service = PrinterService::new(config, None, None);
        service.set_forced_profile(Some("gt01".into()));
        service.connect(None).await.unwrap();
        assert_eq!(service.active_profile().id, "gt01");
    }
}

