use crate::http_util::{
    bad_request, internal_error, not_found, parse_json, read_json_or_default, save_json_atomic,
};
use crate::plugin_routes::sha256_hex;
use crate::routes::GatewayState;
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const DEFAULT_PAIRING_TTL_SECS: u64 = 300;
const MAX_FAILED_CLAIM_ATTEMPTS: u32 = 5;
const PAIRING_LOCKOUT_SECS: u64 = 300;
pub(crate) const PEER_DEVICE_SCOPES: &[&str] = &["agent_config", "chat_history", "memory_summary"];
const PEER_SCHEMA_VERSION: u32 = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandsetDeviceRecord {
    #[serde(alias = "device_id")]
    device_id: String,
    #[serde(default)]
    name: String,
    #[serde(default, alias = "paired_at")]
    paired_at: u64,
    #[serde(default, alias = "last_seen_at")]
    last_seen_at: u64,
    #[serde(default, alias = "token_fingerprint")]
    token_fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingPairingCode {
    code_hash: String,
    expires_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandsetPairingStore {
    #[serde(default)]
    devices: Vec<HandsetDeviceRecord>,
    #[serde(default)]
    pending_code: Option<PendingPairingCode>,
    #[serde(default)]
    failed_attempts: u32,
    #[serde(default)]
    pairing_locked_until: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PeerDeviceRecord {
    pub device_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default = "default_peer_schema")]
    pub schema: u32,
    #[serde(default)]
    pub paired_at: u64,
    #[serde(default)]
    pub last_seen_at: u64,
    #[serde(default)]
    pub token_fingerprint: String,
    #[serde(default)]
    pub scopes: BTreeMap<String, bool>,
    #[serde(default)]
    pub paired: bool,
}

fn default_ssh_port() -> u16 {
    22
}

fn default_peer_schema() -> u32 {
    PEER_SCHEMA_VERSION
}

fn default_ttl_secs() -> u64 {
    DEFAULT_PAIRING_TTL_SECS
}

fn default_scopes_map() -> BTreeMap<String, bool> {
    PEER_DEVICE_SCOPES
        .iter()
        .map(|s| ((*s).to_string(), false))
        .collect()
}

fn normalize_peer_scopes(scopes: &mut BTreeMap<String, bool>, paired: bool) {
    let mut normalized = default_scopes_map();
    if paired {
        for (k, v) in scopes.iter() {
            if normalized.contains_key(k) {
                normalized.insert(k.clone(), *v);
            }
        }
    }
    *scopes = normalized;
}

#[derive(Deserialize)]
struct StartPairingPayload {
    #[serde(default = "default_ttl_secs", alias = "ttlSeconds")]
    ttl_secs: u64,
}

#[derive(Deserialize)]
struct ClaimPairingPayload {
    code: String,
    #[serde(default, alias = "deviceId")]
    device_id: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct RevokePairingPayload {
    #[serde(alias = "deviceId")]
    device_id: String,
}

#[derive(Deserialize)]
struct PeerPairPayload {
    device_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    platform: String,
    #[serde(default)]
    host: String,
    #[serde(default = "default_ssh_port")]
    port: u16,
    #[serde(default)]
    user: String,
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    token: String,
}

#[derive(Deserialize)]
struct PeerScopesPayload {
    device_id: String,
    #[serde(default)]
    scopes: BTreeMap<String, bool>,
}

#[derive(Deserialize)]
struct PeerSyncPayload {
    device_id: String,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_random_bytes<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            if f.read_exact(&mut buf).is_ok() {
                return buf;
            }
        }
    }
    // Fallback mixing wall clock + pid + pointer entropy (non-unix or sandbox without /dev/urandom).
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seed = format!(
        "{nanos}:{}:{:p}",
        std::process::id(),
        &buf as *const [u8; N]
    );
    let digest = sha256_hex(seed.as_bytes());
    let hex_bytes = digest.as_bytes();
    for i in 0..N {
        let hi = hex_nibble(hex_bytes[(i * 2) % hex_bytes.len()]);
        let lo = hex_nibble(hex_bytes[(i * 2 + 1) % hex_bytes.len()]);
        buf[i] = (hi << 4) | lo;
    }
    buf
}

fn hex_nibble(b: u8) -> u8 {
    match b {
        b'0'..=b'9' => b - b'0',
        b'a'..=b'f' => b - b'a' + 10,
        b'A'..=b'F' => b - b'A' + 10,
        _ => 0,
    }
}

fn generate_six_digit_code() -> String {
    let bytes = read_random_bytes::<4>();
    let n = u32::from_be_bytes(bytes) % 1_000_000;
    format!("{n:06}")
}

fn generate_pairing_token() -> String {
    let bytes = read_random_bytes::<32>();
    let mut out = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn token_fingerprint(raw_token: &str) -> String {
    let hex = sha256_hex(raw_token.as_bytes());
    format!("sha256:{}", &hex[..16])
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn pairing_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("pairing")
        .join("devices.json")
}

fn peers_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("pairing")
        .join("peers.json")
}

fn onboarding_profile_path(state: &GatewayState) -> PathBuf {
    plobi_home_for_state(state)
        .join("onboarding")
        .join("profile.json")
}

fn load_handset_store(state: &GatewayState) -> HandsetPairingStore {
    let path = pairing_path(state);
    let raw: Value = read_json_or_default(&path);
    if let Some(arr) = raw.as_array() {
        // Legacy flat list migration: preserve entries with camelCase shape.
        let devices = arr
            .iter()
            .filter_map(|v| {
                let id = v
                    .get("deviceId")
                    .or_else(|| v.get("device_id"))
                    .and_then(Value::as_str)?
                    .trim();
                if id.is_empty() {
                    return None;
                }
                let name = v
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(id)
                    .to_string();
                let paired_at = v
                    .get("pairedAt")
                    .or_else(|| v.get("paired_at"))
                    .or_else(|| v.get("created_at"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let last_seen_at = v
                    .get("lastSeenAt")
                    .or_else(|| v.get("last_seen_at"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let token_fingerprint = v
                    .get("tokenFingerprint")
                    .or_else(|| v.get("token_fingerprint"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(HandsetDeviceRecord {
                    device_id: id.to_string(),
                    name,
                    paired_at,
                    last_seen_at,
                    token_fingerprint,
                })
            })
            .collect();
        return HandsetPairingStore {
            devices,
            ..Default::default()
        };
    }
    serde_json::from_value(raw).unwrap_or_default()
}

fn load_peers(state: &GatewayState) -> Vec<PeerDeviceRecord> {
    let mut peers: Vec<PeerDeviceRecord> = read_json_or_default(&peers_path(state));
    for p in &mut peers {
        p.paired = !p.token_fingerprint.is_empty();
        normalize_peer_scopes(&mut p.scopes, p.paired);
    }
    peers
}

pub(crate) fn peer_devices_list_json(state: &GatewayState) -> Value {
    let devices = load_peers(state);
    json!({
        "devices": devices,
        "scopes": PEER_DEVICE_SCOPES,
    })
}

pub(crate) fn peer_devices_pair(
    state: &GatewayState,
    params: &Value,
) -> Result<Value, (StatusCode, Value)> {
    let payload: PeerPairPayload =
        serde_json::from_value(params.clone()).map_err(|e| bad_request(e.to_string()))?;
    let device_id = payload.device_id.trim();
    if device_id.is_empty() {
        return Err(bad_request("device_id must not be empty"));
    }

    let now = now_secs();
    let incoming_token = payload.token.trim();
    let (minted_token, fp) = if incoming_token.is_empty() {
        let tok = generate_pairing_token();
        let fp = token_fingerprint(&tok);
        (Some(tok), fp)
    } else {
        (None, token_fingerprint(incoming_token))
    };

    let path = peers_path(state);
    let mut peers = load_peers(state);
    let entry = if let Some(existing) = peers.iter_mut().find(|d| d.device_id == device_id) {
        if !payload.name.trim().is_empty() {
            existing.name = payload.name.trim().to_string();
        }
        if !payload.platform.trim().is_empty() {
            existing.platform = payload.platform.trim().to_string();
        }
        if !payload.host.trim().is_empty() {
            existing.host = payload.host.trim().to_string();
        }
        if payload.port > 0 {
            existing.port = payload.port;
        }
        if !payload.user.trim().is_empty() {
            existing.user = payload.user.trim().to_string();
        }
        if !payload.app_version.trim().is_empty() {
            existing.app_version = payload.app_version.trim().to_string();
        }
        existing.paired_at = now;
        existing.last_seen_at = now;
        existing.token_fingerprint = fp;
        existing.paired = true;
        normalize_peer_scopes(&mut existing.scopes, true);
        existing.clone()
    } else {
        let mut scopes = default_scopes_map();
        normalize_peer_scopes(&mut scopes, true);
        let new_peer = PeerDeviceRecord {
            device_id: device_id.to_string(),
            name: if payload.name.trim().is_empty() {
                device_id.to_string()
            } else {
                payload.name.trim().to_string()
            },
            platform: payload.platform.trim().to_string(),
            host: payload.host.trim().to_string(),
            port: if payload.port == 0 { 22 } else { payload.port },
            user: payload.user.trim().to_string(),
            app_version: if payload.app_version.trim().is_empty() {
                env!("CARGO_PKG_VERSION").to_string()
            } else {
                payload.app_version.trim().to_string()
            },
            schema: PEER_SCHEMA_VERSION,
            paired_at: now,
            last_seen_at: now,
            token_fingerprint: fp,
            scopes,
            paired: true,
        };
        peers.push(new_peer.clone());
        new_peer
    };

    save_json_atomic(&path, &peers).map_err(internal_error)?;
    let mut resp = json!({
        "ok": true,
        "device": entry,
    });
    if let Some(tok) = minted_token {
        resp["pairing_token"] = Value::String(tok);
    }
    Ok(resp)
}

pub(crate) fn peer_devices_set_scopes(
    state: &GatewayState,
    params: &Value,
) -> Result<Value, (StatusCode, Value)> {
    let payload: PeerScopesPayload =
        serde_json::from_value(params.clone()).map_err(|e| bad_request(e.to_string()))?;
    let device_id = payload.device_id.trim();
    if device_id.is_empty() {
        return Err(bad_request("device_id must not be empty"));
    }

    let path = peers_path(state);
    let mut peers = load_peers(state);
    let Some(peer) = peers.iter_mut().find(|d| d.device_id == device_id) else {
        return Err(not_found(format!("unknown peer device '{device_id}'")));
    };
    if !peer.paired {
        return Err(bad_request(format!(
            "peer device '{device_id}' must be paired before changing scopes"
        )));
    }
    for (k, v) in payload.scopes {
        if !PEER_DEVICE_SCOPES.contains(&k.as_str()) {
            return Err(bad_request(format!("unsupported sync scope '{k}'")));
        }
        peer.scopes.insert(k, v);
    }
    normalize_peer_scopes(&mut peer.scopes, true);
    let updated = peer.clone();
    save_json_atomic(&path, &peers).map_err(internal_error)?;
    Ok(json!({
        "ok": true,
        "device": updated,
        "scopes": PEER_DEVICE_SCOPES,
    }))
}

pub(crate) fn peer_devices_sync(
    state: &GatewayState,
    params: &Value,
) -> Result<Value, (StatusCode, Value)> {
    let payload: PeerSyncPayload =
        serde_json::from_value(params.clone()).map_err(|e| bad_request(e.to_string()))?;
    let device_id = payload.device_id.trim();
    if device_id.is_empty() {
        return Err(bad_request("device_id must not be empty"));
    }

    let path = peers_path(state);
    let mut peers = load_peers(state);
    let Some(peer) = peers.iter_mut().find(|d| d.device_id == device_id) else {
        return Err(not_found(format!("unknown peer device '{device_id}'")));
    };
    if !peer.paired {
        return Err(bad_request(format!(
            "peer device '{device_id}' is not paired yet"
        )));
    }
    let now = now_secs();
    peer.last_seen_at = now;
    let agreed_scopes: Vec<String> = PEER_DEVICE_SCOPES
        .iter()
        .filter(|s| peer.scopes.get(**s).copied().unwrap_or(false))
        .map(|s| (*s).to_string())
        .collect();
    let updated = peer.clone();
    save_json_atomic(&path, &peers).map_err(internal_error)?;
    Ok(json!({
        "ok": true,
        "_ok": true,
        "peer": updated,
        "scopes": agreed_scopes,
        "synced_at": now,
    }))
}

/// Handles `/api/pairing/*`, `/api/devices*`, `/api/onboarding/profile`, and `/api/gateway/restart`.
pub fn dispatch_system_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    match (method, path) {
        (&Method::GET, "/api/pairing/devices") => {
            let store = load_handset_store(state);
            let now = now_secs();
            let code_expires_at = store
                .pending_code
                .as_ref()
                .filter(|p| p.expires_at > now)
                .map(|p| p.expires_at)
                .unwrap_or(0);
            let devices: Vec<Value> = store
                .devices
                .into_iter()
                .map(|d| {
                    json!({
                        "deviceId": d.device_id,
                        "name": d.name,
                        "pairedAt": d.paired_at,
                        "lastSeenAt": d.last_seen_at,
                    })
                })
                .collect();
            Some((
                StatusCode::OK,
                json!({
                    "devices": devices,
                    "codeExpiresAt": code_expires_at,
                    "pairingLockedUntil": if store.pairing_locked_until > now {
                        store.pairing_locked_until
                    } else {
                        0
                    },
                }),
            ))
        }
        (&Method::POST, "/api/pairing/device/start") => {
            let payload: StartPairingPayload = if body.is_empty() {
                StartPairingPayload {
                    ttl_secs: DEFAULT_PAIRING_TTL_SECS,
                }
            } else {
                match parse_json(body, "pairing start") {
                    Ok(p) => p,
                    Err(resp) => return Some(resp),
                }
            };
            let now = now_secs();
            let p_path = pairing_path(state);
            let mut store = load_handset_store(state);
            if store.pairing_locked_until > now {
                return Some((
                    StatusCode::TOO_MANY_REQUESTS,
                    json!({
                        "error": "Pairing is temporarily locked due to too many failed attempts",
                        "pairingLockedUntil": store.pairing_locked_until,
                    }),
                ));
            }
            let ttl_seconds = payload.ttl_secs.clamp(30, 900);
            let expires_at = now + ttl_seconds;
            let code = generate_six_digit_code();
            store.pending_code = Some(PendingPairingCode {
                code_hash: sha256_hex(code.as_bytes()),
                expires_at,
            });
            match save_json_atomic(&p_path, &store) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "code": code,
                        "expiresAt": expires_at,
                        "ttlSeconds": ttl_seconds,
                    }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, "/api/pairing/device/claim") => {
            let payload: ClaimPairingPayload = match parse_json(body, "pairing claim") {
                Ok(p) => p,
                Err(resp) => return Some(resp),
            };
            let code = payload.code.trim();
            if code.is_empty() {
                return Some(bad_request("code must not be empty"));
            }
            let now = now_secs();
            let p_path = pairing_path(state);
            let mut store = load_handset_store(state);
            if store.pairing_locked_until > now {
                return Some((
                    StatusCode::TOO_MANY_REQUESTS,
                    json!({
                        "error": "Pairing is temporarily locked due to too many failed attempts",
                        "pairingLockedUntil": store.pairing_locked_until,
                    }),
                ));
            }
            let Some(pending) = store.pending_code.clone() else {
                return Some(bad_request("no active pairing code"));
            };
            if pending.expires_at <= now {
                store.pending_code = None;
                let _ = save_json_atomic(&p_path, &store);
                return Some(bad_request("pairing code expired"));
            }
            let provided_hash = sha256_hex(code.as_bytes());
            if !constant_time_eq(&provided_hash, &pending.code_hash) {
                store.failed_attempts = store.failed_attempts.saturating_add(1);
                if store.failed_attempts >= MAX_FAILED_CLAIM_ATTEMPTS {
                    store.pairing_locked_until = now + PAIRING_LOCKOUT_SECS;
                    store.failed_attempts = 0;
                    store.pending_code = None;
                }
                let _ = save_json_atomic(&p_path, &store);
                return Some((
                    StatusCode::UNAUTHORIZED,
                    json!({
                        "error": "invalid pairing code",
                        "pairingLockedUntil": if store.pairing_locked_until > now {
                            store.pairing_locked_until
                        } else {
                            0
                        },
                    }),
                ));
            }

            // Valid single-use code: clear code & lockout counter, issue one-time bearer token.
            store.pending_code = None;
            store.failed_attempts = 0;
            store.pairing_locked_until = 0;
            let raw_token = generate_pairing_token();
            let fp = token_fingerprint(&raw_token);
            let device_id = if payload.device_id.trim().is_empty() {
                format!(
                    "handset-{}",
                    &sha256_hex(format!("{now}:{raw_token}").as_bytes())[..12]
                )
            } else {
                payload.device_id.trim().to_string()
            };
            let name = if payload.name.trim().is_empty() {
                device_id.clone()
            } else {
                payload.name.trim().to_string()
            };
            let record = HandsetDeviceRecord {
                device_id: device_id.clone(),
                name: name.clone(),
                paired_at: now,
                last_seen_at: now,
                token_fingerprint: fp,
            };
            store.devices.retain(|d| d.device_id != device_id);
            store.devices.push(record);

            match save_json_atomic(&p_path, &store) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "token": raw_token,
                        "device": {
                            "deviceId": device_id,
                            "name": name,
                            "pairedAt": now,
                            "lastSeenAt": now,
                        },
                    }),
                )),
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
                return Some(bad_request("deviceId must not be empty"));
            }
            let p_path = pairing_path(state);
            let mut store = load_handset_store(state);
            let before = store.devices.len();
            store.devices.retain(|d| d.device_id != target);
            let revoked = store.devices.len() < before;
            match save_json_atomic(&p_path, &store) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({ "ok": true, "revoked": revoked, "deviceId": target }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, "/api/devices") => Some((StatusCode::OK, peer_devices_list_json(state))),
        (&Method::POST, "/api/devices/pair") => {
            let params: Value = match parse_json(body, "devices pair") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            match peer_devices_pair(state, &params) {
                Ok(val) => Some((StatusCode::OK, val)),
                Err(resp) => Some(resp),
            }
        }
        (&Method::POST, "/api/devices/scopes") => {
            let params: Value = match parse_json(body, "devices set_scopes") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            match peer_devices_set_scopes(state, &params) {
                Ok(val) => Some((StatusCode::OK, val)),
                Err(resp) => Some(resp),
            }
        }
        (&Method::POST, "/api/devices/sync") => {
            let params: Value = match parse_json(body, "devices sync") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            match peer_devices_sync(state, &params) {
                Ok(val) => Some((StatusCode::OK, val)),
                Err(resp) => Some(resp),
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

    fn test_state(tag: &str) -> (PathBuf, GatewayState) {
        let tmp = std::env::temp_dir().join(format!("plobi-sys-gw-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = GatewayState::new(
            Arc::new(SessionDb::open_in_memory().unwrap()),
            Arc::new(ToolRegistry::with_builtins()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        (tmp, state)
    }

    #[test]
    fn handset_pairing_code_claim_lockout_and_revoke_lifecycle() {
        let (tmp, state) = test_state("handset");

        // Start 6-digit single-use pairing code
        let (st, sresp) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/start", b"{}", &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        let code = sresp["code"].as_str().unwrap().to_string();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(sresp["ttlSeconds"], 300);

        // Wrong attempt rejected
        let wrong = serde_json::to_vec(&json!({ "code": "000000" })).unwrap();
        let (st, _) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/claim", &wrong, &state)
                .unwrap();
        if code != "000000" {
            assert_eq!(st, StatusCode::UNAUTHORIZED);
        }

        // Valid claim mints one-time token and stores only SHA-256 fingerprint
        let claim = serde_json::to_vec(&json!({
            "code": code,
            "deviceId": "matepad-1",
            "name": "MatePad Pro"
        }))
        .unwrap();
        let (st, cresp) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/claim", &claim, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cresp["device"]["deviceId"], "matepad-1");
        let issued_token = cresp["token"].as_str().unwrap().to_string();
        assert_eq!(issued_token.len(), 64);

        let disk_raw = std::fs::read_to_string(pairing_path(&state)).unwrap();
        assert!(
            !disk_raw.contains(&issued_token),
            "plaintext token must never persist"
        );
        assert!(disk_raw.contains("sha256:"));

        // Reusing single-use code fails
        let (st, _) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/claim", &claim, &state)
                .unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // List shows paired device in camelCase matching desktop UI
        let (st, list) =
            dispatch_system_route(&Method::GET, "/api/pairing/devices", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(list["devices"].as_array().unwrap().len(), 1);
        assert_eq!(list["devices"][0]["deviceId"], "matepad-1");
        assert_eq!(list["codeExpiresAt"], 0);

        // Revoke removes device
        let rev = serde_json::to_vec(&json!({ "deviceId": "matepad-1" })).unwrap();
        let (st, rresp) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/revoke", &rev, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rresp["revoked"], true);

        // Lockout after 5 consecutive wrong codes
        let (_, sresp2) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/start", b"{}", &state)
                .unwrap();
        let real_code = sresp2["code"].as_str().unwrap();
        let bad_code = if real_code == "111111" {
            "222222"
        } else {
            "111111"
        };
        let bad_body = serde_json::to_vec(&json!({ "code": bad_code })).unwrap();
        let mut last_resp = json!({});
        for _ in 0..MAX_FAILED_CLAIM_ATTEMPTS {
            let (st, resp) = dispatch_system_route(
                &Method::POST,
                "/api/pairing/device/claim",
                &bad_body,
                &state,
            )
            .unwrap();
            assert_eq!(st, StatusCode::UNAUTHORIZED);
            last_resp = resp;
        }
        assert!(last_resp["pairingLockedUntil"].as_u64().unwrap() > 0);
        let (st, _) =
            dispatch_system_route(&Method::POST, "/api/pairing/device/start", b"{}", &state)
                .unwrap();
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn peer_devices_bidirectional_pair_scopes_and_sync() {
        let (tmp, state) = test_state("peers");

        // 1. Mint token when pairing without incoming token
        let mint_body = serde_json::to_vec(&json!({
            "device_id": "studio",
            "name": "Mac Studio",
            "platform": "darwin",
            "host": "10.0.0.9",
            "port": 22,
            "user": "ciel"
        }))
        .unwrap();
        let (st, mresp) =
            dispatch_system_route(&Method::POST, "/api/devices/pair", &mint_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(mresp["device"]["paired"], true);
        let minted = mresp["pairing_token"].as_str().unwrap().to_string();
        assert_eq!(minted.len(), 64);
        assert!(mresp["device"]["token_fingerprint"]
            .as_str()
            .unwrap()
            .starts_with("sha256:"));

        let peers_raw = std::fs::read_to_string(peers_path(&state)).unwrap();
        assert!(
            !peers_raw.contains(&minted),
            "peer token plaintext must not persist"
        );

        // 2. Claim peer token (no pairing_token echoed back)
        let claim_body = serde_json::to_vec(&json!({
            "device_id": "win-rig",
            "name": "Windows PC",
            "platform": "win32",
            "host": "10.0.0.12",
            "token": "tok-from-peer-12345"
        }))
        .unwrap();
        let (st, cresp) =
            dispatch_system_route(&Method::POST, "/api/devices/pair", &claim_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert!(cresp.get("pairing_token").is_none());
        assert_eq!(cresp["device"]["paired"], true);

        // 3. Toggle scopes
        let scopes_body = serde_json::to_vec(&json!({
            "device_id": "studio",
            "scopes": { "agent_config": true, "memory_summary": true }
        }))
        .unwrap();
        let (st, scresp) =
            dispatch_system_route(&Method::POST, "/api/devices/scopes", &scopes_body, &state)
                .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(scresp["device"]["scopes"]["agent_config"], true);
        assert_eq!(scresp["device"]["scopes"]["chat_history"], false);
        assert_eq!(scresp["device"]["scopes"]["memory_summary"], true);

        // 4. Sync updates last_seen_at and reports agreed scopes
        let sync_body = serde_json::to_vec(&json!({ "device_id": "studio" })).unwrap();
        let (st, syresp) =
            dispatch_system_route(&Method::POST, "/api/devices/sync", &sync_body, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(syresp["_ok"], true);
        assert_eq!(syresp["scopes"], json!(["agent_config", "memory_summary"]));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn onboarding_and_restart_routes_persist_cleanly() {
        let (tmp, state) = test_state("onboard");

        let prof = serde_json::to_vec(&json!({ "name": "Ciel", "language": "zh-CN" })).unwrap();
        let (st, _) =
            dispatch_system_route(&Method::PUT, "/api/onboarding/profile", &prof, &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        let (st, got) =
            dispatch_system_route(&Method::GET, "/api/onboarding/profile", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(got["profile"]["name"], "Ciel");

        let (st, rst) =
            dispatch_system_route(&Method::POST, "/api/gateway/restart", &[], &state).unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(rst["restart_requested"], true);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
