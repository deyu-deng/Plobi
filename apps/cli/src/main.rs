mod check_scripts;
mod mcp_servers;

use clap::{Parser, Subcommand};
use plobi_cron::CronScheduler;
use plobi_gateway::{
    make_runtime_interaction_handler, spawn_cron_runner, spawn_gateway, GatewayState,
};
use plobi_providers::ProviderRegistry;
use plobi_runtime::AgentRuntime;
use plobi_state::{ListSessionsQuery, SessionDb};
use plobi_tools::ToolRegistry;
use std::io::Write;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

#[derive(Parser)]
#[command(name = "plobi", version, about = "Plobi native Rust CLI")]
struct Cli {
    /// Override state.db path
    #[arg(long, global = true)]
    db: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Print Plobi workspace status and SQLite state summary
    Status,
    /// List built-in tools registered in the Rust engine
    Tools,
    /// Inspect an Agent's continuous conversation thread or search history
    Sessions {
        #[command(subcommand)]
        action: SessionAction,
    },
    /// Start the local Rust HTTP gateway server
    Gateway {
        #[arg(long, default_value = "127.0.0.1:8765")]
        addr: SocketAddr,
    },
    /// Verify Windows scripts (.ps1/.cmd/.bat) have UTF-8 BOM when non-ASCII and param() first
    CheckScripts {
        #[arg(value_name = "PATH")]
        paths: Vec<PathBuf>,
    },
    /// Run a built-in stdio MCP server for an official plugin
    Mcp {
        #[command(subcommand)]
        server: McpServerKind,
    },
}

#[derive(Subcommand)]
enum McpServerKind {
    /// Official agenda plugin stdio MCP server
    Agenda,
    /// Official note plugin stdio MCP server
    Note,
}

#[derive(Subcommand)]
enum SessionAction {
    /// List Agent conversation ledgers
    List {
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Full-text & CJK search across conversation history
    Search {
        query: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
}

fn load_providers() -> ProviderRegistry {
    GatewayState::build_providers_for_home(&plobi_core::get_plobi_home())
}

fn resolve_plugins_dir() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("PLOBI_PLUGINS_DIR") {
        let p = PathBuf::from(explicit.trim());
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let candidates = [
                exe_dir.join("../Resources/plugins"),
                exe_dir.join("plugins"),
                exe_dir.join("resources/plugins"),
                exe_dir.join("../lib/Plobi/plugins"),
            ];
            for cand in candidates {
                if cand.is_dir() {
                    return Some(cand);
                }
            }
        }
    }
    std::env::current_dir()
        .ok()
        .and_then(|cwd| plobi_plugin::resolve_dev_plugins_dir(&cwd))
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();

    if matches!(cli.command, Commands::Tools) {
        let tools = ToolRegistry::with_builtins();
        for def in tools.list_definitions(None) {
            println!("{}\t{}", def.name, def.description);
        }
        return;
    }

    if let Commands::CheckScripts { ref paths } = cli.command {
        std::process::exit(check_scripts::run(paths));
    }

    if let Commands::Mcp { ref server } = cli.command {
        let code = match server {
            McpServerKind::Agenda => mcp_servers::run_agenda(),
            McpServerKind::Note => mcp_servers::run_note(),
        };
        std::process::exit(code);
    }

    let db = match SessionDb::open(cli.db.as_deref()) {
        Ok(db) => Arc::new(db),
        Err(err) => {
            eprintln!("failed to open state db: {err}");
            std::process::exit(1);
        }
    };

    match cli.command {
        Commands::Tools | Commands::CheckScripts { .. } | Commands::Mcp { .. } => unreachable!(),
        Commands::Status => {
            let sessions = db
                .list_sessions(&ListSessionsQuery {
                    limit: 1000,
                    include_archived: true,
                    ..Default::default()
                })
                .unwrap_or_default();
            let tools = ToolRegistry::with_builtins();
            let providers = load_providers();
            println!("Plobi Rust Engine v{}", env!("CARGO_PKG_VERSION"));
            println!(
                "State DB:  {} (schema v{}, fts={})",
                db.db_path()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| ":memory:".into()),
                db.schema_version(),
                db.fts_enabled()
            );
            println!("Config:    {}", plobi_core::get_config_path().display());
            println!("Threads:   {}", sessions.len());
            println!("Tools:     {}", tools.len());
            println!(
                "Providers: {} (default={})",
                if providers.list_ids().is_empty() {
                    "none".to_string()
                } else {
                    providers.list_ids().join(", ")
                },
                providers.default_id().unwrap_or("none")
            );
        }
        Commands::Sessions { action } => match action {
            SessionAction::List { limit } => {
                let rows = db
                    .list_sessions(&ListSessionsQuery {
                        limit,
                        ..Default::default()
                    })
                    .unwrap_or_default();
                for s in rows {
                    println!(
                        "{}\t[{}]\t{} msgs\t{}",
                        s.id,
                        s.source,
                        s.message_count,
                        s.title.as_deref().unwrap_or("(untitled)")
                    );
                }
            }
            SessionAction::Search { query, limit } => {
                let hits = db
                    .search_messages(&query, None, None, limit)
                    .unwrap_or_default();
                for h in hits {
                    println!("{} ({}) [{}]: {}", h.session_id, h.role, h.source, h.snippet);
                }
            }
        },
        Commands::Gateway { addr } => {
            let tools = Arc::new(ToolRegistry::with_builtins());
            let plobi_home = plobi_core::get_plobi_home();
            // The gateway is a separate process: the shell can only capture its
            // raw stdio, so it must open its own structured log file.
            let log_path = plobi_core::logging::init_with_panic_hook(&plobi_home, "gateway");
            plobi_core::logging::info(&format!(
                "gateway boot: version={} pid={} addr={} home={} log={}",
                env!("CARGO_PKG_VERSION"),
                std::process::id(),
                addr,
                plobi_home.display(),
                log_path.display()
            ));
            let cron_path = plobi_home.join("cron").join("jobs.json");
            let cron_store = CronScheduler::load(&cron_path).unwrap_or_default();
            let cron = Arc::new(Mutex::new(cron_store));
            let mcp_path = plobi_home.join("mcp").join("servers.json");
            let mcp = Arc::new(plobi_mcp::McpManager::load_from(&mcp_path).unwrap_or_default());
            let acp_path = plobi_home.join("acp").join("agents.json");
            let acp_store = plobi_acp::AcpRegistry::load(&acp_path).unwrap_or_default();
            let acp = Arc::new(Mutex::new(acp_store));
            let providers_reg = load_providers();
            let has_providers = !providers_reg.list_ids().is_empty();
            let providers = Arc::new(RwLock::new(providers_reg));
            let mut state = GatewayState::new(db.clone(), tools.clone(), cron)
                .with_cron_path(cron_path)
                .with_mcp(mcp.clone())
                .with_mcp_path(mcp_path)
                .with_acp(acp)
                .with_acp_path(acp_path)
                .with_plobi_home(plobi_home)
                .with_shared_providers(providers.clone());
            let runtime = Arc::new(
                AgentRuntime::with_shared_providers(db, providers, tools)
                    .with_mcp(mcp)
                    .with_interaction_handler(make_runtime_interaction_handler(
                        state.interactions.clone(),
                        state.hub.clone(),
                    )),
            );
            state = state.with_runtime(runtime);
            if let Some(plugins_dir) = resolve_plugins_dir() {
                state = state.with_repo_plugins_dir(plugins_dir);
            }
            let _ = plobi_gateway::plugin_routes::sync_plugin_backends(&state);
            let shared_state = Arc::new(state);
            plobi_gateway::app_control::attach_app_control(&shared_state);
            let cron_handle = spawn_cron_runner(shared_state.clone(), Duration::from_secs(15));
            match spawn_gateway(addr, shared_state).await {
                Ok((bound, handle)) => {
                    let runtime_mode = if has_providers { "enabled" } else { "no-providers" };
                    plobi_core::logging::info(&format!(
                        "gateway listening on http://{bound} (runtime={runtime_mode})"
                    ));
                    println!("PLOBI_BACKEND_READY port={}", bound.port());
                    println!(
                        "Plobi Rust gateway listening on http://{bound} (runtime={})",
                        if has_providers { "enabled" } else { "no-providers" }
                    );
                    let _ = std::io::stdout().flush();
                    let _ = tokio::signal::ctrl_c().await;
                    plobi_core::logging::info("gateway shutting down on ctrl-c");
                    cron_handle.abort();
                    handle.abort();
                }
                Err(err) => {
                    cron_handle.abort();
                    plobi_core::logging::error(&format!("failed to start gateway: {err}"));
                    eprintln!("failed to start gateway: {err}");
                    std::process::exit(1);
                }
            }
        }
    }
}
