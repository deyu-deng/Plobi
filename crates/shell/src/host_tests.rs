use super::*;
use crate::preview_cmds::classify_extension;

#[test]
fn masks_tokens_safely() {
    assert_eq!(mask_token(""), None);
    assert_eq!(mask_token("abc"), Some("••••".to_string()));
    assert_eq!(
        mask_token("sk-1234567890abcd"),
        Some("••••abcd".to_string())
    );
}

#[test]
fn maps_legacy_cloud_mode_to_remote() {
    assert_eq!(normalize_mode("cloud"), "remote");
    assert_eq!(normalize_mode("remote"), "remote");
    assert_eq!(normalize_mode("local"), "local");
}

#[test]
fn classifies_preview_extensions() {
    assert_eq!(
        classify_extension("png"),
        ("image/png", "image", "image", true)
    );
    assert_eq!(
        classify_extension("rs"),
        ("text/x-rust", "text", "rust", false)
    );
    assert_eq!(
        classify_extension("pdf"),
        ("application/pdf", "binary", "binary", true)
    );
}

#[test]
fn resolves_saved_token_when_test_payload_omits_it() {
    let mut cfg = DesktopConfigFile::default();
    cfg.connection.remote_token = "saved-root-tok".to_string();
    cfg.per_profile.insert(
        "work".to_string(),
        StoredConnection {
            remote_token: "saved-work-tok".to_string(),
            ..Default::default()
        },
    );
    let empty_root = DesktopConnectionConfigInputDto {
        mode: "remote".into(),
        profile: None,
        remote_auth_mode: None,
        remote_token: Some("   ".into()),
        remote_url: None,
        cloud_org: None,
    };
    assert_eq!(
        resolve_test_bearer_token(&cfg, &empty_root, None).as_deref(),
        Some("saved-root-tok")
    );
    let work_profile = DesktopConnectionConfigInputDto {
        mode: "remote".into(),
        profile: Some("work".into()),
        remote_auth_mode: None,
        remote_token: None,
        remote_url: None,
        cloud_org: None,
    };
    assert_eq!(
        resolve_test_bearer_token(&cfg, &work_profile, None).as_deref(),
        Some("saved-work-tok")
    );
    let explicit = DesktopConnectionConfigInputDto {
        mode: "remote".into(),
        profile: Some("work".into()),
        remote_auth_mode: None,
        remote_token: Some("override-tok".into()),
        remote_url: None,
        cloud_org: None,
    };
    assert_eq!(
        resolve_test_bearer_token(&cfg, &explicit, None).as_deref(),
        Some("override-tok")
    );
    let local_req = DesktopConnectionConfigInputDto {
        mode: "local".into(),
        profile: None,
        remote_auth_mode: None,
        remote_token: Some("should-not-leak".into()),
        remote_url: None,
        cloud_org: None,
    };
    assert_eq!(resolve_test_bearer_token(&cfg, &local_req, None), None);
    assert_eq!(
        resolve_test_bearer_token(&cfg, &local_req, Some("local-sidecar-tok")).as_deref(),
        Some("local-sidecar-tok")
    );
}
