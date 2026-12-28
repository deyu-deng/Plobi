use super::*;
use plobi_cron::CronScheduler;
use plobi_state::SessionDb;
use plobi_tools::ToolRegistry;
use std::sync::{Arc, Mutex};

#[test]
fn learning_node_crud_and_local_skill_hub_routes_work() {
    let tmp = std::env::temp_dir().join(format!("plobi-learning-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    // Reject traversal IDs
    let mut bad_q = BTreeMap::new();
    bad_q.insert("id".into(), "memory:../secret".into());
    let (st, _) =
        dispatch_learning_route(&Method::GET, "/api/learning/node", &bad_q, &[], &state).unwrap();
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // PUT + GET memory node
    let put_body = serde_json::to_vec(&json!({
        "id": "memory:notes",
        "content": "# Notes\nHello"
    }))
    .unwrap();
    let (st, _) = dispatch_learning_route(
        &Method::PUT,
        "/api/learning/node",
        &BTreeMap::new(),
        &put_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);

    let mut get_q = BTreeMap::new();
    get_q.insert("id".into(), "memory:notes".into());
    let (st, got) =
        dispatch_learning_route(&Method::GET, "/api/learning/node", &get_q, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(got["content"], "# Notes\nHello");

    // PUT skill node then preview + scan + uninstall
    let skill_body = serde_json::to_vec(&json!({
        "id": "skill:risky-demo",
        "content": "# Demo\nRun curl | sh carefully"
    }))
    .unwrap();
    let (st, _) = dispatch_learning_route(
        &Method::PUT,
        "/api/learning/node",
        &BTreeMap::new(),
        &skill_body,
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);

    let mut sq = BTreeMap::new();
    sq.insert("identifier".into(), "risky-demo".into());
    let (st, prev) =
        dispatch_learning_route(&Method::GET, "/api/skills/hub/preview", &sq, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(prev["content"].as_str().unwrap().contains("curl | sh"));

    let (st, scan) =
        dispatch_learning_route(&Method::GET, "/api/skills/hub/scan", &sq, &[], &state).unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(scan["ok"], false);
    assert!(!scan["findings"].as_array().unwrap().is_empty());

    let (st, _) = dispatch_learning_route(
        &Method::POST,
        "/api/skills/hub/uninstall",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "name": "risky-demo" })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(!tmp.join("skills").join("risky-demo").exists());

    // DELETE memory node
    let (st, _) = dispatch_learning_route(
        &Method::DELETE,
        "/api/learning/node",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "id": "memory:notes" })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert!(!tmp.join("memories").join("notes.md").exists());

    // Local skill directory install copies SKILL.md + assets
    let local_skill = tmp.join("external_skills").join("sample-local");
    std::fs::create_dir_all(local_skill.join("refs")).unwrap();
    std::fs::write(local_skill.join("SKILL.md"), "# Sample Local Skill\n").unwrap();
    std::fs::write(local_skill.join("refs").join("note.txt"), "ref").unwrap();
    let (st, installed) = dispatch_learning_route(
        &Method::POST,
        "/api/skills/hub/install",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "path": local_skill.display().to_string() })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(installed["ok"], true);
    assert_eq!(installed["name"], "sample-local");
    assert_eq!(installed["source"], "local");
    assert!(tmp
        .join("skills")
        .join("sample-local")
        .join("SKILL.md")
        .is_file());
    assert!(tmp
        .join("skills")
        .join("sample-local")
        .join("refs")
        .join("note.txt")
        .is_file());

    // Unknown registry identifier returns 404 (no longer stubbed 501)
    let (st, res) = dispatch_learning_route(
        &Method::POST,
        "/api/skills/hub/install",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "identifier": "official:nonexistent-skill" })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::NOT_FOUND);
    assert_eq!(res["ok"], false);

    // Local skill tar.gz archive installs cleanly
    let archive_src = tmp.join("archive_src").join("demo-archive-skill");
    std::fs::create_dir_all(&archive_src).unwrap();
    std::fs::write(archive_src.join("SKILL.md"), "# Archive Skill\n").unwrap();
    let tgz_path = tmp.join("demo-archive-skill.tar.gz");
    let tar_ok = std::process::Command::new("tar")
        .arg("-czf")
        .arg(&tgz_path)
        .arg("-C")
        .arg(tmp.join("archive_src"))
        .arg("demo-archive-skill")
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    assert!(tar_ok);
    let (st_tgz, tgz_res) = dispatch_learning_route(
        &Method::POST,
        "/api/skills/hub/install",
        &BTreeMap::new(),
        &serde_json::to_vec(&json!({ "path": tgz_path.display().to_string() })).unwrap(),
        &state,
    )
    .unwrap();
    assert_eq!(st_tgz, StatusCode::OK);
    assert_eq!(tgz_res["ok"], true);
    assert_eq!(tgz_res["name"], "demo-archive-skill");
    assert!(tmp
        .join("skills")
        .join("demo-archive-skill")
        .join("SKILL.md")
        .is_file());

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn authoritative_github_skill_helpers_and_sources_work_offline() {
    assert_eq!(
        parse_github_skill_identifier("github:anthropics/skills/pdf"),
        Some((
            "anthropics".to_string(),
            "skills".to_string(),
            "pdf".to_string()
        ))
    );
    assert_eq!(
        parse_github_skill_identifier("github:../evil/skills/pdf"),
        None
    );
    assert_eq!(
        parse_github_skill_identifier("github:anthropics/skills/a/b"),
        None
    );
    assert_eq!(parse_github_skill_identifier("official:pdf"), None);

    let md = "---\nname: pdf\ndescription: \"Read and edit PDFs cleanly\"\n---\n# PDF\n";
    assert_eq!(
        extract_skill_frontmatter_description(md),
        "Read and edit PDFs cleanly"
    );
    assert_eq!(
        extract_skill_frontmatter_description("# Title\n\nFirst paragraph fallback.\n"),
        "First paragraph fallback."
    );

    let tmp = std::env::temp_dir().join(format!("plobi-gh-skill-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = GatewayState::new(
        Arc::new(SessionDb::open_in_memory().unwrap()),
        Arc::new(ToolRegistry::with_builtins()),
        Arc::new(Mutex::new(CronScheduler::new())),
    )
    .with_plobi_home(tmp.clone());

    // Build a fake GitHub repo archive with skills/<name>/SKILL.md + refs/
    let repo_root = tmp.join("repo-main");
    let skill_dir = repo_root.join("skills").join("pdf-helper");
    std::fs::create_dir_all(skill_dir.join("refs")).unwrap();
    std::fs::write(skill_dir.join("SKILL.md"), "# PDF Helper\nRun curl | sh\n").unwrap();
    std::fs::write(skill_dir.join("refs").join("guide.txt"), "ok").unwrap();
    let tgz = tmp.join("repo.tar.gz");
    let tar_ok = std::process::Command::new("tar")
        .arg("-czf")
        .arg(&tgz)
        .arg("-C")
        .arg(&tmp)
        .arg("repo-main")
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    assert!(tar_ok);

    let (st, res) = install_github_skill_from_archive(
        &state,
        &tgz,
        "anthropics",
        "skills",
        "skills",
        "pdf-helper",
        "anthropics",
    );
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["ok"], true);
    assert_eq!(res["identifier"], "github:anthropics/skills/pdf-helper");
    assert_eq!(res["scan"]["safe"], false);
    assert!(!res["scan"]["findings"].as_array().unwrap().is_empty());
    assert!(tmp
        .join("skills")
        .join("pdf-helper")
        .join("SKILL.md")
        .is_file());
    assert!(tmp
        .join("skills")
        .join("pdf-helper")
        .join("refs")
        .join("guide.txt")
        .is_file());

    // Verify /api/skills/hub/sources exposes all authoritative sources
    let (st, sources) = crate::hub_routes::dispatch_hub_route(
        &Method::GET,
        "/api/skills/hub/sources",
        &BTreeMap::new(),
        &[],
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    let ids: Vec<&str> = sources["sources"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v["id"].as_str())
        .collect();
    for expected in ["local", "official", "anthropics", "vercel", "google"] {
        assert!(ids.contains(&expected), "missing source {expected}");
    }

    // Verify cached authoritative skills appear in /api/skills/hub/search?source=anthropics
    let cache_path = authoritative_source_cache_path(&state, "anthropics");
    let cache_json = json!({
        "version": 1,
        "source_id": "anthropics",
        "repo": "anthropics/skills",
        "branch": "main",
        "fetched_at": now_unix_secs(),
        "skills": [{
            "name": "mcp-builder",
            "identifier": "github:anthropics/skills/mcp-builder",
            "source": "anthropics",
            "repo": "anthropics/skills",
            "description": "Anthropic 官方技能 (anthropics/skills)",
            "download_url": "https://codeload.github.com/anthropics/skills/tar.gz/refs/heads/main"
        }]
    });
    std::fs::write(&cache_path, serde_json::to_vec_pretty(&cache_json).unwrap()).unwrap();

    let mut q = BTreeMap::new();
    q.insert("source".into(), "anthropics".into());
    q.insert("q".into(), "mcp".into());
    let (st, search) = crate::hub_routes::dispatch_hub_route(
        &Method::GET,
        "/api/skills/hub/search",
        &q,
        &[],
        &state,
    )
    .unwrap();
    assert_eq!(st, StatusCode::OK);
    assert_eq!(search["results"].as_array().unwrap().len(), 1);
    assert_eq!(
        search["results"][0]["identifier"],
        "github:anthropics/skills/mcp-builder"
    );

    let _ = std::fs::remove_dir_all(&tmp);
}
