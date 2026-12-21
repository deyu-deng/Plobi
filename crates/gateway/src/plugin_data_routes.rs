use crate::http_util::{
    bad_request, internal_error, not_found, parse_json, read_json_or_default, save_json_atomic,
};
use crate::routes::{percent_decode_segment, GatewayState};
use crate::settings_routes::plobi_home_for_state;
use hyper::{Method, StatusCode};
use plobi_plugin::is_safe_plugin_name;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Validates a collection name or item ID segment so it cannot escape its plugin directory.
pub(crate) fn is_safe_data_segment(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 128 || s == "." || s == ".." || s.contains("..") {
        return false;
    }
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Canonical per-plugin data file path under `<plobi_home>/plugins-data/<plugin>/<collection>.json`.
pub(crate) fn plugin_collection_path(
    state: &GatewayState,
    plugin_id: &str,
    collection: &str,
) -> PathBuf {
    plobi_home_for_state(state)
        .join("plugins-data")
        .join(plugin_id)
        .join(format!("{collection}.json"))
}

/// Reads from the plugin's canonical data file, falling back to `legacy_path` if the new file
/// does not exist yet (zero data loss during plugin decoupling migrations).
pub(crate) fn read_plugin_collection_or_legacy<T: DeserializeOwned + Default>(
    state: &GatewayState,
    plugin_id: &str,
    collection: &str,
    legacy_path: &Path,
) -> T {
    let canonical = plugin_collection_path(state, plugin_id, collection);
    if canonical.is_file() {
        read_json_or_default(&canonical)
    } else if legacy_path.is_file() {
        read_json_or_default(legacy_path)
    } else {
        T::default()
    }
}

/// Parsed `/api/plugins/:id/data/:collection[/:item_id]` path segments.
struct PluginDataRoute {
    plugin_id: String,
    collection: String,
    item_id: Option<String>,
}

fn parse_plugin_data_route(path: &str) -> Option<PluginDataRoute> {
    let rest = path.strip_prefix("/api/plugins/")?;
    let mut parts = rest.split('/');
    let raw_plugin = parts.next()?;
    if parts.next()? != "data" {
        return None;
    }
    let raw_collection = parts.next()?;
    let raw_item = parts.next();
    if parts.next().is_some() {
        return None;
    }
    let plugin_id = percent_decode_segment(raw_plugin);
    let collection = percent_decode_segment(raw_collection);
    if !is_safe_plugin_name(&plugin_id) || !is_safe_data_segment(&collection) {
        return None;
    }
    let item_id = match raw_item {
        Some(seg) if !seg.is_empty() => {
            let decoded = percent_decode_segment(seg);
            if !is_safe_data_segment(&decoded) {
                return None;
            }
            Some(decoded)
        }
        Some(_) => return None,
        None => None,
    };
    Some(PluginDataRoute {
        plugin_id,
        collection,
        item_id,
    })
}

fn item_matches_id(val: &Value, target: &str) -> bool {
    val.get("id").and_then(Value::as_str) == Some(target)
}

/// Handles generic plugin storage routes:
/// - `GET    /api/plugins/:id/data/:collection`
/// - `PUT    /api/plugins/:id/data/:collection`
/// - `POST   /api/plugins/:id/data/:collection`
/// - `GET    /api/plugins/:id/data/:collection/:item_id`
/// - `PATCH  /api/plugins/:id/data/:collection/:item_id`
/// - `DELETE /api/plugins/:id/data/:collection/:item_id`
pub fn dispatch_plugin_data_route(
    method: &Method,
    path: &str,
    body: &[u8],
    state: &GatewayState,
) -> Option<(StatusCode, Value)> {
    if !path.starts_with("/api/plugins/") || !path.contains("/data/") {
        return None;
    }
    let Some(route) = parse_plugin_data_route(path) else {
        return Some(bad_request("invalid plugin data route segments"));
    };
    let file_path = plugin_collection_path(state, &route.plugin_id, &route.collection);

    match (method, route.item_id.as_deref()) {
        (&Method::GET, None) => {
            let data: Value = if file_path.is_file() {
                read_json_or_default(&file_path)
            } else {
                json!([])
            };
            Some((StatusCode::OK, data))
        }
        (&Method::PUT, None) => {
            let value: Value = match parse_json(body, "plugin data") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            match save_json_atomic(&file_path, &value) {
                Ok(()) => Some((StatusCode::OK, value)),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::POST, None) => {
            let mut item: Value = match parse_json(body, "plugin data item") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some(obj) = item.as_object_mut() else {
                return Some(bad_request("expected JSON object for plugin data item"));
            };
            let mut items: Vec<Value> = if file_path.is_file() {
                read_json_or_default(&file_path)
            } else {
                Vec::new()
            };
            let now = now_secs();
            let id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("{}-{now}-{}", route.collection, items.len() + 1));
            if !is_safe_data_segment(&id) {
                return Some(bad_request("invalid item id"));
            }
            obj.insert("id".to_string(), Value::String(id.clone()));
            obj.entry("created_at".to_string())
                .or_insert_with(|| Value::String(now.to_string()));
            obj.insert("updated_at".to_string(), Value::String(now.to_string()));
            items.retain(|existing| !item_matches_id(existing, &id));
            items.push(item.clone());
            match save_json_atomic(&file_path, &items) {
                Ok(()) => Some((StatusCode::CREATED, item)),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::GET, Some(item_id)) => {
            let items: Vec<Value> = read_json_or_default(&file_path);
            match items.into_iter().find(|it| item_matches_id(it, item_id)) {
                Some(found) => Some((StatusCode::OK, found)),
                None => Some(not_found(format!(
                    "item '{item_id}' not found in '{}/{}'",
                    route.plugin_id, route.collection
                ))),
            }
        }
        (&Method::PATCH, Some(item_id)) => {
            let patch: Value = match parse_json(body, "plugin data patch") {
                Ok(v) => v,
                Err(resp) => return Some(resp),
            };
            let Some(patch_obj) = patch.as_object() else {
                return Some(bad_request("expected JSON object for patch"));
            };
            let mut items: Vec<Value> = read_json_or_default(&file_path);
            let Some(existing) = items.iter_mut().find(|it| item_matches_id(it, item_id)) else {
                return Some(not_found(format!(
                    "item '{item_id}' not found in '{}/{}'",
                    route.plugin_id, route.collection
                )));
            };
            let Some(target_obj) = existing.as_object_mut() else {
                return Some(internal_error("stored item is not a JSON object"));
            };
            for (k, v) in patch_obj {
                if k == "id" {
                    continue;
                }
                target_obj.insert(k.clone(), v.clone());
            }
            target_obj.insert("updated_at".to_string(), Value::String(now_secs().to_string()));
            let updated = existing.clone();
            match save_json_atomic(&file_path, &items) {
                Ok(()) => Some((StatusCode::OK, updated)),
                Err(err) => Some(internal_error(err)),
            }
        }
        (&Method::DELETE, Some(item_id)) => {
            let mut items: Vec<Value> = read_json_or_default(&file_path);
            let before = items.len();
            items.retain(|it| !item_matches_id(it, item_id));
            if items.len() == before {
                return Some(not_found(format!(
                    "item '{item_id}' not found in '{}/{}'",
                    route.plugin_id, route.collection
                )));
            }
            match save_json_atomic(&file_path, &items) {
                Ok(()) => Some((
                    StatusCode::OK,
                    json!({ "ok": true, "deleted": item_id }),
                )),
                Err(err) => Some(internal_error(err)),
            }
        }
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

    fn test_state(tag: &str) -> (GatewayState, PathBuf) {
        let tmp =
            std::env::temp_dir().join(format!("plobi-plugin-data-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let db = Arc::new(SessionDb::open_in_memory().unwrap());
        let state = GatewayState::new(
            db,
            Arc::new(ToolRegistry::new()),
            Arc::new(Mutex::new(CronScheduler::new())),
        )
        .with_plobi_home(tmp.clone());
        (state, tmp)
    }

    #[test]
    fn plugin_data_crud_and_traversal_guards_work() {
        let (state, tmp) = test_state("crud");

        // Reject traversal segments
        let (st, _) = dispatch_plugin_data_route(
            &Method::GET,
            "/api/plugins/agenda/data/..%2Fsecrets",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Empty collection defaults to []
        let (st, initial) = dispatch_plugin_data_route(
            &Method::GET,
            "/api/plugins/agenda/data/items",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(initial, json!([]));

        // Create item
        let body = serde_json::to_vec(&json!({
            "id": "i1",
            "title": "Submit lab report",
            "notes": "PDF format"
        }))
        .unwrap();
        let (st, created) = dispatch_plugin_data_route(
            &Method::POST,
            "/api/plugins/agenda/data/items",
            &body,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::CREATED);
        assert_eq!(created["id"], "i1");
        assert_eq!(created["title"], "Submit lab report");

        // Read single item
        let (st, fetched) = dispatch_plugin_data_route(
            &Method::GET,
            "/api/plugins/agenda/data/items/i1",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(fetched["notes"], "PDF format");

        // Patch item (including explicit null)
        let patch = serde_json::to_vec(&json!({
            "notes": null,
            "done": true
        }))
        .unwrap();
        let (st, patched) = dispatch_plugin_data_route(
            &Method::PATCH,
            "/api/plugins/agenda/data/items/i1",
            &patch,
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(patched["notes"], Value::Null);
        assert_eq!(patched["done"], true);

        // Delete item
        let (st, _) = dispatch_plugin_data_route(
            &Method::DELETE,
            "/api/plugins/agenda/data/items/i1",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::OK);

        let (st, _) = dispatch_plugin_data_route(
            &Method::GET,
            "/api/plugins/agenda/data/items/i1",
            &[],
            &state,
        )
        .unwrap();
        assert_eq!(st, StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
