//! Claude Pro/Max subscription sign-in.
//!
//! The adapter owns the OAuth flow and the token file; this module exposes it to Settings and
//! ensures the newly available Anthropic gateway is applied to the engine without a restart.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State};

use crate::runtime::RuntimeState;

const LOGIN_FILE: &str = "claude-login.json";

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeUsageWindow {
    pub label: Option<String>,
    pub used_percent: f64,
    pub window_duration_mins: Option<i64>,
    /// Unix seconds.
    pub resets_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeUsage {
    pub windows: Vec<ClaudeUsageWindow>,
}

pub fn login_path(directory: &Path) -> PathBuf {
    directory.join(LOGIN_FILE)
}

pub fn login_path_for(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(login_path(&directory))
}

fn read_status_at(path: &Path) -> Result<ClaudeStatus, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ClaudeStatus { signed_in: false, email: None, plan: None });
        }
        Err(error) => return Err(format!("Read Claude login: {error}")),
    };
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|error| format!("Claude login file is malformed: {error}"))?;
    let access = value.get("access").and_then(Value::as_str).unwrap_or("");
    let refresh = value.get("refresh").and_then(Value::as_str).unwrap_or("");
    Ok(ClaudeStatus {
        signed_in: !access.is_empty() && !refresh.is_empty(),
        email: value.get("email").and_then(Value::as_str).map(str::to_owned),
        plan: value.get("plan").and_then(Value::as_str).map(str::to_owned),
    })
}

/// Whether a usable subscription token file exists. A malformed file is treated as signed out so
/// provider reconciliation never blocks the rest of the catalog on it.
pub fn signed_in(directory: &Path) -> bool {
    read_status_at(&login_path(directory)).is_ok_and(|status| status.signed_in)
}

fn status_from_value(value: &Value) -> ClaudeStatus {
    ClaudeStatus {
        signed_in: value.get("signedIn").and_then(Value::as_bool).unwrap_or(false),
        email: value.get("email").and_then(Value::as_str).map(str::to_owned),
        plan: value.get("plan").and_then(Value::as_str).map(str::to_owned),
    }
}

async fn apply_after_change(app: &AppHandle, client: &std::sync::Arc<alwith_api::RuntimeClient>) -> Result<(), String> {
    match crate::providers::apply_locked(app, client).await {
        Ok(()) => Ok(()),
        Err(error) if error == crate::providers::PROVIDERS_PENDING => {
            crate::providers::schedule_apply(app);
            Ok(())
        }
        Err(error) => Err(error),
    }
}

/// The bundled ACP adapter that carries Claude subscription traffic. Its version is part of the
/// core runtime story, like the Codex CLI version, so 关于 can show which adapter is running.
#[tauri3_specta::command]
pub async fn claude_adapter_version(app: AppHandle) -> Result<String, String> {
    let script = crate::antigravity::resource_root(&app)?.join("adapter").join("codex-acp-v2.mjs");
    let bun = crate::runtime::sidecar_path("bun")?;
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new(bun).arg("--no-install").arg(&script).arg("--version").kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| "Claude adapter version check timed out")?
    .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("Claude adapter version check failed: {}", output.status));
    }
    let stdout = String::from_utf8(output.stdout).map_err(|error| error.to_string())?;
    let text = stdout.trim();
    Ok(text.strip_prefix("@nyssance/codex-acp-v2 ").unwrap_or(text).to_owned())
}

/// Drop the app-owned login file. Saving an Anthropic API key is the other credential mode, so it
/// replaces the subscription instead of leaving two credentials whose precedence is invisible.
pub fn forget_for_app(app: &AppHandle) -> Result<(), String> {
    let path = login_path_for(app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Remove Claude login: {error}")),
    }
}

#[tauri3_specta::command]
pub async fn claude_status(app: AppHandle) -> Result<ClaudeStatus, String> {
    read_status_at(&login_path_for(&app)?)
}

#[tauri3_specta::command]
pub async fn claude_login(app: AppHandle, state: State<'_, RuntimeState>) -> Result<ClaudeStatus, String> {
    let client = state.current()?;
    let path = login_path_for(&app)?;
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory).map_err(|error| format!("Create Claude login directory: {error}"))?;
    }
    let result = client
        .acp_request("codex", "_codex/claude_login", json!({"login": path.to_string_lossy()}), None, None)
        .await
        .map_err(|error| error.to_string())?;
    let status = status_from_value(&result);
    // A subscription login replaces a previously saved Anthropic API key, matching the adapter's
    // one-credential model. Saving a key later removes this file in `providers_save`.
    if status.signed_in {
        crate::providers::clear_credential(&app, "anthropic").await?;
    }
    apply_after_change(&app, &client).await?;
    Ok(status)
}

#[tauri3_specta::command]
pub async fn claude_logout(app: AppHandle, state: State<'_, RuntimeState>) -> Result<ClaudeStatus, String> {
    let client = state.current()?;
    let path = login_path_for(&app)?;
    let result = client
        .acp_request("codex", "_codex/claude_logout", json!({"login": path.to_string_lossy()}), None, None)
        .await
        .map_err(|error| error.to_string())?;
    let status = status_from_value(&result);
    apply_after_change(&app, &client).await?;
    Ok(status)
}

#[tauri3_specta::command]
pub async fn claude_usage(app: AppHandle, state: State<'_, RuntimeState>) -> Result<ClaudeUsage, String> {
    let client = state.current()?;
    let path = login_path_for(&app)?;
    let result = client
        .acp_request("codex", "_codex/claude_usage", json!({"login": path.to_string_lossy()}), None, None)
        .await
        .map_err(|error| error.to_string())?;
    serde_json::from_value::<ClaudeUsage>(result).map_err(|error| format!("Claude usage response: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_absent_login_is_signed_out() {
        let directory = tempfile::tempdir().unwrap();
        let status = read_status_at(&login_path(directory.path())).unwrap();
        assert!(!status.signed_in);
        assert!(status.email.is_none());
    }

    #[test]
    fn a_tampered_login_does_not_block_the_provider_catalog() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(login_path(directory.path()), "not json").unwrap();
        assert!(read_status_at(&login_path(directory.path())).is_err());
        assert!(!signed_in(directory.path()));
    }

    #[test]
    fn a_complete_login_reports_the_account() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(
            login_path(directory.path()),
            serde_json::to_vec(&json!({
                "access": "access",
                "refresh": "refresh",
                "expires": 9_999_999_999_999i64,
                "email": "reader@example.com",
                "plan": "max"
            }))
            .unwrap(),
        )
        .unwrap();
        let status = read_status_at(&login_path(directory.path())).unwrap();
        assert!(status.signed_in);
        assert_eq!(status.email.as_deref(), Some("reader@example.com"));
        assert_eq!(status.plan.as_deref(), Some("max"));
        assert!(signed_in(directory.path()));
    }
}
