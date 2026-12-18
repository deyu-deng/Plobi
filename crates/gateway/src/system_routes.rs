use crate::http_util::{bad_request, internal_error, parse_json, read_json_or_default, save_json_atomic};
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PairedDevice {
    device_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    status: String,
    created_at: u64,
    expires_at: Option<u64>,
}

#[derive(Deserialize)]
struct StartPairingPayload {
    device_id: String,
    #[serde(default)]
    name: String,
    #[serde(default = "default_ttl_secs")]
    ttl_secs: u64,
}

fn default_ttl_secs() -> u64 {
    300
}

#[derive(Deserialize)]
struct RevokePairingPayload {
    device_id: String,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn pairing_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state).join("pairing").join("devices.json")
}

fn onboarding_profile_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("onboarding")
        .join("profile.json")
}

/// Handles `/api/pairing/*`, `/api/onboarding/profile`, and `/api/gateway/restart`.
pub fn dispatch_system_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/pairing/devices") => {
            let devices: Vec<PairedDevice> = read_json_or_default(&pairing_path(state));
            Some((StatusCode::OK, json!({ "devices": devices })))
        }
        (&Method::POST, "/api/pairing/device/start") => {
            let payload: StartPairingPayload = match parse_json(body, "pairing start") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let device_id = payload.device_id.trim();
            if device_id.is_empty() {
                return Some(bad_request("device_id must not be empty"));
            }
            let p_path = pairing_path(state);
            let mut devices: Vec<PairedDevice> = read_json_or_default(&p_path);
            let now = now_secs();
            let entry = PairedDevice {
                device_id: device_id.to_string(),
                name: if payload.name.trim().is_empty() {
                    device_id.to_string()
                } else {
                    payload.name.trim().to_string()
                },
                status: "pending".to_string(),
                created_at: now,
                expires_at: Some(now + payload.ttl_secs.max(30)),
            };
            devices.retain(|d| d.device_id != device_id);
            devices.push(entry.clone());
            match save_json_atomic(&p_path, &devices) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "device": entry }))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, "/api/pairing/device/revoke") => {
            let payload: RevokePairingPayload = match parse_json(body, "pairing revoke") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let target = payload.device_id.trim();
            if target.is_empty() {
                return Some(bad_request("device_id must not be empty"));
            }
            let p_path = pairing_path(state);
            let mut devices: Vec<PairedDevice> = read_json_or_default(&p_path);
            let before = devices.len();
            devices.retain(|d| d.device_id != target);
            let revoked = devices.len() < before;
            match save_json_atomic(&p_path, &devices) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({ "ok": true, "revoked": revoked, "device_id": target }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/onboarding/profile") => {
            let mut profile: Value = read_json_or_default(&onboarding_profile_path(state));
            if !profile.is_object() {
                profile = json!({});
            }
            Some((StatusCode::OK, json!({ "profile": profile })))
        }
        (&Method::PUT, "/api/onboarding/profile") | (&Method::POST, "/api/onboarding/profile") => {
            let val: Value = match parse_json(body, "onboarding profile") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            if !val.is_object() {
                return Some(bad_request("profile must be a JSON object"));
            }
            let path = onboarding_profile_path(state);
            match save_json_atomic(&path, &val) {
                Ok(()) => Some((StatusCode::OK, json!({ "ok": true, "profile": val }))),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, "/api/gateway/restart") => Some((
            StatusCode::OK,
            json!({ "ok": true, "restart_requested": true }),
        )),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plobi_cron::CronScheduler;
    use plobi_state::SessionDb;
    use plobi_tools::ToolRegistry;
    use std::sync::{Arc, Mutex};

    #[test]
    fn pairing_onboarding_and_restart_routes_persist_cleanly() {
        let tmp = std::env::temp_dir().join(format!("plobi-sys-gw-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());

        // Pairing start -> list -> revoke
        let start = serde_json::to_vec(&json!({ "device_id": "iphone-1", "name": "Ciel iPhone" }))
            .unwrap();
        let (st, sresp) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/start", &start, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sresp["device"]["status"], "pending");

        let (st, list) =
            dispatch_system_route(&Method::GET, "/api/pairing/devices", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list["devices"].as_array().unwrap().len(), 1);

        let rev = serde_json::to_vec(&json!({ "device_id": "iphone-1" })).unwrap();
        let (st, rresp) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/revoke", &rev, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rresp["revoked"], true);

        // Onboarding profile roundtrip
        let prof = serde_json::to_vec(&json!({ "name": "Ciel", "language": "zh-CN" })).unwrap();
        let (st, _) =
            dispatch_system_route(&Method::PUT, "/api/onboarding/profile", &prof, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, got) =
            dispatch_system_route(&Method::GET, "/api/onboarding/profile", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(got["profile"]["name"], "Ciel");

        // Gateway restart ack
        let (st, rst) =
            dispatch_system_route(&Method::POST, "/api/gateway/restart", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rst["restart_requested"], true);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
