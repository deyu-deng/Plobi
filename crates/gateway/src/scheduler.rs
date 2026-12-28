use crate::routes::GatewayState;
use plobi_cron::CronScheduler;
use plobi_runtime::{RuntimeEvent, TurnConfig};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::task::JoinHandle;

fn now_unix_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn persist_if_configured(scheduler: &CronScheduler, cron_path: Option<&PathBuf>) {
    if let Some(path) = cron_path {
        let _ = scheduler.save(path);
    }
}

/// Builds the `TurnConfig` for a scheduled cron job using the exact same
/// config/roster/plugin resolution as interactive chat turns.
fn build_cron_turn_config(state: &GatewayState, session_id: String) -> TurnConfig {
    crate::build_turn_config(
        state,
        session_id,
        "default".to_string(),
        None,
        String::new(),
        None,
        None,
        None,
        None,
        None,
    )
}

/// Spawns a lightweight background loop that checks due cron jobs every `tick_interval`
/// and runs them through `AgentRuntime` on the target Agent's continuous thread.
pub fn spawn_cron_runner(state: Arc<GatewayState>, tick_interval: Duration) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(tick_interval.max(Duration::from_secs(1)));
        // Skip immediate burst on startup so gateway ready banner prints cleanly.
        ticker.tick().await;

        loop {
            ticker.tick().await;
            let now = now_unix_secs();
            let due = {
                let Ok(mut guard) = state.cron.lock() else {
                    continue;
                };
                let jobs: Vec<_> = guard.due_jobs(now).into_iter().cloned().collect();
                for job in &jobs {
                    let _ = guard.mark_executed(&job.id, now);
                }
                if !jobs.is_empty() {
                    persist_if_configured(&guard, state.cron_path.as_ref());
                }
                jobs
            };

            let Some(runtime) = state.runtime.clone() else {
                continue;
            };

            for job in due {
                let st = state.clone();
                let rt = runtime.clone();
                tokio::spawn(async move {
                    let session_id = match job.session_id.filter(|s| !s.trim().is_empty()) {
                        Some(id) => id,
                        None => match st.db.ensure_agent_thread("default", "cron", None, None) {
                            Ok(rec) => rec.id,
                            Err(_) => return,
                        },
                    };
                    let cfg = build_cron_turn_config(&st, session_id.clone());
                    let hub = st.hub.clone();
                    let sid = session_id.clone();
                    let res = rt
                        .run_turn_stream(&cfg, &job.prompt, &move |ev| {
                            hub.publish(sid.clone(), ev);
                        })
                        .await;
                    if let Err(err) = res {
                        st.hub.publish(
                            session_id,
                            RuntimeEvent::Error {
                                message: format!("cron job '{}' failed: {err}", job.id),
                            },
                        );
                    }
                });
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::Mutex;

    #[test]
    fn cron_turn_config_inherits_home_provider_model_and_tool_filter() {
        let tmp = std::env::temp_dir().join(format!("plobi-cron-cfg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(
            tmp.join("config.yaml"),
            "provider: demo-relay\nmodel: demo-model\n",
        )
        .unwrap();

        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        let cfg = build_cron_turn_config(&state, "cron-session-1".to_string());
        assert_eq!(cfg.session_id, "cron-session-1");
        assert_eq!(cfg.agent_id, "default");
        assert_eq!(cfg.plobi_home.as_deref(), Some(tmp.as_path()));
        assert_eq!(cfg.provider_id.as_deref(), Some("demo-relay"));
        assert_eq!(cfg.model, "demo-model");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
