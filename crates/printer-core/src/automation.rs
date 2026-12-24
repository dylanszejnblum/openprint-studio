//! Local automation rules (schedule, interval, webhook, file watch, manual).

use crate::config::Config;
use crate::generators::GenParams;
use crate::render::PdfOptions;
use crate::render_inputs::RenderOptions;
use crate::service::{PrinterService, RenderInput, SubmitOptions};
use chrono::{DateTime, Local, Timelike, Utc};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationTrigger {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub secs: Option<u64>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub event: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationAction {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct QuietHours {
    pub start: String,
    pub end: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationRule {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub trigger: AutomationTrigger,
    pub action: AutomationAction,
    #[serde(default)]
    pub quiet_hours: Option<QuietHours>,
    #[serde(default)]
    pub paper_budget_mm: Option<f64>,
    #[serde(default)]
    pub rate_limit_per_hour: Option<u32>,
    #[serde(default)]
    pub max_runs: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRecord {
    pub timestamp: DateTime<Utc>,
    pub rule_id: String,
    pub trigger: String,
    pub success: bool,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<Uuid>,
    #[serde(default)]
    pub paper_length_mm: f64,
}

struct RuleState {
    rule: AutomationRule,
    runs: u64,
    paper_used_mm: f64,
    last_interval_fire: Option<DateTime<Utc>>,
    last_schedule_key: Option<String>,
}

struct EngineState {
    rules: Vec<RuleState>,
    history: Vec<RunRecord>,
    file_states: HashMap<String, Option<(u64, u64)>>,
}

struct Inner {
    service: PrinterService,
    state: Mutex<EngineState>,
    history_path: Option<PathBuf>,
}

#[derive(Clone)]
pub struct AutomationEngine {
    inner: Arc<Inner>,
}

fn parse_time_hm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.trim().split_once(':')?;
    let h: u32 = h.trim().parse().ok()?;
    let m: u32 = m.trim().parse().ok()?;
    if h < 24 && m < 60 {
        Some((h, m))
    } else {
        None
    }
}

fn in_quiet_hours(quiet: &QuietHours, now: &DateTime<Local>) -> bool {
    let Some((sh, sm)) = parse_time_hm(&quiet.start) else { return false };
    let Some((eh, em)) = parse_time_hm(&quiet.end) else { return false };
    let minutes = now.hour() * 60 + now.minute();
    let start = sh * 60 + sm;
    let end = eh * 60 + em;
    if start <= end {
        minutes >= start && minutes < end
    } else {
        minutes >= start || minutes < end
    }
}

impl AutomationEngine {
    pub fn new(service: PrinterService, config: &Config, history_path: Option<PathBuf>) -> Self {
        let mut rules = Vec::new();
        for (idx, value) in config.automation.rules.iter().enumerate() {
            match serde_json::from_value::<AutomationRule>(value.clone()) {
                Ok(mut rule) => {
                    if rule.id.trim().is_empty() {
                        rule.id = format!("rule-{}", idx + 1);
                    }
                    rules.push(RuleState {
                        rule,
                        runs: 0,
                        paper_used_mm: 0.0,
                        last_interval_fire: None,
                        last_schedule_key: None,
                    });
                }
                Err(_) => {
                    // Invalid rules are skipped; config validation is reported via /v1/automations.
                }
            }
        }
        let mut history = Vec::new();
        if let Some(path) = &history_path {
            if let Ok(text) = std::fs::read_to_string(path) {
                if let Ok(parsed) = serde_json::from_str::<Vec<RunRecord>>(&text) {
                    history = parsed;
                }
            }
        }
        AutomationEngine {
            inner: Arc::new(Inner {
                service,
                state: Mutex::new(EngineState { rules, history, file_states: HashMap::new() }),
                history_path,
            }),
        }
    }

    pub fn enabled(&self) -> bool {
        self.inner.service.config().automation.enabled
    }

    pub fn service(&self) -> &PrinterService {
        &self.inner.service
    }

    pub fn rules(&self) -> Vec<AutomationRule> {
        self.inner.state.lock().rules.iter().map(|r| r.rule.clone()).collect()
    }

    pub fn history(&self) -> Vec<RunRecord> {
        self.inner.state.lock().history.clone()
    }

    pub fn describe(&self) -> Value {
        let state = self.inner.state.lock();
        let rules: Vec<Value> = state
            .rules
            .iter()
            .map(|r| {
                let mut v = serde_json::to_value(&r.rule).unwrap_or_else(|_| json!({}));
                v["runs"] = json!(r.runs);
                v["paper_used_mm"] = json!(r.paper_used_mm);
                v
            })
            .collect();
        json!({
            "enabled": self.enabled(),
            "rules": rules,
            "history_count": state.history.len(),
            "approval_note": "Remote approval is not implemented as a print gate in this build; request_approval actions are recorded only.",
        })
    }

    fn persist_history(&self, history: &[RunRecord]) {
        if let Some(path) = &self.inner.history_path {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(text) = serde_json::to_string_pretty(history) {
                let tmp = path.with_extension("json.tmp");
                if std::fs::write(&tmp, text).is_ok() {
                    let _ = std::fs::rename(&tmp, path);
                }
            }
        }
    }

    fn record(&self, record: RunRecord) -> RunRecord {
        let mut state = self.inner.state.lock();
        if state.history.len() >= 1000 {
            state.history.remove(0);
        }
        if record.success {
            if let Some(rs) = state.rules.iter_mut().find(|r| r.rule.id == record.rule_id) {
                rs.runs += 1;
                rs.paper_used_mm += record.paper_length_mm;
            }
        }
        state.history.push(record.clone());
        self.persist_history(&state.history);
        drop(state);
        self.inner.service.emit_event(crate::service::ServiceEvent::Automation {
            rule_id: record.rule_id.clone(),
            action: record.trigger.clone(),
            detail: serde_json::json!({
                "success": record.success,
                "message": record.message,
                "job_id": record.job_id,
                "paper_length_mm": record.paper_length_mm,
            }),
        });
        record
    }

    fn parse_options(params: &Value) -> RenderOptions {
        params
            .get("options")
            .and_then(|v| serde_json::from_value::<RenderOptions>(v.clone()).ok())
            .unwrap_or_default()
    }

    fn build_input(action: &AutomationAction) -> Result<RenderInput, String> {
        let params = &action.params;
        let kind = action.kind.as_str();
        match kind {
            "print_text" => {
                let text = params
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "print_text requires params.text".to_string())?;
                Ok(RenderInput::Text(text.to_string()))
            }
            "print_file" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "print_file requires params.path".to_string())?;
                let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
                let filename = std::path::Path::new(path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file")
                    .to_string();
                Ok(RenderInput::File {
                    bytes,
                    filename,
                    format: params.get("format").and_then(|v| v.as_str()).map(|s| s.to_string()),
                })
            }
            "print_image" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "print_image requires params.path".to_string())?;
                let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
                Ok(RenderInput::Image { bytes, filename: Some(path.to_string()) })
            }
            "print_pdf" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "print_pdf requires params.path".to_string())?;
                let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
                let options = Self::parse_options(params);
                let mut pdf_options = serde_json::from_value::<PdfOptions>(params.clone()).unwrap_or_default();
                pdf_options.render = options;
                Ok(RenderInput::Pdf { bytes, options: pdf_options })
            }
            "print_template" => {
                let id = params
                    .get("template_id")
                    .or_else(|| params.get("template"))
                    .or_else(|| params.get("id"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "print_template requires params.template_id".to_string())?;
                let template_params = params.get("params").or_else(|| params.get("data")).cloned().unwrap_or_else(|| json!({}));
                Ok(RenderInput::Template { id: id.to_string(), params: template_params })
            }
            "print_generated" => {
                let kind = params.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string());
                let gp = GenParams {
                    seed: params.get("seed").and_then(|v| v.as_u64()).unwrap_or(0),
                    width: params.get("width").and_then(|v| v.as_u64()).unwrap_or(384) as u32,
                    height: params.get("height").and_then(|v| v.as_u64()).unwrap_or(384) as u32,
                    complexity: params.get("complexity").and_then(|v| v.as_f64()).unwrap_or(0.5),
                    density: params.get("density").and_then(|v| v.as_f64()).unwrap_or(0.5),
                    style: params.get("style").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    count: params.get("count").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
                    extra: params.get("extra").cloned().unwrap_or(Value::Null),
                };
                Ok(RenderInput::Random { kind, params: gp })
            }
            "render_preview" => {
                if let Some(text) = params.get("text").and_then(|v| v.as_str()) {
                    return Ok(RenderInput::Text(text.to_string()));
                }
                if let Some(md) = params.get("markdown").and_then(|v| v.as_str()) {
                    return Ok(RenderInput::Markdown(md.to_string()));
                }
                if let Some(path) = params.get("path").and_then(|v| v.as_str()) {
                    let bytes = std::fs::read(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
                    let filename = std::path::Path::new(path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("file")
                        .to_string();
                    return Ok(RenderInput::File {
                        bytes,
                        filename,
                        format: params.get("format").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    });
                }
                if let Some(id) = params.get("template_id").and_then(|v| v.as_str()) {
                    let template_params = params.get("params").cloned().unwrap_or_else(|| json!({}));
                    return Ok(RenderInput::Template { id: id.to_string(), params: template_params });
                }
                Err("render_preview requires params.text, params.markdown, params.path or params.template_id".into())
            }
            other => Err(format!("Unsupported automation action '{}'", other)),
        }
    }

    async fn run_rule(&self, rule_id: &str, trigger: &str, bypass_quiet_hours: bool) -> Result<RunRecord, String> {
        if !self.enabled() {
            return Err("Automation is disabled (set automation.enabled=true in config)".into());
        }
        let (rule, runs, paper_used) = {
            let state = self.inner.state.lock();
            let rs = state
                .rules
                .iter()
                .find(|r| r.rule.id == rule_id)
                .ok_or_else(|| format!("Unknown automation rule: {}", rule_id))?;
            (rs.rule.clone(), rs.runs, rs.paper_used_mm)
        };
        if !rule.enabled {
            return Err(format!("Automation rule '{}' is disabled", rule.id));
        }
        let now = Local::now();
        if !bypass_quiet_hours {
            if let Some(q) = &rule.quiet_hours {
                if in_quiet_hours(q, &now) {
                    let rec = RunRecord {
                        timestamp: Utc::now(),
                        rule_id: rule.id.clone(),
                        trigger: trigger.to_string(),
                        success: false,
                        message: "Skipped: quiet hours".into(),
                        job_id: None,
                        paper_length_mm: 0.0,
                    };
                    return Ok(self.record(rec));
                }
            }
        }
        if let Some(max) = rule.max_runs {
            if runs >= max {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: false,
                    message: format!("Skipped: max_runs ({}) reached", max),
                    job_id: None,
                    paper_length_mm: 0.0,
                };
                return Ok(self.record(rec));
            }
        }
        if let Some(budget) = rule.paper_budget_mm {
            if paper_used >= budget {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: false,
                    message: format!("Skipped: paper budget ({:.0} mm) exhausted", budget),
                    job_id: None,
                    paper_length_mm: 0.0,
                };
                return Ok(self.record(rec));
            }
        }
        if let Some(limit) = rule.rate_limit_per_hour {
            let cutoff = Utc::now() - chrono::Duration::hours(1);
            let count = self
                .inner
                .state
                .lock()
                .history
                .iter()
                .filter(|h| h.rule_id == rule.id && h.success && h.timestamp >= cutoff)
                .count();
            if count as u32 >= limit {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: false,
                    message: format!("Skipped: rate limit ({} per hour) reached", limit),
                    job_id: None,
                    paper_length_mm: 0.0,
                };
                return Ok(self.record(rec));
            }
        }

        let options = Self::parse_options(&rule.action.params);
        let kind = rule.action.kind.as_str();
        if kind == "request_approval" {
            let rec = RunRecord {
                timestamp: Utc::now(),
                rule_id: rule.id.clone(),
                trigger: trigger.to_string(),
                success: true,
                message: "Approval requested (recorded only; not printed)".into(),
                job_id: None,
                paper_length_mm: 0.0,
            };
            return Ok(self.record(rec));
        }
        if kind == "render_preview" {
            let input = match Self::build_input(&rule.action) {
                Ok(i) => i,
                Err(e) => {
                    let rec = RunRecord {
                        timestamp: Utc::now(),
                        rule_id: rule.id.clone(),
                        trigger: trigger.to_string(),
                        success: false,
                        message: e,
                        job_id: None,
                        paper_length_mm: 0.0,
                    };
                    return Ok(self.record(rec));
                }
            };
            return match self.inner.service.render_content(input, &options).await {
                Ok((content, _profile)) => {
                    let rec = RunRecord {
                        timestamp: Utc::now(),
                        rule_id: rule.id.clone(),
                        trigger: trigger.to_string(),
                        success: true,
                        message: format!("Preview rendered: {}x{} px", content.width_px, content.height_px),
                        job_id: None,
                        paper_length_mm: 0.0,
                    };
                    Ok(self.record(rec))
                }
                Err(e) => {
                    let rec = RunRecord {
                        timestamp: Utc::now(),
                        rule_id: rule.id.clone(),
                        trigger: trigger.to_string(),
                        success: false,
                        message: e.to_string(),
                        job_id: None,
                        paper_length_mm: 0.0,
                    };
                    Ok(self.record(rec))
                }
            };
        }
        let input = match Self::build_input(&rule.action) {
            Ok(i) => i,
            Err(e) => {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: false,
                    message: e,
                    job_id: None,
                    paper_length_mm: 0.0,
                };
                return Ok(self.record(rec));
            }
        };
        match self
            .inner
            .service
            .submit(input, SubmitOptions { render: options, render_only: false })
            .await
        {
            Ok(job) => {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: true,
                    message: format!("Job {} queued ({})", job.id, job.status.as_str()),
                    job_id: Some(job.id),
                    paper_length_mm: job.metadata.paper_length_mm,
                };
                Ok(self.record(rec))
            }
            Err(e) => {
                let rec = RunRecord {
                    timestamp: Utc::now(),
                    rule_id: rule.id.clone(),
                    trigger: trigger.to_string(),
                    success: false,
                    message: e.to_string(),
                    job_id: None,
                    paper_length_mm: 0.0,
                };
                Ok(self.record(rec))
            }
        }
    }

    /// Fire due schedule/interval rules. Returns the number of rules that ran.
    pub async fn tick(&self, now: DateTime<Local>) -> usize {
        if !self.enabled() {
            return 0;
        }
        let mut to_fire: Vec<String> = Vec::new();
        {
            let mut state = self.inner.state.lock();
            let utc_now = now.with_timezone(&Utc);
            for rs in state.rules.iter_mut() {
                if !rs.rule.enabled {
                    continue;
                }
                match rs.rule.trigger.kind.as_str() {
                    "schedule" => {
                        if let Some(time) = &rs.rule.trigger.time {
                            let hm = format!("{:02}:{:02}", now.hour(), now.minute());
                            if time.trim() == hm {
                                let key = format!("{}-{}", now.date_naive(), hm);
                                if rs.last_schedule_key.as_deref() != Some(key.as_str()) {
                                    rs.last_schedule_key = Some(key);
                                    to_fire.push(rs.rule.id.clone());
                                }
                            }
                        }
                    }
                    "interval" => {
                        if let Some(secs) = rs.rule.trigger.secs {
                            if secs > 0 {
                                match rs.last_interval_fire {
                                    None => rs.last_interval_fire = Some(utc_now),
                                    Some(last) => {
                                        if (utc_now - last).num_seconds() >= secs as i64 {
                                            rs.last_interval_fire = Some(utc_now);
                                            to_fire.push(rs.rule.id.clone());
                                        }
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut ran = 0;
        for id in to_fire {
            if let Ok(rec) = self.run_rule(&id, "schedule", false).await {
                if rec.success {
                    ran += 1;
                }
            }
        }
        ran
    }

    pub async fn trigger_webhook(&self, id: &str, _payload: Option<&Value>) -> Result<Value, String> {
        if !self.enabled() {
            return Err("Automation is disabled (set automation.enabled=true in config)".into());
        }
        let rule_id = {
            let state = self.inner.state.lock();
            state
                .rules
                .iter()
                .find(|r| {
                    r.rule.trigger.kind == "webhook"
                        && (r.rule.trigger.id.as_deref() == Some(id) || r.rule.id == id)
                })
                .map(|r| r.rule.id.clone())
                .ok_or_else(|| format!("No webhook automation rule with id '{}'", id))?
        };
        let rec = self.run_rule(&rule_id, "webhook", false).await?;
        Ok(serde_json::to_value(rec).unwrap_or_else(|_| json!({})))
    }

    pub async fn trigger_manual(&self, id: &str) -> Result<Value, String> {
        if !self.enabled() {
            return Err("Automation is disabled (set automation.enabled=true in config)".into());
        }
        {
            let state = self.inner.state.lock();
            if !state.rules.iter().any(|r| r.rule.id == id || r.rule.trigger.id.as_deref() == Some(id)) {
                return Err(format!("Unknown automation rule: {}", id));
            }
        }
        let rec = self.run_rule(id, "manual", true).await?;
        Ok(serde_json::to_value(rec).unwrap_or_else(|_| json!({})))
    }

    /// Poll file_watch rules for new or changed files. Returns the number of rules that ran.
    pub async fn watch_tick(&self) -> usize {
        if !self.enabled() {
            return 0;
        }
        let mut fires: Vec<String> = Vec::new();
        {
            let mut state = self.inner.state.lock();
            let rules: Vec<(String, String, String)> = state
                .rules
                .iter()
                .filter(|r| r.rule.enabled && r.rule.trigger.kind == "file_watch")
                .filter_map(|r| {
                    let path = r.rule.trigger.path.clone()?;
                    let event = r.rule.trigger.event.clone().unwrap_or_else(|| "modified".into());
                    Some((r.rule.id.clone(), path, event))
                })
                .collect();
            for (rule_id, path, event) in rules {
                let current: Option<(u64, u64)> = std::fs::metadata(&path).ok().and_then(|m| {
                    let modified = m
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    Some((modified, m.len()))
                });
                let previous = state.file_states.get(&path).cloned().flatten();
                let should_fire = match (&previous, &current) {
                    (None, Some(_)) => true,
                    (Some(prev), Some(cur)) if prev != cur => true,
                    _ => false,
                };
                let _ = event;
                state.file_states.insert(path, current);
                if should_fire {
                    fires.push(rule_id);
                }
            }
        }
        let mut ran = 0;
        for id in fires {
            if let Ok(rec) = self.run_rule(&id, "file_watch", false).await {
                if rec.success {
                    ran += 1;
                }
            }
        }
        ran
    }
}
