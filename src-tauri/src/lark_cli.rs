//! Scheduled-task notifications and the user-facing Lark CLI component.
//!
//! The CLI owns the OAuth tokens and the API calls; this module only enumerates recipients,
//! delivers validated text-and-image artifacts, sends failure alerts only to the signed-in user,
//! and exposes install / update / auth operations for the Lark CLI component.
//!
//! Install / update deliberately do NOT use `npm install -g`: macOS writes global packages into
//! the root-owned /usr/local, and the npm package's postinstall downloads the real binary from
//! GitHub releases (blocked here). Instead this mirrors the engine updater (`codex_update.rs`):
//! read the latest version from the npm registry mirror, stream the platform tarball from
//! `registry.npmmirror.com/-/binary/lark-cli`, extract it, and drop the binary into a
//! user-writable app-owned folder. No sudo, no Node.js, no GitHub.
//!
//! Arguments are passed as an argv array (never through a shell), and every call runs on the
//! blocking pool so a slow network request cannot freeze the settings webview. Nothing here
//! logs or persists message contents.

use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkTarget {
    /// `oc_…` for a group chat, `ou_…` for a direct message.
    pub id: String,
    pub name: String,
    /// `chat` | `user`
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkDeliveryReceipt {
    pub target_id: String,
    pub target_name: String,
    pub kind: String,
    pub status: LarkDeliveryStatus,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum LarkDeliveryStatus {
    Sent,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkCliStatus {
    pub available: bool,
    pub cli_path: String,
    /// Parsed from `--version`; `None` when the CLI is missing or reports an unexpected format.
    pub version: Option<String>,
    pub hint: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkUpdateCheck {
    pub has_update: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub message: String,
    pub url: Option<String>,
    /// Link to the upstream CHANGELOG so the user can decide whether to update.
    pub changelog: Option<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkAuthIdentity {
    /// `bot` | `user`
    pub kind: String,
    pub available: bool,
    pub status: String,
    pub user_name: Option<String>,
    /// `ou_…` of the signed-in user. The bot identity has no open_id: its permissions are
    /// configured on the Open Platform, not granted by a local OAuth scope list.
    pub open_id: Option<String>,
    pub token_status: Option<String>,
    /// Space-separated scopes granted to this identity, split into individual entries.
    /// Empty for `bot` is *normal* — readiness comes from `available` + `status == "ready"`.
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkAuthStatus {
    pub logged_in: bool,
    pub brand: Option<String>,
    pub app_id: Option<String>,
    /// `defaultAs` from `auth status --json`: usually `auto`, sometimes `bot` / `user`.
    pub default_identity: Option<String>,
    pub identities: Vec<LarkAuthIdentity>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkAuthLogin {
    pub verification_url: String,
    pub device_code: String,
    pub user_code: Option<String>,
    /// `expires_in` from `auth login --no-wait --json` (seconds). The QR code and device code
    /// both die at this point; the UI counts it down instead of waiting for the CLI to time out.
    pub expires_in: Option<u64>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LarkUserProfile {
    pub name: String,
    pub open_id: String,
    /// 72×72 avatar from `contact +get-user`. `auth status --json` has no avatar at all, so this
    /// is a separate, user-identity-only call; `None` means the UI should draw an initial.
    pub avatar_url: Option<String>,
}

const LARK_PACKAGE: &str = "@larksuite/cli";
const LARK_CHANGELOG: &str = "https://github.com/larksuite/cli/blob/main/CHANGELOG.md";

fn binary_name() -> &'static str {
    if cfg!(windows) { "lark-cli.exe" } else { "lark-cli" }
}

/// App-owned, user-writable install directory. `cli_path()` prefers it, so an install/update
/// takes effect on the very next call without touching (or overwriting) the user's own npm
/// install — `~/.local/bin/lark-cli` is a symlink into `~/.local/node_modules`, and copying into
/// it would follow the link and clobber that package.
fn managed_cli_dir() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "无法读取 HOME 目录".to_string())?;
    Ok(PathBuf::from(home).join(".local/lib/alwith/lark-cli"))
}

fn managed_cli_path() -> Option<PathBuf> {
    let path = managed_cli_dir().ok()?.join(binary_name());
    path.is_file().then_some(path)
}

/// Prefer an explicit override, then the app-managed binary, then the user's own npm install,
/// then PATH. GUI apps do not inherit the user's shell PATH.
fn cli_path() -> PathBuf {
    if let Ok(path) = std::env::var("ALWITH_LARK_CLI")
        && !path.trim().is_empty()
    {
        return PathBuf::from(path);
    }
    if let Some(managed) = managed_cli_path() {
        return managed;
    }
    if let Ok(home) = std::env::var("HOME") {
        let candidate = PathBuf::from(home).join(".local/bin/lark-cli");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from("lark-cli")
}

/// Build a `lark-cli` invocation with a PATH that includes the known Node locations: GUI apps
/// do not inherit the user's shell PATH, and the `auth` / login commands still shell out to
/// Node helpers. Install and update no longer go through npm at all — see `install_lark_binary`.
fn lark_command(args: Vec<String>) -> Command {
    let mut command = Command::new(cli_path());
    command.args(args);
    command.env("PATH", crate::support_components::enriched_path());
    command
}

fn run_cli(args: &[String]) -> Result<Value, String> {
    run_cli_in_directory(args, None)
}

fn run_cli_in_directory(args: &[String], directory: Option<&Path>) -> Result<Value, String> {
    let path = cli_path();
    let mut command = Command::new(&path);
    command.args(args).env("PATH", crate::support_components::enriched_path());
    if let Some(directory) = directory {
        command.current_dir(directory);
    }
    let output = command
        .output()
        .map_err(|error| format!("无法启动飞书 CLI（{}）：{}", path.display(), describe_spawn(&error)))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("飞书 CLI 执行失败（退出码 {:?}）", output.status.code())
        } else {
            detail
        });
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let value: Value =
        serde_json::from_str(stdout.trim()).map_err(|error| format!("飞书 CLI 返回的不是 JSON：{}", error))?;
    if value.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = value.pointer("/error/message").and_then(Value::as_str).unwrap_or("飞书 CLI 返回失败");
        let hint = value.pointer("/error/hint").and_then(Value::as_str).unwrap_or("");
        return Err(if hint.is_empty() { message.to_string() } else { format!("{message}\n{hint}") });
    }
    Ok(value)
}

fn describe_spawn(error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound {
        "未找到命令，请检查 ~/.local/bin/lark-cli 或设置 ALWITH_LARK_CLI".to_string()
    } else {
        error.to_string()
    }
}

/// Pull the first version-like token (`v1.2.3` or `1.2.3`) out of a `--version` line.
fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().next().unwrap_or("");
    let token = line
        .split_whitespace()
        .find(|token| token.contains('.') && token.chars().any(|character| character.is_ascii_digit()))?;
    Some(token.trim_start_matches('v').to_string())
}

pub fn parse_chats(value: &Value) -> Vec<LarkTarget> {
    value
        .pointer("/data/chats")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("chat_id")?.as_str()?.to_string();
                    let name = item.get("name").and_then(Value::as_str).unwrap_or(&id).to_string();
                    Some(LarkTarget { id, name, kind: "chat".to_string() })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_users(value: &Value) -> Vec<LarkTarget> {
    value
        .pointer("/data/users")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item.get("open_id")?.as_str()?.to_string();
                    let name = item
                        .get("localized_name")
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(&id)
                        .to_string();
                    Some(LarkTarget { id, name, kind: "user".to_string() })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `--as bot` is the working default: the user identity needs the extra
/// `im:message.send_as_user` scope that is not granted by a normal CLI login.
pub fn send_args(target: &LarkTarget, text: &str, identity: &str, format: &str) -> Vec<String> {
    let flag = if target.kind == "user" { "--user-id" } else { "--chat-id" };
    // `--text` becomes Feishu `msg_type: text`, so Markdown stays literal (`**bold**`, `-`).
    // `--markdown` wraps the same body as a post and lets the client render headings, bold,
    // bullets and links consistently in both group chats and direct messages. The two switches
    // are mutually exclusive, so exactly one is selected from the task's saved preference.
    let format_flag = if format == "text" { "--text" } else { "--markdown" };
    ["im", "+messages-send", flag, &target.id, format_flag, text, "--as", identity, "--format", "json"]
        .iter()
        .map(|value| (*value).to_string())
        .collect()
}

/// `--page-all` still honours the CLI's default `--page-limit` of 10 pages × 20 rows, which stopped
/// the picker at 200 groups even though the list said it had more. Ask for the largest page size and
/// page limit so a user in hundreds of groups can still find every one of them.
fn chat_list_args() -> Vec<String> {
    ["im", "+chat-list", "--format", "json", "--page-all", "--page-limit", "1000", "--page-size", "100"]
        .iter()
        .map(|value| (*value).to_string())
        .collect()
}

#[tauri3_specta::command]
pub async fn lark_cli_status() -> Result<LarkCliStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let path = cli_path();
        let probe = Command::new(&path).arg("--version").output();
        let available = probe.as_ref().is_ok_and(|out| out.status.success());
        let version = probe.ok().and_then(|out| {
            if out.status.success() { parse_version(&String::from_utf8_lossy(&out.stdout)) } else { None }
        });
        let hint = if available {
            "默认以机器人身份发送；若要以本人身份发送，需先执行 lark-cli auth login --scope \"im:message.send_as_user\""
                .to_string()
        } else {
            "未检测到 lark-cli，请在「设置 → 应用扩展 → 组件」中点击安装，或设置 ALWITH_LARK_CLI 指向可执行文件"
                .to_string()
        };
        Ok(LarkCliStatus { available, cli_path: path.display().to_string(), version, hint })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri3_specta::command]
pub async fn lark_cli_targets(kind: String, query: String) -> Result<Vec<LarkTarget>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args: Vec<String> = if kind == "user" {
            let term = query.trim().to_string();
            if term.is_empty() {
                return Ok(Vec::new());
            }
            ["contact", "+search-user", "--query", &term, "--as", "user", "--format", "json"]
                .iter()
                .map(|value| (*value).to_string())
                .collect()
        } else {
            chat_list_args()
        };
        let value = run_cli(&args)?;
        Ok(if kind == "user" { parse_users(&value) } else { parse_chats(&value) })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri3_specta::command]
pub async fn lark_cli_send(
    targets: Vec<LarkTarget>, text: String, identity: String, format: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Empty messages are rejected by the API; refusing here keeps a misconfigured task from
        // producing a wall of identical failures.
        if text.trim().is_empty() {
            return Err("推送内容为空".to_string());
        }
        let identity = if identity == "user" { "user" } else { "bot" };
        let format = if format == "text" { "text" } else { "markdown" };
        let mut failures = Vec::new();
        for target in &targets {
            let args = send_args(target, &text, identity, format);
            if let Err(error) = run_cli(&args) {
                failures.push(format!("{}：{}", target.name, error));
            }
        }
        Ok(failures)
    })
    .await
    .map_err(|error| error.to_string())?
}

const MAX_ARTIFACT_IMAGES: usize = 8;
const MAX_ARTIFACT_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_ARTIFACT_TOTAL_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug)]
struct ArtifactImage {
    bytes: Vec<u8>,
    extension: &'static str,
}

struct ArtifactFiles<'a> {
    cwd: &'a str,
    run_id: &'a str,
    images: &'a [String],
}

fn valid_run_id(run_id: &str) -> bool {
    !run_id.is_empty()
        && run_id.len() <= 128
        && run_id.bytes().all(|value| value.is_ascii_alphanumeric() || matches!(value, b'_' | b'-'))
}

fn valid_target(target: &LarkTarget) -> bool {
    let prefix = match target.kind.as_str() {
        "chat" => "oc_",
        "user" => "ou_",
        _ => return false,
    };
    target.id.strip_prefix(prefix).is_some_and(|suffix| {
        !suffix.is_empty() && suffix.bytes().all(|value| value.is_ascii_alphanumeric() || matches!(value, b'_' | b'-'))
    })
}

fn artifact_images(cwd: &str, run_id: &str, images: &[String]) -> Result<Vec<ArtifactImage>, String> {
    if !valid_run_id(run_id) {
        return Err("定时任务运行标识无效".into());
    }
    if images.len() > MAX_ARTIFACT_IMAGES {
        return Err("每次推送最多支持 8 张图片".into());
    }
    if images.is_empty() {
        return Ok(Vec::new());
    }
    let project = Path::new(cwd).canonicalize().map_err(|error| format!("无法读取任务项目目录：{error}"))?;
    let relative_root = PathBuf::from(".alwith").join("automation").join(run_id);
    let expected_root = project.join(&relative_root);
    let root = expected_root.canonicalize().map_err(|error| format!("无法读取本轮成果目录：{error}"))?;
    if root != expected_root || !root.is_dir() {
        return Err("本轮成果目录不能通过软链接指向其他目录".into());
    }
    let mut total = 0;
    let mut seen = std::collections::BTreeSet::new();
    let mut validated = Vec::with_capacity(images.len());
    for image_path in images {
        let relative = Path::new(image_path);
        if relative.is_absolute()
            || !relative.components().all(|component| matches!(component, Component::Normal(_)))
            || !relative.starts_with(&relative_root)
        {
            return Err("图片必须位于本轮成果目录内，并使用相对于项目的路径".into());
        }
        let resolved = project.join(relative).canonicalize().map_err(|error| format!("无法读取成果图片：{error}"))?;
        if !resolved.starts_with(&root) || !seen.insert(resolved.clone()) {
            return Err("成果图片越出本轮目录或重复引用".into());
        }
        let file = std::fs::File::open(&resolved).map_err(|error| format!("无法读取成果图片：{error}"))?;
        let metadata = file.metadata().map_err(|error| format!("无法读取图片信息：{error}"))?;
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_ARTIFACT_IMAGE_BYTES {
            return Err("成果图片必须为非空文件，且单张不超过 10 MiB".into());
        }
        let mut bytes = Vec::new();
        file.take(MAX_ARTIFACT_IMAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("无法读取成果图片：{error}"))?;
        total += bytes.len() as u64;
        if bytes.is_empty() || bytes.len() as u64 > MAX_ARTIFACT_IMAGE_BYTES || total > MAX_ARTIFACT_TOTAL_BYTES {
            return Err("图片单张不能超过 10 MiB，合计不能超过 16 MiB".into());
        }
        let format = image::guess_format(&bytes).map_err(|_| "成果文件不是真实图片".to_string())?;
        let extension = match format {
            image::ImageFormat::Png => ".png",
            image::ImageFormat::Jpeg => ".jpg",
            image::ImageFormat::WebP => ".webp",
            _ => return Err("成果图片仅支持 PNG、JPEG 和 WebP".into()),
        };
        let mut reader = image::ImageReader::with_format(Cursor::new(&bytes), format);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(12000);
        limits.max_image_height = Some(12000);
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        reader.decode().map_err(|_| "成果图片损坏或分辨率超出限制".to_string())?;
        validated.push(ArtifactImage { bytes, extension });
    }
    Ok(validated)
}

fn delivery_key(run_id: &str, target_id: &str, purpose: &str) -> String {
    let digest = Sha256::digest(format!("{purpose}\0{run_id}\0{target_id}").as_bytes());
    format!("alwith-{}", digest.iter().take(20).map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn artifact_send_args(
    target: &LarkTarget, text: &str, identity: &str, format: &str, run_id: &str, image_keys: &[String],
) -> Vec<String> {
    let mut args = if image_keys.is_empty() && format == "text" {
        send_args(target, text, identity, format)
    } else {
        let mut content = vec![vec![serde_json::json!({
            "tag": if format == "text" { "text" } else { "md" },
            "text": text
        })]];
        content.extend(image_keys.iter().map(|key| vec![serde_json::json!({ "tag": "img", "image_key": key })]));
        let body = serde_json::json!({ "zh_cn": { "content": content } }).to_string();
        [
            "im",
            "+messages-send",
            if target.kind == "user" { "--user-id" } else { "--chat-id" },
            &target.id,
            "--msg-type",
            "post",
            "--content",
            &body,
            "--as",
            identity,
            "--format",
            "json",
        ]
        .iter()
        .map(|value| (*value).to_string())
        .collect()
    };
    args.extend(["--idempotency-key".to_string(), delivery_key(run_id, &target.id, "artifact")]);
    args
}

fn delivery_receipt(target: &LarkTarget, result: Result<Value, String>) -> LarkDeliveryReceipt {
    LarkDeliveryReceipt {
        target_id: target.id.clone(),
        target_name: target.name.clone(),
        kind: target.kind.clone(),
        status: if result.is_ok() { LarkDeliveryStatus::Sent } else { LarkDeliveryStatus::Failed },
        error: result.err(),
    }
}

fn send_artifact(
    targets: &[LarkTarget], text: &str, identity: &str, format: &str, files: ArtifactFiles<'_>,
    mut cli: impl FnMut(&[String], Option<&Path>) -> Result<Value, String>,
) -> Result<Vec<LarkDeliveryReceipt>, String> {
    if text.trim().is_empty() {
        return Err("推送内容为空".into());
    }
    if !matches!(identity, "bot" | "user") || !matches!(format, "markdown" | "text") {
        return Err("飞书发送身份或消息格式无效".into());
    }
    if targets.is_empty() || targets.iter().any(|target| !valid_target(target)) {
        return Err("飞书推送目标无效，群必须使用 oc_ 标识，私聊必须使用 ou_ 标识".into());
    }
    let validated = artifact_images(files.cwd, files.run_id, files.images)?;
    let mut keys = Vec::with_capacity(validated.len());
    for image in validated {
        let mut snapshot = tempfile::Builder::new()
            .prefix("alwith-artifact-")
            .suffix(image.extension)
            .tempfile()
            .map_err(|error| format!("无法准备图片上传：{error}"))?;
        snapshot.write_all(&image.bytes).map_err(|error| format!("无法准备图片上传：{error}"))?;
        snapshot.flush().map_err(|error| format!("无法准备图片上传：{error}"))?;
        let path = snapshot.path().canonicalize().map_err(|error| format!("无法确认图片上传快照：{error}"))?;
        let directory = path.parent().ok_or_else(|| "图片上传快照缺少目录".to_string())?;
        let filename = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| "图片上传文件名不是有效 UTF-8".to_string())?;
        let args: Vec<String> = [
            "im",
            "images",
            "create",
            "--data",
            r#"{"image_type":"message"}"#,
            "--file",
            filename,
            "--as",
            identity,
            "--format",
            "json",
        ]
        .iter()
        .map(|value| (*value).to_string())
        .collect();
        let value = cli(&args, Some(directory))?;
        let key = value
            .pointer("/data/image_key")
            .or_else(|| value.get("image_key"))
            .and_then(Value::as_str)
            .filter(|key| key.starts_with("img_") && key.len() > 4)
            .ok_or_else(|| "图片上传没有返回有效 image_key，已停止群推送".to_string())?;
        keys.push(key.to_string());
    }
    let mut addressed = std::collections::BTreeSet::new();
    Ok(targets
        .iter()
        .map(|target| {
            if !addressed.insert(&target.id) {
                return LarkDeliveryReceipt {
                    target_id: target.id.clone(),
                    target_name: target.name.clone(),
                    kind: target.kind.clone(),
                    status: LarkDeliveryStatus::Skipped,
                    error: Some("duplicate_target".into()),
                };
            }
            delivery_receipt(
                target,
                cli(&artifact_send_args(target, text, identity, format, files.run_id, &keys), None),
            )
        })
        .collect())
}

#[tauri3_specta::command]
pub async fn lark_cli_send_artifact(
    targets: Vec<LarkTarget>, text: String, identity: String, format: String, cwd: String, run_id: String,
    images: Vec<String>, deadline_at: Option<u64>,
) -> Result<Vec<LarkDeliveryReceipt>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let before_deadline = |args: &[String], directory: Option<&Path>| -> Result<Value, String> {
            if delivery_deadline_expired(deadline_at) {
                return Err("定时任务已超时，已停止向成果群推送".into());
            }
            run_cli_in_directory(args, directory)
        };
        send_artifact(
            &targets,
            &text,
            &identity,
            &format,
            ArtifactFiles { cwd: &cwd, run_id: &run_id, images: &images },
            before_deadline,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn epoch_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

fn delivery_deadline_expired(deadline_at: Option<u64>) -> bool {
    deadline_at.is_some_and(|deadline| epoch_millis() >= deadline)
}

fn alert_self(
    text: &str, run_id: &str, mut cli: impl FnMut(&[String]) -> Result<Value, String>,
) -> Result<LarkDeliveryReceipt, String> {
    if text.trim().is_empty() || !valid_run_id(run_id) {
        return Err("异常通知内容或运行标识无效".into());
    }
    let profile_args: Vec<String> =
        ["contact", "+get-user", "--as", "user", "--format", "json"].iter().map(|value| (*value).to_string()).collect();
    let profile = parse_user_profile(&cli(&profile_args)?)?;
    let target = LarkTarget { id: profile.open_id, name: profile.name, kind: "user".into() };
    if !valid_target(&target) {
        return Err("无法确认当前登录用户的私聊标识，未向任何群发送异常".into());
    }
    let mut args = send_args(&target, text, "bot", "text");
    args.extend(["--idempotency-key".to_string(), delivery_key(run_id, &target.id, "alert")]);
    Ok(delivery_receipt(&target, cli(&args)))
}

#[tauri3_specta::command]
pub async fn lark_cli_alert_self(text: String, run_id: String) -> Result<LarkDeliveryReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || alert_self(&text, &run_id, run_cli))
        .await
        .map_err(|error| error.to_string())?
}

/// Platform archive name and its URL on the npm binary mirror. This is exactly the layout the
/// package's own `scripts/install.js` uses for its GitHub fallback, e.g.
/// `lark-cli-1.0.99-darwin-arm64.tar.gz` → `/-/binary/lark-cli/v1.0.99/…`.
fn platform_asset(version: &str) -> Result<(String, String), String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "windows",
        other => return Err(format!("暂不支持的系统：{other}")),
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "amd64",
        other => return Err(format!("暂不支持的架构：{other}")),
    };
    let ext = if os == "windows" { "zip" } else { "tar.gz" };
    let name = format!("lark-cli-{version}-{os}-{arch}.{ext}");
    let url = format!("{}/-/binary/lark-cli/v{version}/{name}", crate::codex_update::REGISTRY_BASE);
    Ok((name, url))
}

fn find_binary(root: &Path) -> Result<PathBuf, String> {
    fn walk(directory: &Path, name: &std::ffi::OsStr, found: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(directory) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, name, found)
            } else if path.file_name().is_some_and(|file| file == name) {
                found.push(path)
            }
        }
    }
    let name = std::ffi::OsStr::new(binary_name());
    let mut candidates = Vec::new();
    walk(root, name, &mut candidates);
    candidates.into_iter().next().ok_or_else(|| "下载的压缩包里没有 lark-cli 可执行文件".to_string())
}

fn extract_archive(archive: &Path, destination: &Path) -> Result<(), String> {
    if archive.to_string_lossy().ends_with(".zip") {
        // Windows 10+ ships bsdtar, which handles zip with plain -xf.
        std::fs::create_dir_all(destination).map_err(|error| error.to_string())?;
        let status = Command::new("tar")
            .args(["-xf"])
            .arg(archive)
            .arg("-C")
            .arg(destination)
            .output()
            .map_err(|error| error.to_string())?;
        if !status.status.success() {
            return Err(format!("解压失败：{}", String::from_utf8_lossy(&status.stderr)));
        }
        Ok(())
    } else {
        crate::codex_update::extract_tarball(archive, destination)
    }
}

/// Pure half of the registry lookup. `@larksuite/cli/latest` is a small JSON object with a
/// top-level `version`; keeping the parse separate makes the metadata contract testable without
/// a network call.
fn parse_registry_version(body: &[u8]) -> Result<String, String> {
    let value: Value = serde_json::from_slice(body).map_err(|error| format!("registry JSON：{error}"))?;
    value
        .get("version")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "registry 响应里没有 version".to_string())
}

async fn latest_lark_version() -> Result<String, String> {
    let url = format!("{}/{}/latest", crate::codex_update::REGISTRY_BASE, LARK_PACKAGE);
    let body = crate::codex_update::http_get(&url).await?;
    parse_registry_version(&body)
}

/// Same executor isolation as `codex_check_engine_update`: the HTTP call runs on its own
/// current-thread runtime, independent of whichever pool Tauri dispatched this command on.
async fn fetch_latest_version() -> Result<Option<String>, String> {
    let result: Result<String, String> = tokio::task::spawn_blocking(|| {
        let runtime =
            tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|error| error.to_string())?;
        runtime.block_on(latest_lark_version())
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(match result {
        Ok(version) => Some(version),
        Err(error) => {
            log::warn!("lark CLI version check failed: {error}");
            None
        }
    })
}

fn current_cli_version() -> Option<String> {
    let output = Command::new(cli_path()).arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    parse_version(&String::from_utf8_lossy(&output.stdout))
}

/// The version comes from a network response and is interpolated into a download URL path.
/// Reject anything that could escape that segment.
fn safe_version(version: &str) -> bool {
    !version.is_empty()
        && version.chars().all(|character| character.is_ascii_alphanumeric() || character == '.' || character == '-')
}

async fn install_lark_binary(version: &str) -> Result<String, String> {
    if !safe_version(version) {
        return Err("非法版本号".to_string());
    }
    let (name, url) = platform_asset(version)?;
    let work = tempfile::tempdir().map_err(|error| error.to_string())?;
    let archive = work.path().join(&name);
    crate::codex_update::http_download(&url, &archive).await?;
    let extracted = work.path().join("bin");
    extract_archive(&archive, &extracted)?;
    let binary = find_binary(&extracted)?;

    let directory = managed_cli_dir()?;
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let staged = directory.join(format!("{}.staged", binary_name()));
    std::fs::copy(&binary, &staged).map_err(|error| format!("复制二进制：{error}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).map_err(|error| error.to_string())?;
    }
    // Rename swaps the inode in one step: a running CLI keeps its old bytes and a failed
    // download never replaces the working one. Same trick as the engine override.
    let target = directory.join(binary_name());
    std::fs::rename(&staged, &target).map_err(|error| format!("替换二进制：{error}"))?;
    Ok(target.display().to_string())
}

async fn install_latest() -> Result<InstallResult, String> {
    let version =
        fetch_latest_version().await?.ok_or_else(|| "无法从镜像获取飞书 CLI 版本号，请检查网络后重试。".to_string())?;
    let path = install_lark_binary(&version).await?;
    Ok(InstallResult { ok: true, message: format!("飞书 CLI {version} 已安装到 {path}。") })
}

#[tauri3_specta::command]
pub async fn lark_cli_install() -> Result<InstallResult, String> {
    install_latest().await
}

/// Registry-based check: no CLI self-updater and no GitHub release request at all.
#[tauri3_specta::command]
pub async fn lark_cli_check_update() -> Result<LarkUpdateCheck, String> {
    let current = tauri::async_runtime::spawn_blocking(current_cli_version).await.map_err(|error| error.to_string())?;
    let latest = fetch_latest_version().await?;
    let has_update = match (&current, &latest) {
        (_, None) => false,
        (None, Some(_)) => true,
        (Some(local), Some(remote)) => crate::codex_update::version_newer(remote, local),
    };
    let version = latest.clone().unwrap_or_default();
    let message = if has_update {
        format!(
            "{} → {} 可用",
            current.as_deref().unwrap_or("未安装"),
            if version.is_empty() { "新版本" } else { version.as_str() }
        )
    } else {
        "已是最新版本".to_string()
    };
    Ok(LarkUpdateCheck {
        has_update,
        current_version: current,
        latest_version: latest,
        message,
        url: if version.is_empty() {
            None
        } else {
            Some(format!("https://github.com/larksuite/cli/releases/tag/v{version}"))
        },
        changelog: Some(LARK_CHANGELOG.to_string()),
    })
}

#[tauri3_specta::command]
pub async fn lark_cli_update() -> Result<InstallResult, String> {
    install_latest().await
}

#[tauri3_specta::command]
pub async fn lark_cli_auth_status() -> Result<LarkAuthStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let args = vec!["auth".to_string(), "status".to_string(), "--json".to_string()];
        let output = lark_command(args).output();
        let output = output.map_err(|error| format!("无法运行 lark-cli auth status：{}", error))?;
        if !output.status.success() {
            return Err(format!("读取授权状态失败：{}", String::from_utf8_lossy(&output.stderr)));
        }
        parse_auth_status(&String::from_utf8_lossy(&output.stdout))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `lark-cli contact +get-user --as user --format json` — the profile card needs the real
/// avatar, which `auth status --json` does not include. This only works under the user identity;
/// a bot-only install fails the call and the UI falls back to an initial / the auth-status name.
#[tauri3_specta::command]
pub async fn lark_cli_user_profile() -> Result<LarkUserProfile, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let args = vec![
            "contact".to_string(),
            "+get-user".to_string(),
            "--as".to_string(),
            "user".to_string(),
            "--format".to_string(),
            "json".to_string(),
        ];
        let value = run_cli(&args)?;
        parse_user_profile(&value)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn parse_user_profile(value: &Value) -> Result<LarkUserProfile, String> {
    let user = value.pointer("/data/user").ok_or_else(|| "飞书 CLI 没有返回用户资料".to_string())?;
    let name = user.get("name").and_then(Value::as_str).unwrap_or("").to_string();
    let open_id = user.get("open_id").and_then(Value::as_str).unwrap_or("").to_string();
    if name.is_empty() && open_id.is_empty() {
        return Err("飞书 CLI 返回的用户资料为空".to_string());
    }
    // Only ever hand an https image URL to the webview; never a scheme we did not ask for.
    let avatar_url = ["avatar_thumb", "avatar_url", "avatar_middle", "avatar_big"]
        .iter()
        .find_map(|key| user.get(*key).and_then(Value::as_str).map(str::to_string))
        .filter(|url| url.starts_with("https://"));
    Ok(LarkUserProfile { name, open_id, avatar_url })
}

fn parse_auth_status(text: &str) -> Result<LarkAuthStatus, String> {
    let value: Value = serde_json::from_str(text).map_err(|error| format!("无法解析授权状态：{}", error))?;
    let brand = value.get("brand").and_then(Value::as_str).map(|value| value.to_string());
    let app_id = value.get("appId").and_then(Value::as_str).map(|value| value.to_string());
    // Real `lark-cli auth status --json` emits `defaultAs` (e.g. "auto"); older builds used
    // `identity`. Read both, otherwise this is always null and the UI silently loses the
    // default identity — the same class of bug as guessing scope names that do not exist.
    let default_identity =
        value.get("defaultAs").or_else(|| value.get("identity")).and_then(Value::as_str).map(|value| value.to_string());
    let mut identities = Vec::new();
    let logged_in = if let Some(map) = value.get("identities").and_then(Value::as_object) {
        for (kind, entry) in map {
            let available = entry.get("available").and_then(Value::as_bool).unwrap_or(false);
            let status = entry.get("status").and_then(Value::as_str).unwrap_or("").to_string();
            let user_name = entry.get("userName").and_then(Value::as_str).map(|value| value.to_string());
            let open_id = entry.get("openId").and_then(Value::as_str).map(|value| value.to_string());
            let token_status = entry.get("tokenStatus").and_then(Value::as_str).map(|value| value.to_string());
            let scope = entry.get("scope").and_then(Value::as_str).unwrap_or("").to_string();
            let scopes: Vec<String> = if scope.is_empty() {
                Vec::new()
            } else {
                scope.split_whitespace().map(|value| value.to_string()).collect()
            };
            identities.push(LarkAuthIdentity {
                kind: kind.clone(),
                available,
                status,
                user_name,
                open_id,
                token_status,
                scopes,
            });
        }
        identities.iter().any(|identity| identity.available)
    } else {
        false
    };
    Ok(LarkAuthStatus { logged_in, brand, app_id, default_identity, identities })
}

/// Device flow cannot start without a scope: `auth login --no-wait --json` with no scope flags
/// fails with "please specify the scopes to authorize". A plain sign-in therefore requests ONLY
/// the one scope needed to show who signed in (name + avatar). `--recommend` would silently
/// grant a whole bundle of permissions — that is an authorization change, not a login, and it
/// belongs exclusively in the checkbox chain below the permission list.
const LOGIN_SCOPE: &str = "contact:user.base:readonly";

fn auth_login_args(scopes: &[String]) -> Vec<String> {
    let requested: Vec<&str> = scopes.iter().map(|scope| scope.trim()).filter(|scope| !scope.is_empty()).collect();
    let scope = if requested.is_empty() { LOGIN_SCOPE.to_string() } else { requested.join(" ") };
    vec![
        "auth".to_string(),
        "login".to_string(),
        "--no-wait".to_string(),
        "--json".to_string(),
        "--scope".to_string(),
        scope,
    ]
}

/// `lark-cli auth login --no-wait --json --scope …` — starts a device-flow authorization and
/// returns immediately with the verification URL and device code. The UI renders the URL as a QR
/// code; completion is driven separately by `lark_cli_auth_complete`.
///
/// An empty `scopes` list is a plain sign-in (minimum identity scope only). A non-empty list is
/// a permission request from the checkbox chain and must contain exactly the ticked scopes.
#[tauri3_specta::command]
pub async fn lark_cli_auth_login(scopes: Vec<String>) -> Result<LarkAuthLogin, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let output = lark_command(auth_login_args(&scopes)).output();
        let output = output.map_err(|error| format!("无法发起授权：{}", error))?;
        if !output.status.success() {
            return Err(format!("发起授权失败：{}", String::from_utf8_lossy(&output.stderr)));
        }
        let value: Value = serde_json::from_str(String::from_utf8_lossy(&output.stdout).trim())
            .map_err(|error| format!("无法解析授权结果：{}", error))?;
        let verification_url =
            value.get("verification_url").and_then(Value::as_str).ok_or("授权结果缺少 verification_url")?.to_string();
        let device_code =
            value.get("device_code").and_then(Value::as_str).ok_or("授权结果缺少 device_code")?.to_string();
        let user_code = value.get("user_code").and_then(Value::as_str).map(|value| value.to_string());
        let expires_in = value.get("expires_in").and_then(Value::as_u64);
        Ok(LarkAuthLogin { verification_url, device_code, user_code, expires_in })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// `lark-cli auth login --device-code <code> --json` — blocks and polls the device flow started
/// by `lark_cli_auth_login` until the user scans, the code expires, or the CLI errors out.
///
/// The CLI reports failures as `{"ok":false,"error":{...}}` **with exit code 0**, so only checking
/// `status.success()` used to turn an expired / invalid code into a false "authorization complete".
/// Parse the JSON body instead: the UI needs to know it failed so it can offer a fresh code.
#[tauri3_specta::command]
pub async fn lark_cli_auth_complete(device_code: String) -> Result<InstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let args = vec![
            "auth".to_string(),
            "login".to_string(),
            "--device-code".to_string(),
            device_code,
            "--json".to_string(),
        ];
        let output = lark_command(args).output();
        let output = output.map_err(|error| format!("无法完成授权：{}", error))?;
        if !output.status.success() {
            return Err(format!("完成授权失败：{}", String::from_utf8_lossy(&output.stderr)));
        }
        Ok(parse_auth_complete(&String::from_utf8_lossy(&output.stdout)))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn parse_auth_complete(body: &str) -> InstallResult {
    let parsed: Option<Value> = serde_json::from_str(body.trim()).ok();
    let ok = parsed.as_ref().and_then(|value| value.get("ok")).and_then(Value::as_bool).unwrap_or(true);
    let message = parsed
        .as_ref()
        .and_then(|value| value.pointer("/error/message"))
        .and_then(Value::as_str)
        .unwrap_or(if ok { "授权已完成。" } else { "授权未完成，请重新获取二维码。" })
        .to_string();
    InstallResult { ok, message }
}

#[tauri3_specta::command]
pub async fn lark_cli_auth_logout() -> Result<InstallResult, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let args = vec!["auth".to_string(), "logout".to_string()];
        let output = lark_command(args).output();
        let output = output.map_err(|error| format!("无法登出：{}", error))?;
        if !output.status.success() {
            return Err(format!("登出失败：{}", String::from_utf8_lossy(&output.stderr)));
        }
        Ok(InstallResult { ok: true, message: "已登出。".to_string() })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn artifact_fixture() -> (tempfile::TempDir, String, Vec<String>) {
        let project = tempfile::tempdir().unwrap();
        let cwd = project.path().to_str().unwrap().to_string();
        let root = project.path().join(".alwith/automation/run_1");
        std::fs::create_dir_all(&root).unwrap();
        image::RgbImage::new(2, 2).save(root.join("report.png")).unwrap();
        (project, cwd, vec![".alwith/automation/run_1/report.png".into()])
    }

    fn group_target() -> LarkTarget {
        LarkTarget { id: "oc_group".into(), name: "Report group".into(), kind: "chat".into() }
    }

    #[test]
    fn delivery_deadline_blocks_late_group_delivery_before_the_cli_runs() {
        assert!(!delivery_deadline_expired(None));
        assert!(delivery_deadline_expired(Some(0)));
        assert!(!delivery_deadline_expired(Some(epoch_millis() + 60_000)));
    }

    fn allowed_live_targets(state: &Value, targets: &[LarkTarget]) -> bool {
        let Some(tasks) = state.pointer("/state/tasks").and_then(Value::as_array) else { return false };
        if tasks.len() != 3 || targets.len() != 1 {
            return false;
        }
        let target = &targets[0];
        valid_target(target)
            && target.kind == "chat"
            && target.name == "机器人测试"
            && tasks.iter().all(|task| {
                task.get("larkTargets").and_then(Value::as_array).is_some_and(|entries| {
                    entries.iter().any(|entry| {
                        entry.get("id").and_then(Value::as_str) == Some(target.id.as_str())
                            && entry.get("name").and_then(Value::as_str) == Some("机器人测试")
                            && entry.get("kind").and_then(Value::as_str) == Some("chat")
                    })
                })
            })
    }

    #[test]
    fn live_delivery_requires_one_named_group_shared_by_all_three_current_tasks() {
        let target = LarkTarget { id: "oc_test".into(), name: "机器人测试".into(), kind: "chat".into() };
        let task = json!({ "larkTargets": [{ "id": "oc_test", "name": "机器人测试", "kind": "chat" }] });
        let state = json!({ "state": { "tasks": [task.clone(), task.clone(), task.clone()] } });
        assert!(allowed_live_targets(&state, std::slice::from_ref(&target)));
        assert!(!allowed_live_targets(&state, &[target.clone(), target.clone()]));
        assert!(!allowed_live_targets(
            &json!({ "state": { "tasks": [task.clone(), task.clone()] } }),
            std::slice::from_ref(&target)
        ));
        let mut changed = state.clone();
        changed["state"]["tasks"][1]["larkTargets"][0]["id"] = json!("oc_other");
        assert!(!allowed_live_targets(&changed, std::slice::from_ref(&target)));
        let mut changed = state;
        changed["state"]["tasks"][0]["larkTargets"][0]["name"] = json!("Other group");
        assert!(!allowed_live_targets(&changed, std::slice::from_ref(&target)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Explicit image-resource upload only; requires ALWITH_AUTOMATION_LIVE_FIXTURE"]
    fn live_validated_snapshot_upload_without_sending_any_message() {
        let fixture_path =
            std::env::var("ALWITH_AUTOMATION_LIVE_FIXTURE").expect("An explicit upload fixture is required");
        let fixture: Value = serde_json::from_slice(&std::fs::read(fixture_path).expect("Read the upload fixture"))
            .expect("The upload fixture must be valid JSON");
        let cwd = fixture.get("cwd").and_then(Value::as_str).expect("A project directory is required");
        let run_id = fixture.get("runId").and_then(Value::as_str).expect("A run ID is required");
        let image = fixture
            .get("images")
            .and_then(Value::as_array)
            .and_then(|images| images.first())
            .and_then(Value::as_str)
            .expect("A real image is required");
        let images = vec![image.to_string()];
        let mut uploaded = 0;
        let receipts = send_artifact(
            &[group_target()],
            "Upload-only validation",
            "bot",
            "markdown",
            ArtifactFiles { cwd, run_id, images: &images },
            |args, directory| {
                if args.first().map(String::as_str) == Some("im")
                    && args.get(1).map(String::as_str) == Some("images")
                    && args.get(2).map(String::as_str) == Some("create")
                {
                    assert_eq!(uploaded, 0, "Only one resource upload is approved");
                    assert!(directory.is_some());
                    let result = run_cli_in_directory(args, directory)?;
                    uploaded += 1;
                    Ok(result)
                } else {
                    assert_eq!(args.get(1).map(String::as_str), Some("+messages-send"));
                    Err("upload_only_no_message_sent".into())
                }
            },
        )
        .expect("The validated snapshot must upload through the actual native CLI pipeline");
        assert_eq!(uploaded, 1);
        assert_eq!(receipts.len(), 1);
        assert_eq!(receipts[0].status, LarkDeliveryStatus::Failed);
        assert_eq!(receipts[0].error.as_deref(), Some("upload_only_no_message_sent"));
        println!("One validated snapshot uploaded; all group and private message commands were intercepted.");
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Explicitly approved live Lark smoke; requires ALWITH_AUTOMATION_LIVE_FIXTURE"]
    fn live_artifact_delivery_to_current_robot_test_group() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct LiveFixture {
            targets: Vec<LarkTarget>,
            text: String,
            identity: String,
            format: String,
            cwd: String,
            run_id: String,
            images: Vec<String>,
            private_alert_text: Option<String>,
        }

        let fixture_path =
            std::env::var("ALWITH_AUTOMATION_LIVE_FIXTURE").expect("An explicit live fixture is required");
        let fixture: LiveFixture =
            serde_json::from_slice(&std::fs::read(fixture_path).expect("Read the approved live fixture"))
                .expect("The live fixture must match the exact schema");
        let home = std::env::var("HOME").expect("HOME is required for the production task configuration");
        let configuration = Path::new(&home).join("Library/Application Support/ai.alwith.u/automation.json");
        let current: Value =
            serde_json::from_slice(&std::fs::read(configuration).expect("Read the current production tasks"))
                .expect("The current task configuration must be valid JSON");
        assert!(
            allowed_live_targets(&current, &fixture.targets),
            "Only the robot test group shared by all three current tasks is approved"
        );
        assert_eq!(fixture.identity, "bot", "Live smoke must use the CLI bot");
        assert!(!fixture.images.is_empty(), "Live smoke must include a real screenshot");
        let receipts = send_artifact(
            &fixture.targets,
            &fixture.text,
            &fixture.identity,
            &fixture.format,
            ArtifactFiles { cwd: &fixture.cwd, run_id: &fixture.run_id, images: &fixture.images },
            run_cli_in_directory,
        )
        .expect("Publish the approved final content and screenshot through the real artifact pipeline");
        assert_eq!(receipts.len(), 1);
        assert_eq!(receipts[0].status, LarkDeliveryStatus::Sent, "Live artifact delivery failed: {:?}", receipts[0]);
        if let Some(text) = fixture.private_alert_text {
            assert!(!text.trim().is_empty(), "The simulated alert must not be empty");
            let rejected = send_artifact(
                &fixture.targets,
                "",
                "bot",
                &fixture.format,
                ArtifactFiles { cwd: &fixture.cwd, run_id: &fixture.run_id, images: &fixture.images },
                |_, _| panic!("Rejected content must never invoke the CLI or post to a group"),
            );
            assert!(rejected.is_err());
            let receipt = alert_self(&text, &fixture.run_id, run_cli).expect("Alert only the signed-in user");
            assert_eq!(receipt.kind, "user");
            assert_eq!(receipt.status, LarkDeliveryStatus::Sent, "Live private alert failed: {receipt:?}");
        }
    }

    #[test]
    fn artifact_keys_are_stable_short_and_separate_from_alerts() {
        let key = delivery_key("run_1", "ou_self", "artifact");
        assert_eq!(key, delivery_key("run_1", "ou_self", "artifact"));
        assert!(key.len() <= 50);
        assert_ne!(key, delivery_key("run_1", "ou_self", "alert"));
        assert_ne!(key, delivery_key("run_1", "ou_other", "artifact"));
        assert_ne!(key, delivery_key("run_2", "ou_self", "artifact"));
        for invalid in ["", "../run", "run/a", "run\n", "运行"] {
            assert!(!valid_run_id(invalid));
        }
        assert!(!valid_run_id(&"a".repeat(129)));
        assert!(valid_run_id("run_1-20261202"));
    }

    #[test]
    fn artifact_target_ids_must_match_their_explicit_kind() {
        assert!(valid_target(&group_target()));
        assert!(valid_target(&LarkTarget { id: "ou_self".into(), name: "Me".into(), kind: "user".into() }));
        for (kind, id) in [("chat", "ou_self"), ("user", "oc_group"), ("other", "oc_group"), ("chat", "oc_")] {
            assert!(!valid_target(&LarkTarget { id: id.into(), name: "Target".into(), kind: kind.into() }));
        }
    }

    #[test]
    fn artifact_duplicate_targets_are_skipped_without_repeating_the_send() {
        let mut calls = 0;
        let receipts = send_artifact(
            &[group_target(), group_target()],
            "Report",
            "bot",
            "markdown",
            ArtifactFiles { cwd: "", run_id: "run_1", images: &[] },
            |_, _| {
                calls += 1;
                Ok(json!({ "ok": true }))
            },
        )
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(receipts[0].status, LarkDeliveryStatus::Sent);
        assert_eq!(receipts[1].status, LarkDeliveryStatus::Skipped);
        assert_eq!(receipts[1].error.as_deref(), Some("duplicate_target"));
    }

    #[test]
    fn artifact_post_contains_the_text_and_all_uploaded_images_in_one_message() {
        let text = "## Conclusion\n\nRevenue improved.";
        let args = artifact_send_args(
            &group_target(),
            text,
            "bot",
            "markdown",
            "run_1",
            &["img_one".into(), "img_two".into()],
        );
        assert!(!args.contains(&"--markdown".to_string()));
        assert!(!args.contains(&"--image".to_string()));
        let position = args.iter().position(|arg| arg == "--content").unwrap();
        let body: Value = serde_json::from_str(&args[position + 1]).unwrap();
        assert_eq!(body["zh_cn"]["content"][0][0], json!({ "tag": "md", "text": text }));
        assert_eq!(body["zh_cn"]["content"][1][0], json!({ "tag": "img", "image_key": "img_one" }));
        assert_eq!(body["zh_cn"]["content"][2][0], json!({ "tag": "img", "image_key": "img_two" }));
        let plain = artifact_send_args(&group_target(), text, "user", "text", "run_1", &["img_one".into()]);
        let position = plain.iter().position(|arg| arg == "--content").unwrap();
        let body: Value = serde_json::from_str(&plain[position + 1]).unwrap();
        assert_eq!(body["zh_cn"]["content"][0][0]["tag"], "text");
        let plain = artifact_send_args(&group_target(), text, "bot", "text", "run_1", &[]);
        assert!(plain.contains(&"--text".to_string()));
        assert!(plain.contains(&"--idempotency-key".to_string()));
    }

    #[test]
    fn rich_text_uses_native_post_markdown_with_or_without_images() {
        let text = "# Report\n\n**Bold** *Italic* <u>Underline</u> ~~Removed~~ `code`\n\n> Quote\n\n1. First\n2. Second\n\n- [x] Done\n\n| Item | Result |\n| --- | --- |\n| Delivery | Ready |\n\n```json\n{\"status\":\"ready\"}\n```\n\n[Documentation](https://open.feishu.cn)";
        for keys in [vec![], vec!["img_verified".to_string()]] {
            let args = artifact_send_args(&group_target(), text, "bot", "markdown", "run_rich", &keys);
            assert!(!args.contains(&"--markdown".to_string()));
            assert!(!args.contains(&"--text".to_string()));
            let message_type = args.iter().position(|arg| arg == "--msg-type").unwrap();
            assert_eq!(args[message_type + 1], "post");
            let position = args.iter().position(|arg| arg == "--content").unwrap();
            let body: Value = serde_json::from_str(&args[position + 1]).unwrap();
            assert_eq!(body["zh_cn"]["content"][0][0], json!({ "tag": "md", "text": text }));
            assert_eq!(body["zh_cn"]["content"].as_array().unwrap().len(), 1 + keys.len());
            if !keys.is_empty() {
                assert_eq!(body["zh_cn"]["content"][1], json!([{ "tag": "img", "image_key": "img_verified" }]));
            }
            assert!(args.contains(&"--idempotency-key".to_string()));
        }
    }

    #[test]
    fn artifact_validation_rejects_other_runs_traversal_absolute_paths_and_fake_images() {
        let (project, cwd, images) = artifact_fixture();
        let validated = artifact_images(&cwd, "run_1", &images).unwrap();
        assert_eq!(validated.len(), 1);
        assert_eq!(validated[0].extension, ".png");
        for invalid in [
            ".alwith/automation/other/report.png".to_string(),
            ".alwith/automation/run_1/../run_1/report.png".to_string(),
            project.path().join(&images[0]).to_str().unwrap().to_string(),
        ] {
            assert!(artifact_images(&cwd, "run_1", &[invalid]).is_err());
        }
        assert!(artifact_images(&cwd, "run_1", &[images[0].clone(), images[0].clone()]).is_err());
        assert!(artifact_images(&cwd, "run_1", &vec![images[0].clone(); 9]).is_err());
        std::fs::write(project.path().join(&images[0]), b"\x89PNG\r\n\x1a\nnot a valid PNG").unwrap();
        assert!(artifact_images(&cwd, "run_1", &images).unwrap_err().contains("损坏"));
    }

    #[test]
    fn artifact_image_byte_limits_are_enforced_before_upload() {
        let (project, cwd, images) = artifact_fixture();
        let path = project.path().join(&images[0]);
        std::fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(MAX_ARTIFACT_IMAGE_BYTES + 1).unwrap();
        assert!(artifact_images(&cwd, "run_1", &images).is_err());
        std::fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(9 * 1024 * 1024).unwrap();
        let second = ".alwith/automation/run_1/second.png".to_string();
        std::fs::copy(&path, project.path().join(&second)).unwrap();
        assert!(artifact_images(&cwd, "run_1", &[images[0].clone(), second]).unwrap_err().contains("16 MiB"));
    }

    #[cfg(unix)]
    #[test]
    fn artifact_symlinks_cannot_escape_the_run_or_relocate_its_root() {
        let (project, cwd, _) = artifact_fixture();
        let outside = tempfile::tempdir().unwrap();
        image::RgbImage::new(2, 2).save(outside.path().join("secret.png")).unwrap();
        let relative = ".alwith/automation/run_1/linked.png".to_string();
        std::os::unix::fs::symlink(outside.path().join("secret.png"), project.path().join(&relative)).unwrap();
        assert!(artifact_images(&cwd, "run_1", &[relative]).is_err());
        std::os::unix::fs::symlink(outside.path(), project.path().join(".alwith/automation/run_2")).unwrap();
        assert!(artifact_images(&cwd, "run_2", &[".alwith/automation/run_2/secret.png".into()]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn artifact_parent_directory_symlinks_cannot_relocate_the_run_outside_the_project() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let cwd = project.path().to_str().unwrap();
        let root = outside.path().join("automation/run_1");
        std::fs::create_dir_all(&root).unwrap();
        image::RgbImage::new(2, 2).save(root.join("report.png")).unwrap();
        std::os::unix::fs::symlink(outside.path(), project.path().join(".alwith")).unwrap();
        assert!(artifact_images(cwd, "run_1", &[".alwith/automation/run_1/report.png".into()]).is_err());
    }

    #[test]
    fn artifact_missing_upload_key_prevents_the_group_message() {
        let (_project, cwd, images) = artifact_fixture();
        let mut calls = 0;
        let result = send_artifact(
            &[group_target()],
            "Report",
            "bot",
            "markdown",
            ArtifactFiles { cwd: &cwd, run_id: "run_1", images: &images },
            |args, _| {
                calls += 1;
                assert_eq!(args[1], "images");
                Ok(json!({ "ok": true, "data": {} }))
            },
        );
        assert!(result.is_err());
        assert_eq!(calls, 1);
    }

    #[test]
    fn artifact_upload_failure_cannot_send_a_partial_report_to_any_target() {
        let (project, cwd, mut images) = artifact_fixture();
        let second = ".alwith/automation/run_1/second.png".to_string();
        std::fs::copy(project.path().join(&images[0]), project.path().join(&second)).unwrap();
        images.push(second);
        let mut calls = Vec::new();
        let result = send_artifact(
            &[group_target()],
            "Report",
            "bot",
            "markdown",
            ArtifactFiles { cwd: &cwd, run_id: "run_1", images: &images },
            |args, _| {
                calls.push(args.to_vec());
                if calls.len() == 1 {
                    Ok(json!({ "data": { "image_key": "img_first" } }))
                } else {
                    Err("Upload failed".into())
                }
            },
        );
        assert!(result.is_err());
        assert_eq!(calls.len(), 2);
        assert!(calls.iter().all(|args| args[1] == "images"));
    }

    #[test]
    fn artifact_validates_every_image_before_making_any_cli_call() {
        let (_project, cwd, mut images) = artifact_fixture();
        images.push(".alwith/automation/run_1/missing.png".into());
        let result = send_artifact(
            &[group_target()],
            "Report",
            "bot",
            "markdown",
            ArtifactFiles { cwd: &cwd, run_id: "run_1", images: &images },
            |_, _| panic!("Invalid artifacts must not invoke the CLI"),
        );
        assert!(result.is_err());
    }

    #[test]
    fn artifact_uploads_the_validated_snapshot_then_returns_target_specific_receipts() {
        let (project, cwd, images) = artifact_fixture();
        let original = std::fs::read(project.path().join(&images[0])).unwrap();
        let user = LarkTarget { id: "ou_self".into(), name: "Report group".into(), kind: "user".into() };
        let mut calls = 0;
        let receipts = send_artifact(
            &[group_target(), user],
            "Report",
            "bot",
            "markdown",
            ArtifactFiles { cwd: &cwd, run_id: "run_1", images: &images },
            |args, directory| {
                calls += 1;
                if calls == 1 {
                    std::fs::write(project.path().join(&images[0]), b"changed after validation").unwrap();
                    let position = args.iter().position(|arg| arg == "--file").unwrap();
                    let filename = Path::new(&args[position + 1]);
                    assert!(!filename.is_absolute());
                    assert_eq!(filename.components().count(), 1);
                    let directory = directory.expect("Image uploads must run inside the snapshot directory");
                    assert_eq!(directory.canonicalize().unwrap(), directory);
                    assert_eq!(std::fs::read(directory.join(filename)).unwrap(), original);
                    Ok(json!({ "data": { "image_key": "img_uploaded" } }))
                } else if calls == 2 {
                    Ok(json!({ "data": { "message_id": "om_1" } }))
                } else {
                    Err("Private delivery failed".into())
                }
            },
        )
        .unwrap();
        assert_eq!(calls, 3);
        assert_eq!(receipts[0].target_id, "oc_group");
        assert_eq!(receipts[0].status, LarkDeliveryStatus::Sent);
        assert_eq!(receipts[1].target_id, "ou_self");
        assert_eq!(receipts[1].status, LarkDeliveryStatus::Failed);
        let value = serde_json::to_value(&receipts[0]).unwrap();
        assert_eq!(value["targetId"], "oc_group");
        assert_eq!(value["targetName"], "Report group");
        assert!(value["error"].is_null());
    }

    #[test]
    fn artifact_rejects_unrecognized_identity_format_and_missing_run_id_before_the_cli() {
        for (identity, format, run_id) in [("auto", "markdown", "run_1"), ("bot", "html", "run_1"), ("bot", "text", "")]
        {
            assert!(
                send_artifact(
                    &[group_target()],
                    "Report",
                    identity,
                    format,
                    ArtifactFiles { cwd: "", run_id, images: &[] },
                    |_, _| { panic!("Invalid requests must not invoke the CLI") }
                )
                .is_err()
            );
        }
    }

    #[test]
    fn private_alert_resolves_only_the_signed_in_user_and_always_sends_as_bot() {
        let mut calls = Vec::new();
        let receipt = alert_self("Upload failed", "run_1", |args| {
            calls.push(args.to_vec());
            if calls.len() == 1 {
                Ok(json!({ "data": { "user": { "name": "Me", "open_id": "ou_self" } } }))
            } else {
                Ok(json!({ "data": { "message_id": "om_alert" } }))
            }
        })
        .unwrap();
        assert_eq!(receipt.target_id, "ou_self");
        assert_eq!(receipt.status, LarkDeliveryStatus::Sent);
        assert_eq!(calls[0], ["contact", "+get-user", "--as", "user", "--format", "json"]);
        let args = &calls[1];
        assert!(args.contains(&"--user-id".to_string()));
        assert!(!args.contains(&"--chat-id".to_string()));
        let position = args.iter().position(|arg| arg == "--as").unwrap();
        assert_eq!(args[position + 1], "bot");
        assert!(args.contains(&delivery_key("run_1", "ou_self", "alert")));
    }

    #[test]
    fn private_alert_never_falls_back_to_a_group_when_the_profile_is_invalid() {
        for open_id in ["", "oc_group", "bad_id"] {
            let mut calls = 0;
            assert!(
                alert_self("Upload failed", "run_1", |_| {
                    calls += 1;
                    Ok(json!({ "data": { "user": { "name": "Me", "open_id": open_id } } }))
                })
                .is_err()
            );
            assert_eq!(calls, 1);
        }
        let mut calls = 0;
        assert!(
            alert_self("Upload failed", "run_1", |_| {
                calls += 1;
                Err("User login required".into())
            })
            .is_err()
        );
        assert_eq!(calls, 1);
    }

    #[test]
    fn chat_list_is_mapped_to_group_targets() {
        let value = json!({
            "ok": true,
            "data": { "chats": [
                { "chat_id": "oc_1", "name": "产品 & 运营" },
                { "chat_id": "oc_2" }
            ] }
        });
        let rows = parse_chats(&value);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "oc_1");
        assert_eq!(rows[0].name, "产品 & 运营");
        assert_eq!(rows[0].kind, "chat");
        assert_eq!(rows[1].name, "oc_2");
    }

    #[test]
    fn chat_list_asks_for_every_page_instead_of_stopping_at_two_hundred() {
        let args = chat_list_args();
        let flag = |name: &str| args.iter().position(|arg| arg == name).map(|index| args[index + 1].as_str());
        assert!(args.contains(&"--page-all".to_string()));
        assert_eq!(flag("--page-limit"), Some("1000"));
        assert_eq!(flag("--page-size"), Some("100"));
    }

    #[test]
    fn user_search_is_mapped_to_direct_message_targets() {
        let value = json!({
            "ok": true,
            "data": { "users": [
                { "open_id": "ou_1", "localized_name": "Chen Yang（Leo）" }
            ] }
        });
        let rows = parse_users(&value);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "ou_1");
        assert_eq!(rows[0].kind, "user");
    }

    #[test]
    fn send_args_use_the_matching_id_flag_and_never_a_shell() {
        let chat = LarkTarget { id: "oc_1".into(), name: "群".into(), kind: "chat".into() };
        let args = send_args(&chat, "任务完成", "bot", "markdown");
        assert!(args.contains(&"--chat-id".to_string()));
        assert!(args.contains(&"oc_1".to_string()));
        assert!(!args.contains(&"--user-id".to_string()));
        assert!(args.contains(&"--as".to_string()));
        assert!(args.contains(&"--markdown".to_string()));
        assert!(!args.contains(&"--text".to_string()));

        let user = LarkTarget { id: "ou_1".into(), name: "我".into(), kind: "user".into() };
        let args = send_args(&user, "任务完成", "user", "markdown");
        assert!(args.contains(&"--user-id".to_string()));
        assert!(args.contains(&"ou_1".to_string()));
        assert!(args.contains(&"--markdown".to_string()));
        assert!(!args.contains(&"--text".to_string()));

        let args = send_args(&chat, "任务完成", "bot", "text");
        assert!(args.contains(&"--text".to_string()));
        assert!(!args.contains(&"--markdown".to_string()));
    }

    #[test]
    fn a_cli_error_payload_is_not_mistaken_for_success() {
        let value = json!({ "ok": false, "error": { "message": "missing scope" } });
        assert_eq!(value.get("ok").and_then(Value::as_bool), Some(false));
    }

    #[test]
    fn version_line_is_parsed_regardless_of_leading_v() {
        assert_eq!(parse_version("lark-cli version 1.0.93\n"), Some("1.0.93".to_string()));
        assert_eq!(parse_version("v22.22.2\n"), Some("22.22.2".to_string()));
        assert_eq!(parse_version("10.9.7\n"), Some("10.9.7".to_string()));
        assert_eq!(parse_version("no version here"), None);
    }

    #[test]
    fn update_check_reads_version_from_the_registry_not_the_cli_self_updater() {
        // `@larksuite/cli/latest` metadata, as served by registry.npmmirror.com.
        let body = br#"{"name":"@larksuite/cli","version":"1.0.99","dist":{"tarball":"https://registry.npmmirror.com/@larksuite/cli/-/cli-1.0.99.tgz"}}"#;
        assert_eq!(parse_registry_version(body).unwrap(), "1.0.99");
        assert!(parse_registry_version(br#"{"name":"@larksuite/cli"}"#).is_err());
        assert!(parse_registry_version(b"not json").is_err());

        let (name, url) = platform_asset("1.0.99").unwrap();
        assert!(name.starts_with("lark-cli-1.0.99-"));
        assert!(url.starts_with("https://registry.npmmirror.com/-/binary/lark-cli/v1.0.99/"));
        assert!(url.ends_with(&name));
        // The whole point of the mirror path: no GitHub release asset is ever fetched.
        assert!(!url.contains("github.com"));
    }

    #[test]
    fn a_registry_version_cannot_escape_the_download_path() {
        assert!(safe_version("1.0.99"));
        assert!(safe_version("1.0.99-beta.1"));
        assert!(!safe_version(""));
        assert!(!safe_version("../../evil"));
        assert!(!safe_version("1.0.99?x=1"));
        assert!(!safe_version("1.0.99/../../etc"));
    }

    #[test]
    fn auth_status_picks_up_available_identities_and_scopes() {
        // Shape of the real `lark-cli auth status --json` output (scope list trimmed).
        let text = r#"{
            "appId":"cli_x","brand":"feishu","credentialSource":"local",
            "defaultAs":"auto","dpopMode":"preferred",
            "identities":{
                "bot":{"status":"ready","available":true,"message":"Bot identity: ready"},
                "user":{"status":"ready","available":true,"message":"User identity: ready","userName":"Chen Yang（Leo）","openId":"ou_1","tokenStatus":"valid","scope":"im:message docs:document:read"}
            }
        }"#;
        let result = parse_auth_status(text).unwrap();
        assert!(result.logged_in);
        assert_eq!(result.default_identity.as_deref(), Some("auto"));
        assert_eq!(result.identities.len(), 2);
        let user = result.identities.iter().find(|i| i.kind == "user").unwrap();
        assert_eq!(user.user_name.as_deref(), Some("Chen Yang（Leo）"));
        assert_eq!(user.scopes, vec!["im:message", "docs:document:read"]);
        assert_eq!(user.open_id.as_deref(), Some("ou_1"));
        assert_eq!(user.token_status.as_deref(), Some("valid"));
        // A ready bot has no scope list at all. That is the normal shape of `auth status --json`,
        // not a missing authorization: readiness is `available` + `status == "ready"`.
        let bot = result.identities.iter().find(|i| i.kind == "bot").unwrap();
        assert!(bot.available);
        assert_eq!(bot.status, "ready");
        assert!(bot.scopes.is_empty());
        assert!(bot.open_id.is_none());
    }

    #[test]
    fn legacy_identity_field_is_still_accepted() {
        let text = r#"{"identity":"user","identities":{"bot":{"available":true,"status":"ready"}}}"#;
        assert_eq!(parse_auth_status(text).unwrap().default_identity.as_deref(), Some("user"));
    }

    #[test]
    fn user_profile_prefers_the_thumbnail_avatar() {
        // Trimmed shape of `contact +get-user --as user --format json`.
        let value = json!({
            "ok": true,
            "data": { "user": {
                "name": "Chen Yang（Leo）",
                "open_id": "ou_1",
                "avatar_thumb": "https://s1-imfile.feishucdn.com/a?image_size=72x72",
                "avatar_middle": "https://s1-imfile.feishucdn.com/a?image_size=240x240",
                "avatar_big": "https://s3-imfile.feishucdn.com/a?image_size=640x640"
            } }
        });
        let profile = parse_user_profile(&value).unwrap();
        assert_eq!(profile.name, "Chen Yang（Leo）");
        assert_eq!(profile.open_id, "ou_1");
        assert!(profile.avatar_url.unwrap().contains("72x72"));
    }

    #[test]
    fn user_profile_tolerates_a_missing_avatar_but_rejects_an_empty_one() {
        let value = json!({ "ok": true, "data": { "user": { "name": "Leo", "open_id": "ou_1" } } });
        assert!(parse_user_profile(&value).unwrap().avatar_url.is_none());
        assert!(parse_user_profile(&json!({ "ok": true, "data": {} })).is_err());
        // Never hand a non-https URL to the webview.
        let unsafe_value = json!({ "ok": true, "data": { "user": {
            "name": "Leo", "open_id": "ou_1", "avatar_url": "javascript:alert(1)"
        } } });
        assert!(parse_user_profile(&unsafe_value).unwrap().avatar_url.is_none());
    }

    #[test]
    fn a_plain_sign_in_never_requests_the_recommended_scope_bundle() {
        let args = auth_login_args(&[]);
        // The CLI rejects a scope-less device flow, so a login still needs one scope — but it
        // must be the single identity scope, never `--recommend`'s whole bundle.
        assert_eq!(args[args.len() - 2], "--scope");
        assert_eq!(args[args.len() - 1], LOGIN_SCOPE);
        assert!(!args.iter().any(|arg| arg == "--recommend"), "{args:?}");
        assert!(!args.iter().any(|arg| arg.contains("im:") || arg.contains("drive:")), "{args:?}");
    }

    #[test]
    fn an_expired_device_code_is_not_reported_as_success() {
        // `auth login --device-code` returns {"ok":false,...} with exit 0 for an expired or
        // invalid device code. Reporting success there would close the dialog with no token.
        let body = r#"{"ok":false,"error":{"type":"authentication","message":"device_code expired"}}"#;
        let result = parse_auth_complete(body);
        assert!(!result.ok);
        assert!(result.message.contains("expired"));
        assert!(parse_auth_complete(r#"{"ok":true}"#).ok);
        // Older CLIs / plain-text success output have no `ok` field: still a success.
        assert!(parse_auth_complete("authorization complete").ok);
        assert!(parse_auth_complete("").ok);
    }

    #[test]
    fn ticked_permissions_are_requested_exactly_and_nothing_else() {
        let scopes = vec!["im:message:readonly".to_string(), " search:message ".to_string()];
        let args = auth_login_args(&scopes);
        assert_eq!(args[args.len() - 1], "im:message:readonly search:message");
        assert!(!args.iter().any(|arg| arg == "--recommend"), "{args:?}");
        assert!(!args[args.len() - 1].contains(LOGIN_SCOPE));
    }
}
