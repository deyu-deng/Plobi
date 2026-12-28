use super::*;
use crate::routes::dispatch_route;
use plobi_cron::CronScheduler;
use plobi_mcp::McpToolSpec;
use plobi_state::SessionDb;
use plobi_tools::ToolRegistry;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[test]
fn memory_mcp_servers_and_raw_config_roundtrip() {
    let tmp = std::env::temp_dir().join(format!("plobi-settings-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(tmp.join("memories")).unwrap();
    std::fs::write(tmp.join("memories").join("MEMORY.md"), "remember this").unwrap();
    std::fs::write(tmp.join("memories").join("USER.md"), "user note").unwrap();

    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone())
    .with_mcp_path(tmp.join("mcp").join("servers.json"));

    let (st, mem) = dispatch_settings_route(&Method::GET, "/api/memory", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(mem["active"], "builtin");
    assert_eq!(mem["builtin_files"]["memory"], 13);
    assert_eq!(mem["builtin_files"]["user"], 9);

    let reset_body = serde_json::to_vec(&json!({ "target": "user" })).unwrap();
    let (st, reset_resp) =
        dispatch_settings_route(&Method::POST, "/api/memory/reset", &reset_body, &state)
            .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(reset_resp["deleted"], json!(["USER.md"]));
    assert!(!tmp.join("memories").join("USER.md").exists());
    assert!(tmp.join("memories").join("MEMORY.md").exists());

    let mcp_body = serde_json::to_vec(&json!({
        "name": "fs-mcp",
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem"],
        "enabled": true
    }))
    .unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::POST, "/api/mcp/servers", &mcp_body, &state).unwrap();
    assert_eq!(st, StatusCode::CREATED);
    assert!(tmp.join("mcp").join("servers.json").is_file());

    state.mcp.set_cached_tools(
        "fs-mcp",
        vec![McpToolSpec {
            server: "fs-mcp".into(),
            name: "list_dir".into(),
            description: "List directory".into(),
            input_schema: json!({"type": "object"}),
        }],
    );

    let (st, list) =
        dispatch_settings_route(&Method::GET, "/api/mcp/servers", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list["servers"].as_array().unwrap().len(), 1);
    assert_eq!(list["servers"][0]["name"], "fs-mcp");
    assert_eq!(list["servers"][0]["tools"], json!(["list_dir"]));
    assert_eq!(
        extract_mcp_test_server("/api/mcp/servers/fs%2Dmcp/test").as_deref(),
        Some("fs-mcp")
    );
    // Reject empty or nested DELETE MCP server paths
    assert!(dispatch_settings_route(&Method::DELETE, "/api/mcp/servers/", &[], &state).is_none());
    assert!(dispatch_settings_route(&Method::DELETE, "/api/mcp/servers/a/b", &[], &state).is_none());

    // Toggle disabled clears cached tools
    let dis_body = serde_json::to_vec(&json!({ "enabled": false })).unwrap();
    let (st, _) = dispatch_settings_route(
        &Method::PUT,
        "/api/mcp/servers/fs-mcp/enabled",
        &dis_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(!state.mcp.get_server("fs-mcp").unwrap().enabled);
    assert!(state.mcp.cached_tools_for("fs-mcp").is_none());

    let (st, _) =
        dispatch_settings_route(&Method::DELETE, "/api/mcp/servers/fs-mcp", &[], &state)
            .unwrap();
    assert_eq!(st, StatusCode::OK);

    let cfg_body =
        serde_json::to_vec(&json!({ "content": "model: claude-sonnet-4\n" })).unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::PUT, "/api/config/raw", &cfg_body, &state).unwrap();
    assert_eq!(st, StatusCode::OK);

    let (st, raw) =
        dispatch_settings_route(&Method::GET, "/api/config/raw", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(raw["exists"], true);
    assert_eq!(raw["content"], "model: claude-sonnet-4\n");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn structured_config_deep_merge_and_model_info_work() {
    let tmp = std::env::temp_dir().join(format!("plobi-cfg-merge-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    // Rejects non-object config
    let bad = serde_json::to_vec(&json!({ "config": ["bad"] })).unwrap();
    let (st, _) = dispatch_settings_route(&Method::PUT, "/api/config", &bad, &state).unwrap();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Initial write
    let first = serde_json::to_vec(&json!({
        "config": {
            "model": "claude-sonnet-4",
            "provider": "anthropic",
            "ui": { "theme": "dark", "fontSize": 14 }
        }
    }))
    .unwrap();
    let (st, _) = dispatch_settings_route(&Method::PUT, "/api/config", &first, &state).unwrap();
    assert_eq!(st, StatusCode::OK);

    // Second write deep-merges nested object and preserves siblings
    let second = serde_json::to_vec(&json!({
        "config": {
            "context_length": 200000,
            "ui": { "theme": "light" }
        }
    }))
    .unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::PUT, "/api/config", &second, &state).unwrap();
    assert_eq!(st, StatusCode::OK);

    let (st, loaded) =
        dispatch_settings_route(&Method::GET, "/api/config", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(loaded["model"], "claude-sonnet-4");
    assert_eq!(loaded["ui"]["theme"], "light");
    assert_eq!(loaded["ui"]["fontSize"], 14);

    let (st, defaults) =
        dispatch_settings_route(&Method::GET, "/api/config/defaults", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(defaults, json!({}));

    // /api/model/info reads from structured config.json
    let (st, info) =
        dispatch_route(&Method::GET, "/api/model/info", &BTreeMap::new(), &[], &state);
    assert_eq!(st, StatusCode::OK);
    assert_eq!(info["model"], "claude-sonnet-4");
    assert_eq!(info["provider"], "anthropic");
    assert_eq!(info["effective_context_length"], 200000);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn custom_providers_round_trip_and_validate() {
    let tmp = std::env::temp_dir().join(format!("plobi-custom-prov-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    let (st, initial) =
        dispatch_settings_route(&Method::GET, "/api/providers/custom", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(initial["providers"], json!([]));

    // Rejects invalid URL (missing http/https scheme)
    let bad_url = serde_json::to_vec(&json!({
        "providers": [{ "name": "Local", "base_url": "localhost:8000" }]
    }))
    .unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::PUT, "/api/providers/custom", &bad_url, &state).unwrap();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Rejects unsupported protocol
    let bad_proto = serde_json::to_vec(&json!({
        "providers": [{ "name": "Local", "base_url": "https://gateway.local/v1", "protocol": "grpc" }]
    }))
    .unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::PUT, "/api/providers/custom", &bad_proto, &state).unwrap();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // Saves valid list with normalized ids and defaults
    let body = serde_json::to_vec(&json!({
        "providers": [
            { "name": "Magpie Local", "base_url": "https://gateway.local/v1", "api_key": "sk-test" },
            { "name": "Magpie Local", "base_url": "https://gateway.local/anthropic", "protocol": "anthropic", "enabled": false }
        ]
    }))
    .unwrap();
    let (st, saved) =
        dispatch_settings_route(&Method::PUT, "/api/providers/custom", &body, &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(saved["ok"], true);
    assert_eq!(saved["providers"][0]["id"], "magpie-local");
    assert_eq!(saved["providers"][0]["protocol"], "openai");
    assert_eq!(saved["providers"][0]["enabled"], true);
    assert_eq!(saved["providers"][1]["id"], "magpie-local-2");
    assert_eq!(saved["providers"][1]["protocol"], "anthropic");
    assert_eq!(saved["providers"][1]["enabled"], false);

    // Whole-array replace removes dropped entries
    let replace = serde_json::to_vec(&json!({
        "providers": [
            { "id": "ollama", "name": "Ollama", "base_url": "https://ollama.local/v1" }
        ]
    }))
    .unwrap();
    let (st, _) =
        dispatch_settings_route(&Method::PUT, "/api/providers/custom", &replace, &state).unwrap();
    assert_eq!(st, StatusCode::OK);

    let (st, loaded) =
        dispatch_settings_route(&Method::GET, "/api/providers/custom", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(loaded["providers"].as_array().unwrap().len(), 1);
    assert_eq!(loaded["providers"][0]["id"], "ollama");

    // Stored under custom_providers in config.yaml without touching global openai keys
    let (st, cfg) =
        dispatch_settings_route(&Method::GET, "/api/config", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(cfg["custom_providers"].is_array());
    assert!(cfg.get("OPENAI_BASE_URL").is_none());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn get_mcp_servers_includes_plugin_declared_backends_without_polluting_user_file() {
    let tmp = std::env::temp_dir().join(format!("plobi-mcp-plugin-list-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let repo = tmp.join("repo-plugins");
    let office_dir = repo.join("office");
    std::fs::create_dir_all(&office_dir).unwrap();
    std::fs::write(office_dir.join("server.mjs"), "// mock mcp").unwrap();
    std::fs::write(
        office_dir.join("plugin.json"),
        serde_json::to_string(&json!({
            "name": "office",
            "version": "0.4.0",
            "mcp": {
                "transport": "stdio",
                "command": "node",
                "args": ["server.mjs"]
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let mcp_path = tmp.join("mcp").join("servers.json");
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone())
    .with_repo_plugins_dir(repo)
    .with_mcp_path(mcp_path.clone());

    let (st, list) =
        dispatch_settings_route(&Method::GET, "/api/mcp/servers", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    let servers = list["servers"].as_array().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0]["name"], "plugin:office");
    assert_eq!(servers[0]["source"], "plugin");
    assert_eq!(servers[0]["plugin"], "office");
    assert_eq!(servers[0]["transport"], "stdio");
    assert_eq!(servers[0]["enabled"], true);
    assert!(!mcp_path.exists());

    // After syncing backends into state.mcp, entry stays deduplicated and tagged as plugin.
    crate::plugin_routes::sync_plugin_backends(&state);
    let (st, list_synced) =
        dispatch_settings_route(&Method::GET, "/api/mcp/servers", &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    let synced_servers = list_synced["servers"].as_array().unwrap();
    assert_eq!(synced_servers.len(), 1);
    assert_eq!(synced_servers[0]["source"], "plugin");
    assert_eq!(synced_servers[0]["plugin"], "office");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn put_config_hot_reloads_delegation_defaults_and_limits() {
    let tmp = std::env::temp_dir().join(format!("plobi-cfg-hot-del-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    let body = serde_json::to_vec(&json!({
        "config": {
            "delegation": {
                "provider": "openai",
                "model": "gpt-4o-mini",
                "max_spawn_depth": 2
            }
        }
    }))
    .unwrap();
    let (st, res) =
        dispatch_settings_route(&Method::PUT, "/api/config", &body, &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["ok"], true);

    let limits = state.delegation.limits();
    assert_eq!(limits.max_spawn_depth, 2);
    assert_eq!(limits.default_provider.as_deref(), Some("openai"));
    assert_eq!(limits.default_model.as_deref(), Some("gpt-4o-mini"));

    let _ = std::fs::remove_dir_all(&tmp);
}
