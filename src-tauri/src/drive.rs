//! Application policy around the shared Drive plugin.
//!
//! `alwith_drive::init` owns the service lifecycle (native library directory, event delivery,
//! ordered shutdown); this module only supplies the host's policy — directories, device name, URL
//! opener — and keeps the two behaviours the plugin cannot know about: the window whitelist for
//! filesystem lookups and the "hide windows, drain Drive, then exit" shutdown path.
use std::sync::Arc;

use serde::Serialize;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

#[path = "drive_paths.rs"]
mod paths;

/// Builds the Drive plugin with this application's policy.
///
/// The service opens during plugin setup, so a failure there is kept inside the plugin and
/// returned by every command instead of stopping the app from launching.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::DynRuntime> {
    alwith_drive::init(
        alwith_drive::Config::new(|app| {
            let home = app.path().home_dir().map_err(failed)?;
            let opener = app.clone();
            let service = alwith_drive::DriveService::new(alwith_drive::ServiceOptions {
                data_directory: app.path().app_data_dir().map_err(failed)?.join("drive"),
                ownership_directory: home.join(".alwith-drive").join("owners"),
                default_root: home.join("YUP Drive"),
                reserved_roots: vec![],
                device_name: "ALWith U⁺".into(),
                client_version: env!("CARGO_PKG_VERSION").into(),
                open_url: Arc::new(move |url| {
                    opener
                        .opener()
                        .open_url(url, None::<&str>)
                        .map_err(|error| alwith_drive::NativeError::new("failed", error))
                }),
            })?
            .with_existing_default_root()?;
            // Skills live in the Codex home so Drive mirrors them beside the user's own skills.
            let codex_home =
                std::env::var_os("CODEX_HOME").map(std::path::PathBuf::from).unwrap_or_else(|| home.join(".codex"));
            tauri::async_runtime::block_on(service.set_skills_directory(codex_home.join("skills")))?;
            Ok(service)
        })
        .development_directory(crate::native::development_directory())
        .event_windows(["main", "settings"]),
    )
}

/// A Tauri path error as a coded native error, matching what the plugin reports elsewhere.
fn failed(error: tauri::Error) -> alwith_drive::NativeError {
    alwith_drive::NativeError::new("failed", error)
}

#[tauri3_specta::command]
pub async fn drive_path_exists(
    window: tauri::WebviewWindow, state: tauri::State<'_, alwith_drive::Drive>, path: std::path::PathBuf,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Drive filesystem access is limited to the main window".into());
    }
    let snapshot = state.service().map_err(|error| error.to_string())?.snapshot().map_err(|error| error.to_string())?;
    let roots = snapshot
        .roots
        .iter()
        .filter(|root| !root.drive_path.is_empty())
        .map(|root| std::path::PathBuf::from(&root.local_path))
        .collect::<Vec<_>>();
    paths::exists(std::path::Path::new(&snapshot.local_root), &roots, &path)
}

pub fn prevent_exit(app: &tauri::AppHandle, code: Option<i32>) -> bool {
    // Window notifications can arrive before the plugin's setup has managed Drive at all; that is
    // "not started", not "still draining".
    let Some(drive) = app.try_state::<alwith_drive::Drive>() else {
        return false;
    };
    if drive.is_stopped() {
        return false;
    }
    if drive.begin_shutdown() {
        // macOS leaves native fullscreen with an animation. Hiding that window in the same tick
        // as set_fullscreen(false) strands its fullscreen Space as an empty black rectangle —
        // exactly the "Cmd+Q leaves a black screen" report. Keep fullscreen windows visible
        // until the process exits, so macOS tears the Space down together with the window.
        let fullscreen: Vec<String> = app
            .webview_windows()
            .into_iter()
            .filter(|(_, window)| window.is_fullscreen().unwrap_or(false))
            .map(|(label, _)| label)
            .collect();
        if !fullscreen.is_empty() {
            crate::window::mark_fullscreen_exit();
        }
        crate::window::leave_fullscreen_all(app);
        // Dirty-buffer approval precedes this irreversible shutdown phase. Hiding the remaining
        // windows keeps cleanup invisible without destroying webviews still draining IPC replies.
        for (label, window) in app.webview_windows() {
            if fullscreen.contains(&label) {
                continue;
            }
            if let Err(error) = window.hide() {
                log::error!("Cannot hide window {} during shutdown: {error}", label);
            }
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let started = std::time::Instant::now();
            log::info!("Stopping Drive before application exit");
            if let Some(drive) = app.try_state::<alwith_drive::Drive>() {
                // A wedged service must never keep the process (and its hidden windows) alive.
                match tokio::time::timeout(std::time::Duration::from_secs(5), drive.shutdown()).await {
                    Ok(Err(error)) => log::error!("Drive shutdown failed: {error}"),
                    Err(_) => log::error!("Drive shutdown timed out; exiting anyway"),
                    Ok(Ok(())) => {}
                }
            }
            log::info!("Drive shutdown completed in {:?}", started.elapsed());
            app.exit(code.unwrap_or(0));
        });
    }
    true
}

/// The local Drive index entry needed to build a web link without another network request.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DriveLocalWebTarget {
    pub sync_state: String,
    pub remote_file_id: Option<String>,
    pub web_base_url: String,
    /// `profile` when the configured address is usable; `fallback` when the built-in host was used.
    pub web_base_url_source: String,
}

const DEFAULT_WEB_BASE_URL: &str = "https://yup-knowledge-web.finture.id";

fn usable_web_base_url(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("");
    !host.is_empty()
        && !host.contains('@')
        && !host.contains(':')
        && (host == "yup-knowledge-web.finture.id" || host.ends_with(".finture.id"))
}

fn sqlite_json(db: &std::path::Path, sql: &str) -> Option<Vec<serde_json::Value>> {
    let output = std::process::Command::new("/usr/bin/sqlite3").arg("-json").arg(db).arg(sql).output().ok()?;
    output.status.success().then_some(())?;
    serde_json::from_slice(&output.stdout).ok()
}

fn query_local_drive_file(db: &std::path::Path, relative: &str) -> Option<(String, Option<String>)> {
    let escaped = relative.replace('\'', "''");
    let sql = format!("SELECT state, remote_file_id FROM files WHERE path = '{escaped}' LIMIT 1");
    let rows = sqlite_json(db, &sql)?;
    let row = rows.first()?;
    let state = row.get("state")?.as_str()?.to_string();
    let remote = match row.get("remote_file_id") {
        Some(serde_json::Value::String(value)) if !value.is_empty() => Some(value.clone()),
        Some(serde_json::Value::Number(value)) => Some(value.to_string()),
        _ => None,
    };
    Some((state, remote))
}

fn drive_relative_candidates(db: &std::path::Path, root: &str, path: &std::path::Path) -> Vec<String> {
    let mut candidates = Vec::new();
    if let Ok(relative) = path.strip_prefix(root) {
        candidates.push(relative.to_string_lossy().replace('\\', "/"));
    }
    for row in sqlite_json(db, "SELECT drive_path FROM roots").unwrap_or_default() {
        let Some(drive_path) = row.get("drive_path").and_then(|value| value.as_str()) else {
            continue;
        };
        let root_path = std::path::Path::new(root).join(drive_path);
        if let Ok(relative) = path.strip_prefix(&root_path) {
            let candidate = relative.to_string_lossy().replace('\\', "/");
            if !candidate.is_empty() && !candidates.contains(&candidate) {
                candidates.push(candidate);
            }
        }
    }
    candidates
}

/// Read the active Drive profile's SQLite index, without asking the Drive service or the network.
///
/// This deliberately reads the same local rows the sync engine writes. A synced file therefore
/// has a deterministic web link even when the knowledge server is slow, offline, or configured
/// with the wrong public base URL.
#[tauri3_specta::command]
pub async fn drive_local_web_target(
    app: tauri::AppHandle, path: String,
) -> Result<Option<DriveLocalWebTarget>, String> {
    let drive = app.path().app_data_dir().map_err(|error| error.to_string())?.join("drive");
    let profile: serde_json::Value = match std::fs::read(drive.join("profile.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let root = profile
        .get("local_root")
        .and_then(|value| value.as_str())
        .ok_or_else(|| "Drive local root is unavailable".to_string())?;
    let path = std::path::Path::new(&path);
    let relative = match path.strip_prefix(root) {
        Ok(value) => value.to_string_lossy().replace('\\', "/"),
        Err(_) => return Ok(None),
    };
    if relative.is_empty() {
        return Ok(None);
    }
    let mut profiles = std::fs::read_dir(drive.join("profiles"))
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let db = entry.path().join("index.sqlite3");
            let modified = std::fs::metadata(&db).ok()?.modified().ok()?;
            db.exists().then_some((modified, db))
        })
        .collect::<Vec<_>>();
    profiles.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    for (_, db) in profiles {
        let mut found = None;
        for candidate in drive_relative_candidates(&db, root, path) {
            if let Some(hit) = query_local_drive_file(&db, &candidate) {
                found = Some(hit);
                break;
            }
        }
        if let Some((sync_state, remote_file_id)) = found {
            let configured =
                profile.get("web_base_url").and_then(|value| value.as_str()).unwrap_or("").trim_end_matches('/');
            let (web_base_url, source) = if usable_web_base_url(configured) {
                (configured.to_string(), "profile".to_string())
            } else {
                (DEFAULT_WEB_BASE_URL.to_string(), "fallback".to_string())
            };
            return Ok(Some(DriveLocalWebTarget {
                sync_state,
                remote_file_id,
                web_base_url,
                web_base_url_source: source,
            }));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_base_accepts_only_production_https_hosts() {
        assert!(usable_web_base_url("https://yup-knowledge-web.finture.id"));
        assert!(usable_web_base_url("https://kb.finture.id/"));
        assert!(!usable_web_base_url("http://yup-knowledge-web.finture.id"));
        assert!(!usable_web_base_url("https://example.com"));
        assert!(!usable_web_base_url("https://user@yup-knowledge-web.finture.id"));
    }

    #[test]
    fn local_index_maps_a_file_under_a_drive_root_without_network() {
        let directory = tempfile::tempdir().unwrap();
        let db = directory.path().join("index.sqlite3");
        let status = std::process::Command::new("/usr/bin/sqlite3")
            .arg(&db)
            .arg(
                "CREATE TABLE roots (drive_path TEXT); \
                 INSERT INTO roots VALUES ('部门/Operation/资料库/02_用户经营'); \
                 CREATE TABLE files (path TEXT, state TEXT, remote_file_id TEXT); \
                 INSERT INTO files VALUES ('02_Leo/产品需求/2610_亲情卡相关/memory.md','synced','301760');",
            )
            .status()
            .unwrap();
        assert!(status.success());
        let root = "/Users/test/YUP";
        let path = std::path::Path::new(root)
            .join("部门/Operation/资料库/02_用户经营/02_Leo/产品需求/2610_亲情卡相关/memory.md");
        let candidates = drive_relative_candidates(&db, root, &path);
        assert!(candidates.contains(&"02_Leo/产品需求/2610_亲情卡相关/memory.md".to_string()));
        assert_eq!(
            query_local_drive_file(&db, "02_Leo/产品需求/2610_亲情卡相关/memory.md"),
            Some(("synced".to_string(), Some("301760".to_string())))
        );
    }
}
