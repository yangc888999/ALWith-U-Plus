//! The macOS permission center behind Settings → 操作电脑.
//!
//! The center checks four TCC permissions and notifications. Automation is granted per target
//! application, so its row links to System Settings without reporting a global grant.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OperationPermissionStatus {
    pub id: String,
    pub granted: bool,
    /// `authorized`, `notDetermined`, `denied`, `restricted`, `notAuthorized`, `settingsOnly`, or `unavailable`.
    pub state: String,
}

#[cfg(target_os = "macos")]
const DIRECT_PERMISSIONS: [(&str, macos_privacy::Permission); 4] = [
    ("fullDiskAccess", macos_privacy::Permission::FullDiskAccess),
    ("screenRecording", macos_privacy::Permission::ScreenRecording),
    ("accessibility", macos_privacy::Permission::Accessibility),
    ("microphone", macos_privacy::Permission::Microphone),
];

#[cfg(target_os = "macos")]
fn permission_for(id: &str) -> Option<macos_privacy::Permission> {
    DIRECT_PERMISSIONS.into_iter().find_map(|(name, permission)| (name == id).then_some(permission))
}

#[cfg(target_os = "macos")]
fn state_of(status: macos_privacy::Status) -> (&'static str, bool) {
    use macos_privacy::{AuthorizationStatus, Status};
    match status {
        Status::Known(AuthorizationStatus::Authorized) => ("authorized", true),
        Status::Known(AuthorizationStatus::NotDetermined) => ("notDetermined", false),
        Status::Known(AuthorizationStatus::Denied) => ("denied", false),
        Status::Known(AuthorizationStatus::Restricted) => ("restricted", false),
        Status::Observed { authorized: true } => ("authorized", true),
        Status::Observed { authorized: false } => ("notAuthorized", false),
    }
}

#[cfg(target_os = "macos")]
fn permission_status(id: &str, state: &str) -> OperationPermissionStatus {
    OperationPermissionStatus { id: id.into(), granted: state == "authorized", state: state.into() }
}

#[cfg(target_os = "macos")]
async fn notification_status() -> OperationPermissionStatus {
    use objc2_user_notifications::{UNAuthorizationStatus as Status, UNNotificationSettings, UNUserNotificationCenter};
    use std::{ptr::NonNull, sync::Mutex, time::Duration};

    if objc2_foundation::NSBundle::mainBundle().bundleIdentifier().is_none() {
        return permission_status("notifications", "unavailable");
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    {
        let sender = Mutex::new(Some(sender));
        let callback = block2::RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            let state = match unsafe { settings.as_ref() }.authorizationStatus() {
                Status::Authorized | Status::Provisional | Status::Ephemeral => "authorized",
                Status::Denied => "denied",
                Status::NotDetermined => "notDetermined",
                _ => "unavailable",
            };
            if let Some(sender) = sender.lock().ok().and_then(|mut guard| guard.take()) {
                let _ = sender.send(state);
            }
        });
        UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&callback);
    }
    let state = tokio::time::timeout(Duration::from_secs(3), receiver).await.ok().and_then(Result::ok);
    permission_status("notifications", state.unwrap_or("unavailable"))
}

#[tauri3_specta::command]
pub async fn permissions_center_status() -> Vec<OperationPermissionStatus> {
    #[cfg(not(target_os = "macos"))]
    return Vec::new();
    #[cfg(target_os = "macos")]
    {
        let mut statuses = tauri::async_runtime::spawn_blocking(|| {
            DIRECT_PERMISSIONS
                .into_iter()
                .map(|(id, permission)| {
                    let (state, granted) = state_of(macos_privacy::status(permission));
                    OperationPermissionStatus { id: id.into(), granted, state: state.into() }
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        statuses.push(permission_status("automation", "settingsOnly"));
        statuses.push(notification_status().await);
        statuses
    }
}

#[tauri3_specta::command]
pub async fn permissions_center_request(permission: String) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    return Err("当前平台没有 macOS 隐私授权接口".to_string());
    #[cfg(target_os = "macos")]
    {
        let parsed = permission_for(&permission).ok_or_else(|| format!("未知权限：{permission}"))?;
        tauri::async_runtime::spawn_blocking(move || {
            if parsed == macos_privacy::Permission::FullDiskAccess {
                return macos_privacy::open_settings(parsed).map_err(|error| error.to_string());
            }
            macos_privacy::prompt(parsed).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

#[tauri3_specta::command]
pub async fn permissions_center_open_settings(permission: String) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    return Err("当前平台没有 macOS 隐私授权接口".to_string());
    #[cfg(target_os = "macos")]
    {
        let parsed = permission_for(&permission).ok_or_else(|| format!("未知权限：{permission}"))?;
        tauri::async_runtime::spawn_blocking(move || {
            macos_privacy::open_settings(parsed).map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

/// Opens the two retained panes that are not handled by the TCC permission crate.
#[cfg(any(target_os = "macos", test))]
fn allowed_settings_url(url: &str) -> bool {
    matches!(
        url,
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
            | "x-apple.systempreferences:com.apple.preference.notifications"
    )
}

#[tauri3_specta::command]
pub async fn permissions_center_open_url(url: String) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    return Err("当前平台没有 macOS 系统设置深链".to_string());
    #[cfg(target_os = "macos")]
    {
        if !allowed_settings_url(&url) {
            return Err("不支持的系统设置地址".to_string());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let status =
                std::process::Command::new("/usr/bin/open").arg(&url).status().map_err(|error| error.to_string())?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("打开系统设置失败（退出码 {}）", status.code().unwrap_or(-1)))
            }
        })
        .await
        .map_err(|error| error.to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "macos")]
    fn only_retained_tcc_permissions_are_checked_or_requested() {
        assert_eq!(
            DIRECT_PERMISSIONS.map(|(id, _)| id),
            ["fullDiskAccess", "screenRecording", "accessibility", "microphone"]
        );
        for id in ["camera", "filesAndFolders", "inputMonitoring", "location"] {
            assert!(permission_for(id).is_none());
        }
    }

    #[test]
    fn only_automation_and_notifications_deep_links_are_allowed() {
        assert!(allowed_settings_url("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"));
        assert!(!allowed_settings_url(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices"
        ));
        assert!(!allowed_settings_url("https://example.com"));
        assert!(!allowed_settings_url("file:///Applications"));
        assert!(allowed_settings_url("x-apple.systempreferences:com.apple.preference.notifications"));
    }
}
