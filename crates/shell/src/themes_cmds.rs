//! Native Tauri commands for VS Code Marketplace color-theme search and install.
//! Reads only `extension/package.json` and contributed `*.json` theme files;
//! never executes extension code.

use crate::ShellState;
use plobi_core::HostResult;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;

const GALLERY_QUERY_URL: &str =
    "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery";
const VSIX_ASSET_TYPE: &str = "Microsoft.VisualStudio.Services.VSIXPackage";
const MAX_VSIX_BYTES: usize = 40 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceSearchItem {
    pub extension_id: String,
    pub display_name: String,
    pub publisher: String,
    pub description: String,
    pub installs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceThemeFile {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui_theme: Option<String>,
    pub contents: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketplaceThemeResult {
    pub extension_id: String,
    pub display_name: String,
    pub themes: Vec<MarketplaceThemeFile>,
}

fn is_valid_extension_id(id: &str) -> bool {
    let mut parts = id.split('.');
    let Some(pub_name) = parts.next() else {
        return false;
    };
    let Some(ext_name) = parts.next() else {
        return false;
    };
    if parts.next().is_some() || pub_name.is_empty() || ext_name.is_empty() {
        return false;
    }
    let ok_char = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
    pub_name.chars().all(ok_char) && ext_name.chars().all(ok_char)
}

fn looks_like_icon_theme(ext: &Value) -> bool {
    if let Some(tags) = ext.get("tags").and_then(|v| v.as_array()) {
        for tag in tags {
            if let Some(t) = tag.as_str() {
                let lower = t.to_ascii_lowercase();
                if lower == "icon-theme" || lower == "product-icon-theme" {
                    return true;
                }
            }
        }
    }
    let name = ext
        .get("displayName")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let desc = ext
        .get("shortDescription")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let combined = format!("{name} {desc}").to_ascii_lowercase();
    combined.contains("icon theme")
        || combined.contains("file icon")
        || combined.contains("product icon")
        || combined.contains("icon pack")
        || combined.contains("fileicons")
}

fn theme_entry_name(theme_path: &str) -> String {
    let clean = theme_path
        .trim()
        .trim_start_matches("./")
        .trim_start_matches('/');
    format!("extension/{clean}")
}

fn unzip_entry(zip_path: &Path, entry_name: &str) -> HostResult<String> {
    let output = Command::new("unzip")
        .args(["-p", "--"])
        .arg(zip_path)
        .arg(entry_name)
        .output()
        .map_err(|e| format!("Failed to run unzip: {e}"))?;
    if !output.status.success() {
        return Err(format!("Entry not found in archive: {entry_name}"));
    }
    String::from_utf8(output.stdout).map_err(|e| format!("Theme file is not valid UTF-8: {e}"))
}

async fn query_gallery(client: &reqwest::Client, payload: Value) -> HostResult<Value> {
    let resp = client
        .post(GALLERY_QUERY_URL)
        .timeout(REQUEST_TIMEOUT)
        .header("Accept", "application/json;api-version=3.0-preview.1")
        .header("Content-Type", "application/json")
        .header("User-Agent", "Plobi-Desktop")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Marketplace request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Marketplace returned HTTP {}", resp.status()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("Invalid Marketplace JSON: {e}"))
}

#[tauri::command]
pub async fn plobi_themes_search_marketplace(
    state: State<'_, ShellState>,
    query: String,
) -> HostResult<Vec<MarketplaceSearchItem>> {
    let text = query.trim();
    let page_size = 20usize;
    let mut criteria = vec![
        json!({ "filterType": 8, "value": "Microsoft.VisualStudio.Code" }),
        json!({ "filterType": 5, "value": "Themes" }),
        json!({ "filterType": 12, "value": "4096" }),
    ];
    if !text.is_empty() {
        criteria.push(json!({ "filterType": 10, "value": text }));
    }
    let payload = json!({
        "filters": [{
            "criteria": criteria,
            "pageNumber": 1,
            "pageSize": 40,
            "sortBy": 4,
            "sortOrder": 0
        }],
        "flags": 772
    });
    let json_val = query_gallery(&state.http, payload).await?;
    let Some(extensions) = json_val
        .pointer("/results/0/extensions")
        .and_then(|v| v.as_array())
    else {
        return Ok(Vec::new());
    };
    let items = extensions
        .iter()
        .filter(|ext| !looks_like_icon_theme(ext))
        .take(page_size)
        .filter_map(|ext| {
            let ext_name = ext.get("extensionName").and_then(|v| v.as_str())?;
            let pub_name = ext
                .pointer("/publisher/publisherName")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let pub_display = ext
                .pointer("/publisher/displayName")
                .and_then(|v| v.as_str())
                .unwrap_or(pub_name);
            let display_name = ext
                .get("displayName")
                .and_then(|v| v.as_str())
                .unwrap_or(ext_name);
            let description = ext
                .get("shortDescription")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let installs = ext
                .get("statistics")
                .and_then(|v| v.as_array())
                .and_then(|stats| {
                    stats.iter().find(|s| {
                        s.get("statisticName").and_then(|n| n.as_str()) == Some("install")
                    })
                })
                .and_then(|s| s.get("value").and_then(|v| v.as_f64()))
                .map(|v| v.round().max(0.0) as u64)
                .unwrap_or(0);
            Some(MarketplaceSearchItem {
                extension_id: format!("{pub_name}.{ext_name}"),
                display_name: display_name.to_string(),
                publisher: pub_display.to_string(),
                description: description.to_string(),
                installs,
            })
        })
        .collect();
    Ok(items)
}

#[tauri::command]
pub async fn plobi_themes_fetch_marketplace(
    state: State<'_, ShellState>,
    id: String,
) -> HostResult<MarketplaceThemeResult> {
    let trimmed = id.trim();
    if !is_valid_extension_id(trimmed) {
        return Err("Expected a Marketplace id like \"publisher.extension\".".into());
    }
    let payload = json!({
        "filters": [{
            "criteria": [{ "filterType": 7, "value": trimmed }],
            "pageNumber": 1,
            "pageSize": 1
        }],
        "flags": 914
    });
    let json_val = query_gallery(&state.http, payload).await?;
    let extension = json_val
        .pointer("/results/0/extensions/0")
        .ok_or_else(|| format!("Extension \"{trimmed}\" was not found on the Marketplace."))?;
    let display_name = extension
        .get("displayName")
        .and_then(|v| v.as_str())
        .unwrap_or(trimmed)
        .to_string();
    let vsix_url = extension
        .pointer("/versions/0/files")
        .and_then(|v| v.as_array())
        .and_then(|files| {
            files
                .iter()
                .find(|f| f.get("assetType").and_then(|t| t.as_str()) == Some(VSIX_ASSET_TYPE))
        })
        .and_then(|f| f.get("source").and_then(|s| s.as_str()))
        .ok_or_else(|| format!("Could not find a downloadable package for \"{trimmed}\"."))?;

    let mut resp = state
        .http
        .get(vsix_url)
        .timeout(REQUEST_TIMEOUT)
        .header("User-Agent", "Plobi-Desktop")
        .send()
        .await
        .map_err(|e| format!("Failed to download theme package: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Theme download failed (HTTP {})", resp.status()));
    }
    // Check the declared length first, then stream with a hard cap: buffering the
    // whole body before checking would let an oversized package exhaust memory.
    if resp.content_length().unwrap_or(0) > MAX_VSIX_BYTES as u64 {
        return Err("Theme package exceeded the 40 MB size limit.".into());
    }
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len() + chunk.len() > MAX_VSIX_BYTES {
                    return Err("Theme package exceeded the 40 MB size limit.".into());
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => return Err(format!("Failed to read theme package: {e}")),
        }
    }
    if bytes.is_empty() {
        return Err("Theme package was empty.".into());
    }

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = std::env::temp_dir().join(format!("plobi-theme-{stamp}.vsix"));
    std::fs::write(&tmp_path, &bytes).map_err(|e| format!("Failed to write temp archive: {e}"))?;

    let extract_res = (|| -> HostResult<Vec<MarketplaceThemeFile>> {
        let pkg_text = unzip_entry(&tmp_path, "extension/package.json")?;
        let pkg: Value = serde_json::from_str(&pkg_text)
            .map_err(|e| format!("Invalid package.json in theme extension: {e}"))?;
        let fallback_label = pkg
            .get("displayName")
            .or_else(|| pkg.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("VS Code Theme");
        let Some(contributed) = pkg
            .pointer("/contributes/themes")
            .and_then(|v| v.as_array())
        else {
            return Ok(Vec::new());
        };
        let mut themes = Vec::new();
        for entry in contributed {
            let Some(path) = entry.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            let entry_name = theme_entry_name(path);
            let Ok(contents) = unzip_entry(&tmp_path, &entry_name) else {
                continue;
            };
            let label = entry
                .get("label")
                .or_else(|| entry.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or(fallback_label)
                .to_string();
            let ui_theme = entry
                .get("uiTheme")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            themes.push(MarketplaceThemeFile {
                label,
                ui_theme,
                contents,
            });
        }
        Ok(themes)
    })();

    let _ = std::fs::remove_file(&tmp_path);
    let themes = extract_res?;
    Ok(MarketplaceThemeResult {
        extension_id: trimmed.to_string(),
        display_name,
        themes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_marketplace_extension_ids() {
        assert!(is_valid_extension_id("dracula-theme.theme-dracula"));
        assert!(is_valid_extension_id("PKief.material_theme"));
        assert!(!is_valid_extension_id("../evil.pkg"));
        assert!(!is_valid_extension_id("no-dot"));
        assert!(!is_valid_extension_id("a.b.c"));
    }

    #[test]
    fn filters_icon_themes_and_normalizes_paths() {
        assert!(looks_like_icon_theme(&json!({ "tags": ["icon-theme"] })));
        assert!(looks_like_icon_theme(
            &json!({ "displayName": "Material Icon Theme" })
        ));
        assert!(!looks_like_icon_theme(
            &json!({ "displayName": "One Dark Pro", "tags": ["theme"] })
        ));
        assert_eq!(
            theme_entry_name("./themes/dark.json"),
            "extension/themes/dark.json"
        );
        assert_eq!(
            theme_entry_name("/themes/light.json"),
            "extension/themes/light.json"
        );
    }
}
