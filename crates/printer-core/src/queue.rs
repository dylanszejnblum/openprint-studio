//! Print job model and concurrency-safe queue with optional JSON persistence.

use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use printer_protocol::JobMetadata;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Pending,
    Rendering,
    Ready,
    Transmitting,
    Transmitted,
    Completed,
    Failed,
    Cancelled,
}

impl JobStatus {
    pub fn is_terminal(&self) -> bool {
        matches!(self, JobStatus::Transmitted | JobStatus::Completed | JobStatus::Failed | JobStatus::Cancelled)
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            JobStatus::Pending => "pending",
            JobStatus::Rendering => "rendering",
            JobStatus::Ready => "ready",
            JobStatus::Transmitting => "transmitting",
            JobStatus::Transmitted => "transmitted",
            JobStatus::Completed => "completed",
            JobStatus::Failed => "failed",
            JobStatus::Cancelled => "cancelled",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintJob {
    pub id: Uuid,
    pub created_at: DateTime<Utc>,
    pub content_type: String,
    pub source: String,
    pub printer_id: Option<String>,
    pub status: JobStatus,
    pub progress: f64,
    pub bytes_transmitted: u64,
    pub total_bytes: u64,
    pub error: Option<String>,
    #[serde(default)]
    pub metadata: JobMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
}

impl PrintJob {
    pub fn new(content_type: &str, source: &str, printer_id: Option<String>) -> Self {
        PrintJob {
            id: Uuid::new_v4(),
            created_at: Utc::now(),
            content_type: content_type.to_string(),
            source: source.to_string(),
            printer_id,
            status: JobStatus::Pending,
            progress: 0.0,
            bytes_transmitted: 0,
            total_bytes: 0,
            error: None,
            metadata: JobMetadata::default(),
            content: None,
            result: None,
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PersistedQueue {
    #[serde(default)]
    jobs: Vec<PrintJob>,
    #[serde(default)]
    paused: bool,
}

struct QueueInner {
    jobs: Vec<PrintJob>,
    paused: bool,
}

pub struct PrintQueue {
    inner: Arc<Mutex<QueueInner>>,
    path: Option<PathBuf>,
    retain_content: bool,
}

impl Clone for PrintQueue {
    fn clone(&self) -> Self {
        PrintQueue { inner: self.inner.clone(), path: self.path.clone(), retain_content: self.retain_content }
    }
}

impl PrintQueue {
    pub fn new(path: Option<PathBuf>, retain_content: bool) -> Self {
        let mut loaded = false;
        let mut state = PersistedQueue::default();
        if let Some(p) = &path {
            if let Ok(text) = std::fs::read_to_string(p) {
                if let Ok(parsed) = serde_json::from_str::<PersistedQueue>(&text) {
                    state = parsed;
                    loaded = true;
                }
            }
        }
        let mut inner = QueueInner { jobs: state.jobs, paused: state.paused };
        if !retain_content {
            for j in &mut inner.jobs {
                j.content = None;
            }
        }
        let q = PrintQueue {
            inner: Arc::new(Mutex::new(inner)),
            path,
            retain_content,
        };
        // Regenerate persisted idempotent file only when a path exists.
        if loaded {
            q.persist();
        }
        q
    }

    fn persist_locked(&self, inner: &QueueInner) {
        if let Some(p) = &self.path {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let state = PersistedQueue { jobs: inner.jobs.clone(), paused: inner.paused };
            if let Ok(text) = serde_json::to_string_pretty(&state) {
                let tmp = p.with_extension("json.tmp");
                if std::fs::write(&tmp, text).is_ok() {
                    let _ = std::fs::rename(&tmp, p);
                }
            }
        }
    }

    pub fn persist(&self) {
        let inner = self.inner.lock();
        self.persist_locked(&inner);
    }

    pub fn is_paused(&self) -> bool {
        self.inner.lock().paused
    }

    pub fn pause(&self) {
        let mut inner = self.inner.lock();
        inner.paused = true;
        self.persist_locked(&inner);
    }

    pub fn resume(&self) {
        let mut inner = self.inner.lock();
        inner.paused = false;
        self.persist_locked(&inner);
    }

    pub fn enqueue(&self, mut job: PrintJob) -> PrintJob {
        if !self.retain_content {
            job.content = None;
        }
        let mut inner = self.inner.lock();
        inner.jobs.push(job.clone());
        self.persist_locked(&inner);
        job
    }

    pub fn list(&self) -> Vec<PrintJob> {
        self.inner.lock().jobs.clone()
    }

    pub fn get(&self, id: &Uuid) -> Option<PrintJob> {
        self.inner.lock().jobs.iter().find(|j| &j.id == id).cloned()
    }

    pub fn update<F>(&self, id: &Uuid, f: F) -> Option<PrintJob>
    where
        F: FnOnce(&mut PrintJob),
    {
        let mut inner = self.inner.lock();
        let job = inner.jobs.iter_mut().find(|j| &j.id == id)?;
        f(job);
        if !self.retain_content {
            job.content = None;
        }
        let result = job.clone();
        self.persist_locked(&inner);
        Some(result)
    }

    pub fn set_status(&self, id: &Uuid, status: JobStatus) -> Option<PrintJob> {
        self.update(id, |j| {
            j.status = status;
            if status.is_terminal() {
                if status != JobStatus::Failed {
                    j.error = None;
                }
            }
        })
    }

    pub fn update_progress(&self, id: &Uuid, progress: f64, bytes_transmitted: u64) -> Option<PrintJob> {
        self.update(id, |j| {
            j.progress = progress.clamp(0.0, 1.0);
            j.bytes_transmitted = bytes_transmitted;
        })
    }

    pub fn reorder(&self, ids: &[Uuid]) -> bool {
        let mut inner = self.inner.lock();
        let ranks: std::collections::HashMap<Uuid, usize> =
            ids.iter().enumerate().map(|(i, id)| (*id, i)).collect();
        let mut pending: Vec<(usize, PrintJob)> = inner
            .jobs
            .iter()
            .enumerate()
            .filter(|(_, j)| j.status == JobStatus::Pending)
            .map(|(i, j)| (i, j.clone()))
            .collect();
        pending.sort_by_key(|(i, j)| (ranks.get(&j.id).copied().unwrap_or(usize::MAX), *i));
        let mut iter = pending.into_iter().map(|(_, j)| j);
        for job in inner.jobs.iter_mut() {
            if job.status == JobStatus::Pending {
                if let Some(next) = iter.next() {
                    *job = next;
                }
            }
        }
        self.persist_locked(&inner);
        true
    }

    pub fn cancel(&self, id: &Uuid) -> Result<PrintJob, String> {
        let mut inner = self.inner.lock();
        let job = inner.jobs.iter_mut().find(|j| &j.id == id).ok_or_else(|| "Job not found".to_string())?;
        if job.status.is_terminal() {
            return Err(format!("Job is already {}", job.status.as_str()));
        }
        if job.status == JobStatus::Transmitting {
            // Cancellation is best-effort; the physical printer may still finish.
        }
        job.status = JobStatus::Cancelled;
        job.error = Some("Cancelled by user".into());
        let result = job.clone();
        self.persist_locked(&inner);
        Ok(result)
    }

    pub fn retry(&self, id: &Uuid) -> Result<PrintJob, String> {
        let mut inner = self.inner.lock();
        let job = inner.jobs.iter_mut().find(|j| &j.id == id).ok_or_else(|| "Job not found".to_string())?;
        job.status = JobStatus::Pending;
        job.error = None;
        job.progress = 0.0;
        job.bytes_transmitted = 0;
        let result = job.clone();
        self.persist_locked(&inner);
        Ok(result)
    }

    pub fn duplicate(&self, id: &Uuid) -> Result<PrintJob, String> {
        let mut inner = self.inner.lock();
        let original = inner.jobs.iter().find(|j| &j.id == id).cloned().ok_or_else(|| "Job not found".to_string())?;
        let mut copy = original;
        copy.id = Uuid::new_v4();
        copy.created_at = Utc::now();
        copy.status = JobStatus::Pending;
        copy.progress = 0.0;
        copy.bytes_transmitted = 0;
        copy.error = None;
        copy.result = None;
        if !self.retain_content {
            copy.content = None;
        }
        inner.jobs.push(copy.clone());
        self.persist_locked(&inner);
        Ok(copy)
    }

    pub fn cancel_all(&self) -> usize {
        let mut inner = self.inner.lock();
        let mut count = 0;
        for job in inner.jobs.iter_mut() {
            if !job.status.is_terminal() {
                job.status = JobStatus::Cancelled;
                job.error = Some("Cancelled by user".into());
                count += 1;
            }
        }
        self.persist_locked(&inner);
        count
    }

    pub fn history(&self) -> Vec<PrintJob> {
        self.list()
    }

    pub fn pending_ids(&self) -> Vec<Uuid> {
        self.inner
            .lock()
            .jobs
            .iter()
            .filter(|j| j.status == JobStatus::Pending)
            .map(|j| j.id)
            .collect()
    }
}
