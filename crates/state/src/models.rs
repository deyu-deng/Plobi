use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StateError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("title conflict: '{title}' is already in use by session {conflict_id}")]
    TitleConflict { title: String, conflict_id: String },
    #[error("session '{session_id}' is leased to '{holder}' (local '{local_device}', epoch={epoch})")]
    LeaseLost {
        session_id: String,
        holder: String,
        local_device: String,
        epoch: i64,
    },
}

pub type StateResult<T> = Result<T, StateError>;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateSessionParams {
    pub id: String,
    pub source: String,
    pub user_id: Option<String>,
    pub session_key: Option<String>,
    pub chat_id: Option<String>,
    pub chat_type: Option<String>,
    pub thread_id: Option<String>,
    pub model: Option<String>,
    pub model_config: Option<Value>,
    pub system_prompt: Option<String>,
    pub parent_session_id: Option<String>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub agent_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRecord {
    pub id: String,
    pub source: String,
    pub user_id: Option<String>,
    pub session_key: Option<String>,
    pub chat_id: Option<String>,
    pub chat_type: Option<String>,
    pub thread_id: Option<String>,
    pub display_name: Option<String>,
    pub model: Option<String>,
    pub model_config: Option<Value>,
    pub parent_session_id: Option<String>,
    pub started_at: f64,
    pub ended_at: Option<f64>,
    pub end_reason: Option<String>,
    pub message_count: i64,
    pub tool_call_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub reasoning_tokens: i64,
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    pub git_repo_root: Option<String>,
    pub title: Option<String>,
    pub api_call_count: i64,
    pub rewind_count: i64,
    pub archived: bool,
    pub agent_id: String,
    pub lease_owner: Option<String>,
    pub lease_until: Option<f64>,
    pub lease_epoch: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppendMessageParams {
    #[serde(default)]
    pub session_id: String,
    pub role: String,
    pub content: Option<Value>,
    pub tool_call_id: Option<String>,
    pub tool_calls: Option<Value>,
    pub tool_name: Option<String>,
    pub effect_disposition: Option<String>,
    pub token_count: Option<i64>,
    pub finish_reason: Option<String>,
    pub reasoning: Option<String>,
    pub reasoning_content: Option<String>,
    pub reasoning_details: Option<Value>,
    pub platform_message_id: Option<String>,
    pub asked_by: Option<String>,
    pub kind: Option<String>,
    pub reply_to: Option<String>,
    pub rich_body: Option<String>,
    #[serde(default)]
    pub observed: bool,
    pub timestamp: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageRecord {
    pub id: i64,
    pub session_id: String,
    pub role: String,
    pub content: Option<Value>,
    pub tool_call_id: Option<String>,
    pub tool_calls: Option<Value>,
    pub tool_name: Option<String>,
    pub effect_disposition: Option<String>,
    pub timestamp: f64,
    pub token_count: Option<i64>,
    pub finish_reason: Option<String>,
    pub reasoning: Option<String>,
    pub reasoning_content: Option<String>,
    pub reasoning_details: Option<Value>,
    pub platform_message_id: Option<String>,
    pub asked_by: Option<String>,
    pub kind: Option<String>,
    pub reply_to: Option<String>,
    pub rich_body: Option<String>,
    pub observed: bool,
    pub active: bool,
    pub compacted: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ListSessionsQuery {
    pub source: Option<String>,
    pub exclude_sources: Vec<String>,
    pub agent_id: Option<String>,
    pub include_archived: bool,
    pub archived_only: bool,
    pub min_message_count: i64,
    pub limit: usize,
    pub offset: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaseState {
    pub session_id: String,
    pub owner: String,
    pub until: f64,
    pub epoch: i64,
    pub expired: bool,
    pub takeover_allowed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LeaseAcquireResult {
    pub acquired: bool,
    pub epoch: i64,
    pub lease_until: f64,
    pub owner: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OplogEntry {
    pub id: i64,
    pub session_id: String,
    pub kind: String,
    pub device_id: Option<String>,
    pub epoch: i64,
    pub ts: f64,
    pub payload: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RewindResult {
    pub rewound_count: usize,
    pub target_message_id: i64,
    pub new_head_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub id: i64,
    pub session_id: String,
    pub role: String,
    pub snippet: String,
    pub timestamp: f64,
    pub tool_name: Option<String>,
    pub source: String,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModelUsageBreakdown {
    pub model: String,
    pub billing_provider: String,
    pub api_call_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub reasoning_tokens: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UsageSummary {
    pub session_count: i64,
    pub message_count: i64,
    pub tool_call_count: i64,
    pub api_call_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub reasoning_tokens: i64,
    pub by_model: Vec<ModelUsageBreakdown>,
}
