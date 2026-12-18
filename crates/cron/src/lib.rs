pub mod expr;

pub use expr::{CronExpr, CronField};

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CronError {
    #[error("invalid schedule expression: {0}")]
    InvalidSchedule(String),
    #[error("job '{0}' not found")]
    NotFound(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("storage error: {0}")]
    Storage(String),
}

pub type CronResult<T> = Result<T, CronError>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CronSchedule {
    EverySeconds { seconds: u64 },
    OneShot { run_at: f64 },
    CronExpr { expr: String },
}

/// Parses human-friendly intervals (`"every 30s"`, `"every 15m"`, `"every 2h"`, `"every 1d"`)
/// or 5-field cron expressions (`"*/15 * * * *"`).
pub fn parse_schedule(raw: &str) -> CronResult<CronSchedule> {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("every ").map(str::trim) {
        if rest.len() < 2 {
            return Err(CronError::InvalidSchedule(raw.to_string()));
        }
        let (num_part, unit) = rest.split_at(rest.len() - 1);
        let value: u64 = num_part
            .trim()
            .parse()
            .map_err(|_| CronError::InvalidSchedule(raw.to_string()))?;
        if value == 0 {
            return Err(CronError::InvalidSchedule("interval must be > 0".into()));
        }
        let multiplier = match unit {
            "s" | "S" => 1,
            "m" | "M" => 60,
            "h" | "H" => 3600,
            "d" | "D" => 86_400,
            _ => return Err(CronError::InvalidSchedule(raw.to_string())),
        };
        return Ok(CronSchedule::EverySeconds {
            seconds: value.saturating_mul(multiplier),
        });
    }

    let parsed = CronExpr::parse(trimmed)?;
    Ok(CronSchedule::CronExpr { expr: parsed.raw })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CronJob {
    pub id: String,
    pub name: String,
    pub schedule: CronSchedule,
    pub prompt: String,
    pub session_id: Option<String>,
    pub enabled: bool,
    pub last_run_at: Option<f64>,
    pub next_run_at: Option<f64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct CronScheduler {
    jobs: BTreeMap<String, CronJob>,
}

impl CronScheduler {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(path: &Path) -> CronResult<Self> {
        if !path.exists() {
            return Ok(Self::new());
        }
        let raw = std::fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, path: &Path) -> CronResult<()> {
        let bytes = serde_json::to_vec_pretty(self)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), &bytes)
            .map_err(CronError::Storage)?;
        Ok(())
    }

    pub fn upsert(&mut self, job: CronJob) {
        self.jobs.insert(job.id.clone(), job);
    }

    pub fn remove(&mut self, id: &str) -> CronResult<CronJob> {
        self.jobs
            .remove(id)
            .ok_or_else(|| CronError::NotFound(id.to_string()))
    }

    pub fn list(&self) -> Vec<&CronJob> {
        self.jobs.values().collect()
    }

    /// Returns all enabled jobs whose `next_run_at <= now`.
    pub fn due_jobs(&self, now: f64) -> Vec<&CronJob> {
        self.jobs
            .values()
            .filter(|j| j.enabled && j.next_run_at.is_some_and(|t| t <= now))
            .collect()
    }

    /// Marks a job as executed at `now` and computes its next run timestamp.
    pub fn mark_executed(&mut self, id: &str, now: f64) -> CronResult<()> {
        let job = self
            .jobs
            .get_mut(id)
            .ok_or_else(|| CronError::NotFound(id.to_string()))?;
        job.last_run_at = Some(now);
        match &job.schedule {
            CronSchedule::EverySeconds { seconds } => {
                job.next_run_at = Some(now + (*seconds as f64));
            }
            CronSchedule::OneShot { .. } => {
                job.enabled = false;
                job.next_run_at = None;
            }
            CronSchedule::CronExpr { expr } => {
                let parsed = CronExpr::parse(expr)?;
                match parsed.next_after(now) {
                    Some(next) => job.next_run_at = Some(next),
                    None => {
                        job.enabled = false;
                        job.next_run_at = None;
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_schedules_and_advances_due_jobs() {
        assert_eq!(
            parse_schedule("every 15m").unwrap(),
            CronSchedule::EverySeconds { seconds: 900 }
        );
        assert!(matches!(
            parse_schedule("*/5 * * * *").unwrap(),
            CronSchedule::CronExpr { .. }
        ));
        assert!(parse_schedule("invalid").is_err());
        assert!(parse_schedule("99 * * * *").is_err());

        let mut sched = CronScheduler::new();
        sched.upsert(CronJob {
            id: "hb".into(),
            name: "Heartbeat".into(),
            schedule: CronSchedule::EverySeconds { seconds: 300 },
            prompt: "check status".into(),
            session_id: None,
            enabled: true,
            last_run_at: None,
            next_run_at: Some(1000.0),
        });

        assert_eq!(sched.due_jobs(1000.0).len(), 1);
        sched.mark_executed("hb", 1000.0).unwrap();
        assert!(sched.due_jobs(1200.0).is_empty());
        assert_eq!(sched.due_jobs(1300.0).len(), 1);
    }

    #[test]
    fn advances_cron_expr_jobs_accurately() {
        let mut sched = CronScheduler::new();
        sched.upsert(CronJob {
            id: "quarter".into(),
            name: "Quarter Hour".into(),
            schedule: parse_schedule("*/15 * * * *").unwrap(),
            prompt: "tick".into(),
            session_id: None,
            enabled: true,
            last_run_at: None,
            next_run_at: Some(0.0),
        });

        sched.mark_executed("quarter", 10.0).unwrap();
        assert_eq!(sched.list()[0].next_run_at, Some(900.0));
    }
}
