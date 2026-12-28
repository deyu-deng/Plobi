use crate::approval::ApprovalMode;
use crate::{AgentRuntime, TurnConfig};
use plobi_providers::ProviderRegistry;
use plobi_state::{CreateSessionParams, SessionDb};
use plobi_tools::{
    Tool, ToolContext, ToolError, ToolFilter, ToolFuture, ToolOrigin, ToolOutput, ToolRegistry,
    ToolResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// Legacy 7 capability items shared between `DelegationEngine` and `/api/virtuosos/roles`.
pub const VIRTUOSO_CAPABILITY_POOL: &[(&str, &str, &[&str])] = &[
    ("read_files", "读文件", &["filesystem", "search"]),
    ("write_files", "写文件", &["filesystem"]),
    ("run_commands", "跑命令", &["terminal"]),
    ("browse", "上网", &["browser"]),
    ("read_pages", "抄网页", &["web"]),
    ("see_images", "看图", &["vision"]),
    ("operate_desktop", "操作窗口", &["computer_use"]),
];

pub fn capability_key_to_toolsets(key: &str) -> Vec<String> {
    let normalized = key.trim().to_ascii_lowercase();
    if let Some(rest) = normalized.strip_prefix("toolset:") {
        return vec![rest.to_string()];
    }
    if normalized.starts_with("mcp:") {
        return vec![normalized];
    }
    for (cap_key, _label, toolsets) in VIRTUOSO_CAPABILITY_POOL {
        if *cap_key == normalized {
            return toolsets.iter().map(|s| (*s).to_string()).collect();
        }
    }
    Vec::new()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VirtuosoRoleConfig {
    pub key: String,
    pub label: String,
    pub mark: String,
    pub duty: String,
    #[serde(default)]
    pub default_capabilities: Vec<String>,
    #[serde(default)]
    pub default_toolsets: Vec<String>,
    #[serde(default)]
    pub custom: bool,
}

impl VirtuosoRoleConfig {
    pub fn default_capability_keys(&self) -> Vec<String> {
        let mut keys = Vec::new();
        for ts in &self.default_toolsets {
            let k = format!("toolset:{}", ts.trim().to_ascii_lowercase());
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        keys
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VirtuosoRoleOverride {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub disabled_capabilities: Vec<String>,
    #[serde(default)]
    pub enabled_capabilities: Vec<String>,
}

fn overrides_path(plobi_home: &Path) -> PathBuf {
    plobi_home.join("virtuosos").join("roles.json")
}

fn custom_roles_path(plobi_home: &Path) -> PathBuf {
    plobi_home.join("virtuosos").join("custom_roles.json")
}

pub fn load_custom_virtuosos(plobi_home: &Path) -> Vec<VirtuosoRoleConfig> {
    let path = custom_roles_path(plobi_home);
    let mut roles: Vec<VirtuosoRoleConfig> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    for role in &mut roles {
        role.custom = true;
    }
    roles
}

pub fn save_custom_virtuosos(
    plobi_home: &Path,
    roles: &[VirtuosoRoleConfig],
) -> Result<(), String> {
    let path = custom_roles_path(plobi_home);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(roles).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), text.as_bytes()).map(|_| ())
}

pub fn load_virtuoso_overrides(plobi_home: &Path) -> BTreeMap<String, VirtuosoRoleOverride> {
    let path = overrides_path(plobi_home);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_virtuoso_overrides(
    plobi_home: &Path,
    overrides: &BTreeMap<String, VirtuosoRoleOverride>,
) -> Result<(), String> {
    let path = overrides_path(plobi_home);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(overrides).map_err(|e| e.to_string())?;
    plobi_fs::write_buffer_atomic(path.to_string_lossy().to_string(), text.as_bytes()).map(|_| ())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DelegationLimits {
    pub max_spawn_depth: usize,
    pub max_concurrent_children: usize,
    pub max_child_iterations: usize,
    pub max_summary_chars: usize,
    #[serde(default)]
    pub default_provider: Option<String>,
    #[serde(default)]
    pub default_model: Option<String>,
}

impl Default for DelegationLimits {
    fn default() -> Self {
        Self {
            max_spawn_depth: 1,
            max_concurrent_children: 3,
            max_child_iterations: 10,
            max_summary_chars: 4_000,
            default_provider: None,
            default_model: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveChildRun {
    pub child_session_id: String,
    pub parent_session_id: String,
    pub agent_id: String,
    pub virtuoso_role: Option<String>,
    pub goal: String,
    pub model: String,
    pub started_at: f64,
    pub tool_calls: usize,
}

#[derive(Debug, Clone)]
pub struct DelegationRequest {
    pub virtuoso_role: Option<String>,
    pub goal: String,
    pub context: Option<String>,
    pub expected_output: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DelegationOutcome {
    pub child_session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub virtuoso_role: Option<String>,
    pub summary: String,
    pub iterations: usize,
    pub tool_calls_executed: usize,
}

struct ActiveRunGuard {
    engine: Arc<DelegationEngine>,
    child_session_id: String,
}

impl Drop for ActiveRunGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.engine.active.lock() {
            guard.remove(&self.child_session_id);
        }
    }
}

/// Shared execution engine backing both generic `leaf` subagents (`delegate_task`)
/// and domain `orchestrator` Virtuosos (`call_virtuoso`).
pub struct DelegationEngine {
    db: Arc<SessionDb>,
    providers: Arc<RwLock<ProviderRegistry>>,
    tools: Arc<ToolRegistry>,
    roles: RwLock<Vec<VirtuosoRoleConfig>>,
    limits: RwLock<DelegationLimits>,
    active: Mutex<BTreeMap<String, ActiveChildRun>>,
    seq: AtomicU64,
}

fn now_unix_secs_f64() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn cap_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let prefix: String = text.chars().take(max_chars).collect();
    format!("{prefix}\n...[truncated]")
}

fn build_child_prompt(
    duty: Option<&str>,
    goal: &str,
    context: Option<&str>,
    expected_output: Option<&str>,
) -> String {
    let mut parts = Vec::new();
    match duty {
        Some(d) if !d.trim().is_empty() => parts.push(d.trim().to_string()),
        _ => parts.push(
            "You are a focused subagent. Execute only the assigned task using your available tools and return a concise, verified summary."
                .to_string(),
        ),
    }
    parts.push(format!("## Assigned Goal\n{}", goal.trim()));
    if let Some(ctx) = context.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("## Additional Context\n{ctx}"));
    }
    if let Some(exp) = expected_output.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("## Expected Output\n{exp}"));
    }
    parts.join("\n\n")
}

pub fn effective_virtuoso_toolsets(
    role: &VirtuosoRoleConfig,
    overrides: &VirtuosoRoleOverride,
) -> Vec<String> {
    let mut disabled_toolsets = BTreeSet::new();
    for key in &overrides.disabled_capabilities {
        for ts in capability_key_to_toolsets(key) {
            disabled_toolsets.insert(ts);
        }
    }

    let mut effective = Vec::new();
    for ts in &role.default_toolsets {
        let clean = ts.trim().to_ascii_lowercase();
        if !clean.is_empty() && !disabled_toolsets.contains(&clean) && !effective.contains(&clean) {
            effective.push(clean);
        }
    }
    for key in &overrides.enabled_capabilities {
        for ts in capability_key_to_toolsets(key) {
            if !disabled_toolsets.contains(&ts) && !effective.contains(&ts) {
                effective.push(ts);
            }
        }
    }
    effective
}

impl DelegationEngine {
    pub fn new(
        db: Arc<SessionDb>,
        providers: Arc<RwLock<ProviderRegistry>>,
        tools: Arc<ToolRegistry>,
    ) -> Self {
        Self {
            db,
            providers,
            tools,
            roles: RwLock::new(Vec::new()),
            limits: RwLock::new(DelegationLimits::default()),
            active: Mutex::new(BTreeMap::new()),
            seq: AtomicU64::new(0),
        }
    }

    pub fn set_roles(&self, roles: Vec<VirtuosoRoleConfig>) {
        if let Ok(mut guard) = self.roles.write() {
            *guard = roles;
        }
    }

    pub fn list_roles(&self) -> Vec<VirtuosoRoleConfig> {
        self.roles.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn get_role(&self, key: &str) -> Option<VirtuosoRoleConfig> {
        let needle = key.trim().to_ascii_lowercase();
        self.roles.read().ok().and_then(|g| {
            g.iter()
                .find(|r| r.key.to_ascii_lowercase() == needle)
                .cloned()
        })
    }

    pub fn set_limits(&self, limits: DelegationLimits) {
        if let Ok(mut guard) = self.limits.write() {
            *guard = limits;
        }
    }

    pub fn limits(&self) -> DelegationLimits {
        self.limits.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn list_active(&self) -> Vec<ActiveChildRun> {
        self.active
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default()
    }

    pub async fn run_delegation(
        self: &Arc<Self>,
        ctx: &ToolContext,
        req: DelegationRequest,
    ) -> ToolResult<DelegationOutcome> {
        let goal = req.goal.trim().to_string();
        if goal.is_empty() {
            return Err(ToolError::InvalidArguments("goal must not be empty".into()));
        }

        let limits = self.limits();
        if ctx.spawn_depth >= limits.max_spawn_depth {
            return Err(ToolError::Execution(format!(
                "delegation depth limit ({}) reached",
                limits.max_spawn_depth
            )));
        }

        let parent_model = self
            .db
            .get_session(&ctx.session_id)
            .ok()
            .flatten()
            .and_then(|s| s.model)
            .unwrap_or_default();
        let configured_provider = limits
            .default_provider
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let configured_model = limits
            .default_model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        if let Some(ref pid) = configured_provider {
            let guard = self
                .providers
                .read()
                .map_err(|_| ToolError::Execution("provider registry lock poisoned".into()))?;
            if guard.get(pid).is_err() {
                let available = guard.list_ids();
                let hint = if available.is_empty() {
                    "当前无可用 provider".to_string()
                } else {
                    format!("可用 provider：{}", available.join(", "))
                };
                return Err(ToolError::Execution(format!(
                    "delegation.provider '{pid}' 未注册或不可用（{hint}）。请检查配置中的 delegation.provider。"
                )));
            }
        }

        let fallback_model = configured_model.unwrap_or(parent_model);

        let (child_prompt, tool_filter, child_model, normalized_role) =
            if let Some(ref role_raw) = req.virtuoso_role {
                let role = self.get_role(role_raw).ok_or_else(|| {
                    ToolError::InvalidArguments(format!("unknown virtuoso role '{role_raw}'"))
                })?;
                let ov = ctx
                    .plobi_home
                    .as_deref()
                    .and_then(|h| load_virtuoso_overrides(h).get(&role.key).cloned())
                    .unwrap_or_default();

                let mut allowed: BTreeSet<String> = effective_virtuoso_toolsets(&role, &ov)
                    .into_iter()
                    .collect();

                let mut blocked: BTreeSet<String> = ["call_virtuoso", "clarify", "memory_update"]
                    .into_iter()
                    .map(ToString::to_string)
                    .collect();
                if ctx.spawn_depth + 1 < limits.max_spawn_depth {
                    allowed.insert("delegation".to_string());
                } else {
                    blocked.insert("delegate_task".to_string());
                }

                let model = ov
                    .model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| fallback_model.clone());

                let filter = ToolFilter {
                    allowed_toolsets: Some(allowed),
                    disabled_toolsets: BTreeSet::new(),
                    blocked_tools: blocked,
                    subagent_leaf_only: false,
                };
                let prompt = build_child_prompt(
                    Some(&role.duty),
                    &goal,
                    req.context.as_deref(),
                    req.expected_output.as_deref(),
                );
                (prompt, filter, model, Some(role.key))
            } else {
                let blocked: BTreeSet<String> =
                    ["delegate_task", "call_virtuoso", "clarify", "memory_update"]
                        .into_iter()
                        .map(ToString::to_string)
                        .collect();
                let filter = ToolFilter {
                    allowed_toolsets: None,
                    disabled_toolsets: BTreeSet::new(),
                    blocked_tools: blocked,
                    subagent_leaf_only: true,
                };
                let prompt = build_child_prompt(
                    None,
                    &goal,
                    req.context.as_deref(),
                    req.expected_output.as_deref(),
                );
                (prompt, filter, fallback_model, None)
            };

        let seq = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let ts_ms = (now_unix_secs_f64() * 1000.0) as u64;
        let child_session_id = format!("sub-{ts_ms}-{seq}");

        self.db
            .create_session(&CreateSessionParams {
                id: child_session_id.clone(),
                source: "subagent".to_string(),
                parent_session_id: (!ctx.session_id.trim().is_empty())
                    .then(|| ctx.session_id.clone()),
                agent_id: ctx.agent_id.clone(),
                model: (!child_model.trim().is_empty()).then(|| child_model.clone()),
                cwd: Some(ctx.workspace_root.to_string_lossy().to_string()),
                model_config: Some(json!({
                    "virtuoso_role": normalized_role,
                    "goal": goal,
                })),
                ..Default::default()
            })
            .map_err(|e| ToolError::Execution(format!("failed to create child session: {e}")))?;

        if let Ok(mut guard) = self.active.lock() {
            guard.insert(
                child_session_id.clone(),
                ActiveChildRun {
                    child_session_id: child_session_id.clone(),
                    parent_session_id: ctx.session_id.clone(),
                    agent_id: ctx.agent_id.clone(),
                    virtuoso_role: normalized_role.clone(),
                    goal: goal.clone(),
                    model: child_model.clone(),
                    started_at: now_unix_secs_f64(),
                    tool_calls: 0,
                },
            );
        }
        let _active_guard = ActiveRunGuard {
            engine: self.clone(),
            child_session_id: child_session_id.clone(),
        };

        let child_runtime = AgentRuntime::with_shared_providers(
            self.db.clone(),
            self.providers.clone(),
            self.tools.clone(),
        );
        let child_cfg = TurnConfig {
            session_id: child_session_id.clone(),
            agent_id: ctx.agent_id.clone(),
            provider_id: configured_provider,
            model: child_model,
            system_prompt: Some(child_prompt),
            workspace_root: ctx.workspace_root.clone(),
            plobi_home: ctx.plobi_home.clone(),
            approval_mode: ApprovalMode::Smart,
            auxiliary_provider_id: None,
            auxiliary_model: None,
            disabled_skills: BTreeSet::new(),
            tool_filter: Some(tool_filter),
            plugin_contexts: Vec::new(),
            spawn_depth: ctx.spawn_depth + 1,
            max_iterations: limits.max_child_iterations,
            max_tokens: None,
            compact_budget_tokens: None,
            compact_keep_recent: 12,
        };

        let res = child_runtime.run_turn(&child_cfg, &goal).await;
        let _ = self.db.end_session(&child_session_id, "completed");

        let outcome = res.map_err(|e| ToolError::Execution(format!("child run failed: {e}")))?;
        Ok(DelegationOutcome {
            child_session_id,
            virtuoso_role: normalized_role,
            summary: cap_chars(&outcome.final_text, limits.max_summary_chars),
            iterations: outcome.iterations,
            tool_calls_executed: outcome.tool_calls_executed,
        })
    }
}

/// Plugin tool (`plugins/agents`) for launching lightweight leaf subagents in single or parallel mode.
pub struct DelegateTaskTool {
    engine: Arc<DelegationEngine>,
}

impl DelegateTaskTool {
    pub fn new(engine: Arc<DelegationEngine>) -> Self {
        Self { engine }
    }
}

fn parse_task_list(args: &Value) -> ToolResult<Vec<DelegationRequest>> {
    if let Some(tasks) = args.get("tasks").and_then(Value::as_array) {
        if tasks.is_empty() {
            return Err(ToolError::InvalidArguments(
                "tasks array must not be empty".into(),
            ));
        }
        let mut out = Vec::with_capacity(tasks.len());
        for item in tasks {
            let goal = item
                .get("goal")
                .and_then(Value::as_str)
                .ok_or_else(|| ToolError::InvalidArguments("each task requires 'goal'".into()))?;
            out.push(DelegationRequest {
                virtuoso_role: None,
                goal: goal.to_string(),
                context: item
                    .get("context")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
                expected_output: item
                    .get("expected_output")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            });
        }
        return Ok(out);
    }

    let goal = args
        .get("goal")
        .and_then(Value::as_str)
        .ok_or_else(|| ToolError::InvalidArguments("missing 'goal' or 'tasks'".into()))?;
    Ok(vec![DelegationRequest {
        virtuoso_role: None,
        goal: goal.to_string(),
        context: args
            .get("context")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        expected_output: args
            .get("expected_output")
            .and_then(Value::as_str)
            .map(ToString::to_string),
    }])
}

impl Tool for DelegateTaskTool {
    fn name(&self) -> &str {
        "delegate_task"
    }

    fn toolset(&self) -> &str {
        "delegation"
    }

    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Plugin
    }

    fn source_id(&self) -> &str {
        "plugin:agents"
    }

    fn description(&self) -> &str {
        "Delegate isolated read/explore/review tasks to lightweight leaf subagents (supports single `goal` or parallel `tasks` array)."
    }

    fn parameters_schema(&self) -> Value {
        json!({
            "type": "object",
            "properties": {
                "goal": { "type": "string", "description": "Single subagent task goal." },
                "context": { "type": "string", "description": "Relevant background constraints." },
                "expected_output": { "type": "string", "description": "Desired return format." },
                "tasks": {
                    "type": "array",
                    "description": "Batch of independent parallel tasks.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "goal": { "type": "string" },
                            "context": { "type": "string" },
                            "expected_output": { "type": "string" }
                        },
                        "required": ["goal"]
                    }
                }
            }
        })
    }

    fn subagent_allowed(&self) -> bool {
        false
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let engine = self.engine.clone();
        let ctx_owned = ctx.clone();
        let parsed = parse_task_list(args);
        Box::pin(async move {
            let tasks = parsed?;
            if tasks.len() == 1 {
                let outcome = engine
                    .run_delegation(&ctx_owned, tasks.into_iter().next().unwrap())
                    .await?;
                return Ok(ToolOutput::ok(
                    serde_json::to_string_pretty(&outcome).unwrap_or_default(),
                ));
            }

            let concurrency = engine.limits().max_concurrent_children.max(1);
            let sem = Arc::new(Semaphore::new(concurrency));
            let mut set = JoinSet::new();
            let mut slots: HashMap<tokio::task::Id, usize> = HashMap::new();
            for (idx, req) in tasks.into_iter().enumerate() {
                let permit_sem = sem.clone();
                let eng = engine.clone();
                let c = ctx_owned.clone();
                let handle = set.spawn(async move {
                    let _permit = permit_sem.acquire_owned().await.ok();
                    (idx, eng.run_delegation(&c, req).await)
                });
                slots.insert(handle.id(), idx);
            }
            let mut results: Vec<(usize, Value)> = Vec::new();
            while let Some(joined) = set.join_next_with_id().await {
                match joined {
                    Ok((_id, (idx, res))) => {
                        let val = match res {
                            Ok(o) => json!({ "ok": true, "result": o }),
                            Err(err) => json!({ "ok": false, "error": err.to_string() }),
                        };
                        results.push((idx, val));
                    }
                    Err(err) => {
                        // A panicking or aborted child must still produce a slot, otherwise
                        // the batch silently returns fewer tasks than the caller asked for.
                        let idx = slots.get(&err.id()).copied().unwrap_or(usize::MAX);
                        let reason = if err.is_panic() {
                            "子任务 panic"
                        } else {
                            "子任务被中止"
                        };
                        results.push((
                            idx,
                            json!({ "ok": false, "error": format!("{reason}：{err}") }),
                        ));
                    }
                }
            }
            results.sort_by_key(|(idx, _)| *idx);
            let ordered: Vec<Value> = results.into_iter().map(|(_, v)| v).collect();
            Ok(ToolOutput::ok(
                serde_json::to_string_pretty(&json!({ "tasks": ordered })).unwrap_or_default(),
            ))
        })
    }
}

/// Plugin tool (`plugins/virtuosos`) for summoning a domain Virtuoso specialist.
pub struct CallVirtuosoTool {
    engine: Arc<DelegationEngine>,
}

impl CallVirtuosoTool {
    pub fn new(engine: Arc<DelegationEngine>) -> Self {
        Self { engine }
    }
}

impl Tool for CallVirtuosoTool {
    fn name(&self) -> &str {
        "call_virtuoso"
    }

    fn toolset(&self) -> &str {
        "virtuosos"
    }

    fn origin(&self) -> ToolOrigin {
        ToolOrigin::Plugin
    }

    fn source_id(&self) -> &str {
        "plugin:virtuosos"
    }

    fn description(&self) -> &str {
        "Summon a domain specialist Virtuoso (e.g. file, browser, software, computer) with scoped tools and optional nested leaf delegation."
    }

    fn parameters_schema(&self) -> Value {
        let keys: Vec<Value> = self
            .engine
            .list_roles()
            .into_iter()
            .map(|r| Value::String(r.key))
            .collect();
        let role_schema = if keys.is_empty() {
            json!({ "type": "string", "description": "Virtuoso role key." })
        } else {
            json!({ "type": "string", "enum": keys, "description": "Virtuoso specialist role key." })
        };
        json!({
            "type": "object",
            "properties": {
                "virtuoso": role_schema,
                "goal": { "type": "string", "description": "Clear domain task objective." },
                "context": { "type": "string", "description": "Optional context or file paths." },
                "expected_output": { "type": "string", "description": "Optional structured deliverable." }
            },
            "required": ["virtuoso", "goal"]
        })
    }

    fn subagent_allowed(&self) -> bool {
        false
    }

    fn execute<'a>(
        &'a self,
        ctx: &'a ToolContext,
        args: &'a Value,
    ) -> ToolFuture<'a, ToolResult<ToolOutput>> {
        let engine = self.engine.clone();
        let ctx_owned = ctx.clone();
        let role = args
            .get("virtuoso")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let goal = args
            .get("goal")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let context = args
            .get("context")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let expected_output = args
            .get("expected_output")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        Box::pin(async move {
            let role = role.ok_or_else(|| {
                ToolError::InvalidArguments("missing string field 'virtuoso'".into())
            })?;
            let goal = goal
                .ok_or_else(|| ToolError::InvalidArguments("missing string field 'goal'".into()))?;
            let outcome = engine
                .run_delegation(
                    &ctx_owned,
                    DelegationRequest {
                        virtuoso_role: Some(role),
                        goal,
                        context,
                        expected_output,
                    },
                )
                .await?;
            Ok(ToolOutput::ok(
                serde_json::to_string_pretty(&outcome).unwrap_or_default(),
            ))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_providers::{
        BoxFuture, ChatRequest, ChatResponse, FinishReason, LlmProvider, ProviderKind,
        ProviderResult, TokenUsage, ToolCall,
    };

    struct InspectingProvider {
        seen_tools_by_model: Mutex<Vec<(String, Vec<String>)>>,
    }

    impl LlmProvider for InspectingProvider {
        fn id(&self) -> &str {
            "insp"
        }

        fn kind(&self) -> ProviderKind {
            ProviderKind::OpenAiCompatible
        }

        fn complete<'a>(
            &'a self,
            request: &'a ChatRequest,
        ) -> BoxFuture<'a, ProviderResult<ChatResponse>> {
            let tool_names: Vec<String> = request.tools.iter().map(|t| t.name.clone()).collect();
            self.seen_tools_by_model
                .lock()
                .unwrap()
                .push((request.model.clone(), tool_names.clone()));
            let last_user = request
                .messages
                .iter()
                .rev()
                .find(|m| m.role == "user")
                .and_then(|m| m.content.as_deref())
                .unwrap_or("");
            let is_leaf_prompt = last_user.contains("LEAF WORK");
            let should_nest = request.model == "file-model"
                && !is_leaf_prompt
                && tool_names.contains(&"delegate_task".to_string())
                && request.messages.iter().filter(|m| m.role == "tool").count() == 0;
            Box::pin(async move {
                if should_nest {
                    return Ok(ChatResponse {
                        model: request.model.clone(),
                        content: None,
                        tool_calls: vec![ToolCall {
                            id: "tc_nest".into(),
                            name: "delegate_task".into(),
                            arguments: json!({ "goal": "LEAF WORK" }),
                        }],
                        finish_reason: FinishReason::ToolCalls,
                        usage: TokenUsage::default(),
                    });
                }
                let content = if let Some(last_tool) = request
                    .messages
                    .iter()
                    .rev()
                    .find(|m| m.role == "tool")
                    .and_then(|m| m.content.as_deref())
                {
                    format!("combined:{last_tool}")
                } else {
                    format!("done:{}", request.model)
                };
                Ok(ChatResponse {
                    model: request.model.clone(),
                    content: Some(content),
                    tool_calls: Vec::new(),
                    finish_reason: FinishReason::Stop,
                    usage: TokenUsage::default(),
                })
            })
        }
    }

    #[tokio::test]
    async fn delegate_task_leaf_and_virtuoso_depth_and_toolsets_behave_cleanly() {
        let tmp = std::env::temp_dir().join(format!("plobi-del-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let mut ov = BTreeMap::new();
        ov.insert(
            "file".to_string(),
            VirtuosoRoleOverride {
                model: Some("file-model".to_string()),
                ..Default::default()
            },
        );
        save_virtuoso_overrides(&tmp, &ov).unwrap();

        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        db.create_session(&CreateSessionParams {
            id: "parent-1".into(),
            source: "desktop".into(),
            agent_id: "default".into(),
            model: Some("parent-model".into()),
            ..Default::default()
        })
        .unwrap();

        let provider = Arc::new(InspectingProvider {
            seen_tools_by_model: Mutex::new(Vec::new()),
        });
        let mut reg = ProviderRegistry::new();
        reg.register(provider.clone());
        let providers = Arc::new(RwLock::new(reg));
        let tools = Arc::new(ToolRegistry::with_builtins());

        let engine = Arc::new(DelegationEngine::new(db.clone(), providers, tools.clone()));
        engine.set_roles(vec![VirtuosoRoleConfig {
            key: "file".into(),
            label: "文件".into(),
            mark: "文".into(),
            duty: "Handle files".into(),
            default_capabilities: vec!["read_files".into(), "write_files".into()],
            default_toolsets: vec!["filesystem".into(), "search".into()],
            custom: false,
        }]);
        tools.register(Arc::new(DelegateTaskTool::new(engine.clone())));
        tools.register(Arc::new(CallVirtuosoTool::new(engine.clone())));

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.clone()),
            session_id: "parent-1".into(),
            agent_id: "default".into(),
            spawn_depth: 0,
        };

        // 1. Leaf batch delegation restricts memory_update/delegate_task/call_virtuoso
        let batch_out = tools
            .dispatch(
                &ctx,
                "delegate_task",
                &json!({ "tasks": [{ "goal": "t1" }, { "goal": "t2" }] }),
            )
            .await
            .unwrap();
        assert!(!batch_out.is_error);
        let parsed: Value = serde_json::from_str(&batch_out.content).unwrap();
        assert_eq!(parsed["tasks"].as_array().unwrap().len(), 2);

        // 2. Depth=1 Virtuoso sees filesystem, does NOT see run_command or delegate_task
        let v_out = tools
            .dispatch(
                &ctx,
                "call_virtuoso",
                &json!({ "virtuoso": "file", "goal": "Organize notes" }),
            )
            .await
            .unwrap();
        let v_json: Value = serde_json::from_str(&v_out.content).unwrap();
        assert_eq!(v_json["virtuoso_role"], "file");
        assert_eq!(v_json["summary"], "done:file-model");
        let child_rec = db
            .get_session(v_json["child_session_id"].as_str().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(child_rec.source, "subagent");
        assert_eq!(
            child_rec.model_config.unwrap()["virtuoso_role"],
            json!("file")
        );

        // 3. Raising max_spawn_depth=2 lets Virtuoso invoke delegate_task (1 hop leaf)
        engine.set_limits(DelegationLimits {
            max_spawn_depth: 2,
            ..Default::default()
        });
        let v2_out = tools
            .dispatch(
                &ctx,
                "call_virtuoso",
                &json!({ "virtuoso": "file", "goal": "Delegate leaf helper" }),
            )
            .await
            .unwrap();
        let v2_json: Value = serde_json::from_str(&v2_out.content).unwrap();
        assert!(v2_json["summary"].as_str().unwrap().contains("combined:"));

        let seen = provider.seen_tools_by_model.lock().unwrap().clone();
        // First call was leaf -> no memory_update, no delegate_task, no call_virtuoso
        assert!(!seen[0].1.contains(&"memory_update".to_string()));
        assert!(!seen[0].1.contains(&"delegate_task".to_string()));
        // File virtuoso call at depth=1 -> has read_file, lacks run_command & delegate_task
        let file_depth1 = seen.iter().find(|(m, _)| m == "file-model").unwrap();
        assert!(file_depth1.1.contains(&"read_file".to_string()));
        assert!(!file_depth1.1.contains(&"run_command".to_string()));
        assert!(!file_depth1.1.contains(&"delegate_task".to_string()));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn delegation_honors_default_model_and_reports_missing_provider() {
        let tmp = std::env::temp_dir().join(format!("plobi-del-cfg-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        db.create_session(&CreateSessionParams {
            id: "parent-cfg".into(),
            source: "desktop".into(),
            agent_id: "default".into(),
            model: Some("parent-model".into()),
            ..Default::default()
        })
        .unwrap();

        let provider = Arc::new(InspectingProvider {
            seen_tools_by_model: Mutex::new(Vec::new()),
        });
        let mut reg = ProviderRegistry::new();
        reg.register(provider.clone());
        let providers = Arc::new(RwLock::new(reg));
        let tools = Arc::new(ToolRegistry::with_builtins());

        let engine = Arc::new(DelegationEngine::new(db, providers, tools));
        engine.set_limits(DelegationLimits {
            default_provider: Some("insp".into()),
            default_model: Some("custom-delegation-model".into()),
            ..Default::default()
        });

        let ctx = ToolContext {
            workspace_root: tmp.clone(),
            plobi_home: Some(tmp.clone()),
            session_id: "parent-cfg".into(),
            agent_id: "default".into(),
            spawn_depth: 0,
        };

        let out = engine
            .run_delegation(
                &ctx,
                DelegationRequest {
                    virtuoso_role: None,
                    goal: "quick check".into(),
                    context: None,
                    expected_output: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(out.summary, "done:custom-delegation-model");

        // Missing provider surfaces an explicit, actionable error instead of silent 404
        engine.set_limits(DelegationLimits {
            default_provider: Some("missing-provider".into()),
            ..Default::default()
        });
        let err = engine
            .run_delegation(
                &ctx,
                DelegationRequest {
                    virtuoso_role: None,
                    goal: "should fail".into(),
                    context: None,
                    expected_output: None,
                },
            )
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains("missing-provider"));
        assert!(err.contains("insp"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
