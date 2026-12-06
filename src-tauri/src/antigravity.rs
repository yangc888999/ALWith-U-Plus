//! Local launcher for the experimental Antigravity ACP bridge.
//!
//! The official Antigravity ACP runtime is carried inside the app bundle for this local build and
//! released to Application Support on first use. The Bun bridge owns the official binary's native
//! OAuth flow; events are forwarded as NDJSON strings on `antigravity:event`.
//!
//! Unification guard (2026-12-01): model inference for Gemini must enter through the shared
//! `alwith` Router (`RouteProtocol::Antigravity` -> `respond_to_turn` -> `start_turn`). Do not
//! expose a native Agent turn command or a second direct ACP entry from the frontend; account,
//! login and usage commands are the only non-router bridge users.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock, RwLock, mpsc};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::runtime::sidecar_path;

mod responses;
mod runtime;

pub(crate) use responses::respond_to_turn;

const EVENT: &str = "antigravity:event";
const RUNTIME_FILES: [&str; 2] = ["agy_acp_server.par", "localharness_external"];
const RUNTIME_STAMP: &str = "runtime.stamp";
/// Stamp written for an on-demand download. Kept distinct from the bundled stamp so a future build
/// that bundles a newer runtime still detects a version change and replaces the downloaded files.
const DOWNLOAD_STAMP: &str = "downloaded=1.5.2";
const ACCOUNT_CACHE: &str = "antigravity-account.json";
/// Region/entitlement refusals happen after model discovery: the account can list models while
/// every prompt is rejected. Persist that fact so the next launch does not offer Antigravity in the
/// picker and wait for another failed turn to discover the same limit.
const ELIGIBILITY_CACHE: &str = "antigravity-eligibility.json";
/// Non-secret cache of the model ids the signed-in Antigravity account actually offers. The
/// static catalog is a superset: it carries every model the product may publish, while an account
/// can be limited to a subset (a tier without Claude, a region without a model). Without this
/// filter the picker offered `claude-sonnet-5-5`, the session refused it in ACP, and the UI showed
/// the generic "connection interrupted" instead of naming the account limit.
const MODELS_CACHE: &str = "antigravity-models.json";
static AVAILABLE_MODELS: OnceLock<RwLock<Option<Vec<AccountModel>>>> = OnceLock::new();
/// Set by ACP events while the process is alive. This covers CLI builds that keep OAuth in the
/// system keychain instead of rewriting `oauth_creds.json`, and makes a successful login visible
/// immediately without waiting for the next filesystem poll.
static AUTH_OVERRIDE: OnceLock<RwLock<Option<bool>>> = OnceLock::new();
/// Serializes cache writes: the startup detector and the settings card can both answer at once.
static MODELS_FILE_LOCK: Mutex<()> = Mutex::new(());
static ELIGIBILITY_BLOCK: OnceLock<RwLock<Option<String>>> = OnceLock::new();

/// The official ACP publishes both the id and the human label. Keeping the label here means a
/// newly released model appears in the picker even before the bundled static catalog is updated.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct AccountModel {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

/// Older builds cached a plain id array. Accept it so an upgrade does not throw away the account
/// filter, then rewrite it in the newer shape on the next detection.
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum ModelsCache {
    Legacy(Vec<String>),
    Entries(Vec<AccountModel>),
}

fn available_slot() -> &'static RwLock<Option<Vec<AccountModel>>> {
    AVAILABLE_MODELS.get_or_init(|| RwLock::new(None))
}

fn eligibility_slot() -> &'static RwLock<Option<String>> {
    ELIGIBILITY_BLOCK.get_or_init(|| RwLock::new(None))
}

fn auth_override_slot() -> &'static RwLock<Option<bool>> {
    AUTH_OVERRIDE.get_or_init(|| RwLock::new(None))
}

fn set_auth_override(value: Option<bool>) {
    if let Ok(mut slot) = auth_override_slot().write() {
        *slot = value;
    }
}

/// `None` means "not detected yet": the full static catalog stays visible, with the clear ACP
/// error as the fallback. `Some(list)` narrows the picker to the account's real choices.
pub(crate) fn available_models() -> Option<Vec<String>> {
    available_model_entries().map(|models| models.into_iter().map(|model| model.id).collect())
}

fn available_model_entries() -> Option<Vec<AccountModel>> {
    available_slot().read().ok().and_then(|models| models.clone())
}

fn set_available_models(models: Vec<AccountModel>) {
    if let Ok(mut slot) = available_slot().write() {
        *slot = Some(models);
    }
}

fn clear_available_models() {
    if let Ok(mut slot) = available_slot().write() {
        *slot = None;
    }
}

fn models_cache_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|directory| directory.join(MODELS_CACHE))
}

fn eligibility_cache_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|directory| directory.join(ELIGIBILITY_CACHE))
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct EligibilityCache {
    reason: String,
}

/// Reads the persisted refusal into the in-memory gate. Runs before the provider snapshot so a
/// restart cannot briefly publish an account the official runtime already refused.
pub(crate) fn load_eligibility_cache(app: &AppHandle) {
    let Some(path) = eligibility_cache_path(app) else { return };
    let Ok(bytes) = std::fs::read(path) else { return };
    let Ok(cache) = serde_json::from_slice::<EligibilityCache>(&bytes) else { return };
    let reason = cache.reason.trim();
    if !reason.is_empty()
        && let Ok(mut slot) = eligibility_slot().write()
    {
        *slot = Some(reason.to_owned());
    }
}

fn clear_eligibility_block(app: &AppHandle) {
    if let Ok(mut slot) = eligibility_slot().write() {
        *slot = None;
    }
    if let Some(path) = eligibility_cache_path(app) {
        let _ = std::fs::remove_file(path);
    }
}

fn persistence_key(message: &str) -> Option<&'static str> {
    let message = message.to_ascii_lowercase();
    (message.contains("antigravity_region_unsupported")
        || message.contains("user location is not supported for the api use")
        || message.contains("not currently available in your location")
        || message.contains("eligibility check failed"))
    .then_some("antigravity_region_unsupported")
}

/// Records a definitive refusal from the official runtime. Authentication errors have their own
/// signed-out path; only location/eligibility failures belong here.
pub(crate) fn note_inference_error(app: Option<&AppHandle>, message: &str) {
    let Some(app) = app else { return };
    let Some(reason) = persistence_key(message) else { return };
    {
        let Ok(mut slot) = eligibility_slot().write() else { return };
        if slot.as_deref() == Some(reason) {
            return;
        }
        *slot = Some(reason.to_owned());
    }
    if let Some(path) = eligibility_cache_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let cache = EligibilityCache { reason: reason.to_owned() };
        if let Ok(encoded) = serde_json::to_vec(&cache) {
            let _ = std::fs::write(path, encoded);
        }
    }
    let _ = app.emit(EVENT, json!({"type":"eligibility_blocked", "reason":reason}).to_string());
}

pub(crate) fn inference_blocked_reason() -> Option<String> {
    eligibility_slot().read().ok().and_then(|slot| slot.clone())
}

fn local_cli_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).map(|home| home.join(".gemini/bin/agy")).filter(|path| path.is_file())
}

/// An account switch invalidates the previous account's model list. Leaving it in place would hide
/// models the new account has and offer models it does not.
fn clear_model_cache(app: &AppHandle) {
    clear_available_models();
    if let Some(path) = models_cache_path(app) {
        let _guard = MODELS_FILE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = std::fs::remove_file(path);
    }
}

/// Restores the last detected account catalog before providers are loaded, so a restart keeps the
/// picker filtered instead of briefly re-offering models the account already refused.
pub(crate) fn load_model_cache(app: &AppHandle) {
    let Some(path) = models_cache_path(app) else { return };
    let Ok(bytes) = std::fs::read(path) else { return };
    let Ok(cache) = serde_json::from_slice::<ModelsCache>(&bytes) else { return };
    let models = match cache {
        ModelsCache::Legacy(ids) => ids.into_iter().map(|id| AccountModel { id, label: None }).collect::<Vec<_>>(),
        ModelsCache::Entries(entries) => entries,
    };
    if !models.is_empty() {
        set_available_models(models);
    }
}

#[tauri3_specta::command]
pub fn antigravity_save_models(app: AppHandle, models: Vec<String>) -> Result<(), String> {
    save_models(&app, models.into_iter().map(|id| AccountModel { id, label: None }).collect())
}

fn save_models(app: &AppHandle, models: Vec<AccountModel>) -> Result<(), String> {
    // An empty list means detection failed, not "the account offers nothing": keep the previous
    // cache rather than hiding every model because one 15-second read timed out.
    let mut unique: Vec<AccountModel> = Vec::new();
    for model in models {
        let id = model.id.trim().to_owned();
        if id.is_empty() || unique.iter().any(|known| known.id == id) {
            continue;
        }
        unique.push(AccountModel {
            id,
            label: model.label.map(|label| label.trim().to_owned()).filter(|label| !label.is_empty()),
        });
    }
    if unique.is_empty() {
        return Ok(());
    }
    let path = models_cache_path(app).ok_or("Cannot resolve the Antigravity model cache path")?;
    let encoded = serde_json::to_vec(&unique).map_err(|error| error.to_string())?;
    let _guard = MODELS_FILE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let staging = path.with_extension("json.tmp");
    std::fs::write(&staging, encoded).map_err(|error| format!("Cannot save Antigravity models: {error}"))?;
    std::fs::rename(&staging, &path).map_err(|error| format!("Cannot save Antigravity models: {error}"))?;
    set_available_models(unique);
    // The engine reads `model_catalog_json` when it opens the next session. Rewriting the merged
    // catalog here is what lets a model published by the official CLI become selectable without
    // waiting for the next app launch.
    if let Ok(directory) = app.path().app_data_dir() {
        let _ = crate::providers::merged_catalog_path(&directory);
    }
    Ok(())
}

/// A `models` reply may arrive while no settings card is mounted (startup refresh). Persist it
/// here so the cache is independent of which webview happened to be listening.
fn persist_models_event(app: &AppHandle, value: &Value) {
    let Some(models) = value.get("models").and_then(Value::as_array) else { return };
    let models: Vec<AccountModel> = models
        .iter()
        .filter_map(|model| {
            let id = model.get("value").and_then(Value::as_str)?.to_owned();
            let label = model.get("label").and_then(Value::as_str).map(str::to_owned);
            Some(AccountModel { id, label })
        })
        .collect();
    if models.is_empty() {
        return;
    }
    if let Err(error) = save_models(app, models) {
        log::warn!("[antigravity] could not persist the account model list: {error}");
    }
}

/// What 设置 → 大模型 may show without ever touching the Google token.
///
/// The official binary stores its OAuth credential in the login keychain under service `gemini`
/// and account `antigravity-acp`. U⁺ only asks whether that item exists (no `-w`, so no secret is
/// read) and reads the non-secret `auth.type` from the official settings file.
#[derive(Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityStatus {
    pub installed: bool,
    pub signed_in: bool,
    pub auth_type: Option<String>,
    pub account_email: Option<String>,
    /// True once the account's real model list has been detected and cached. The UI uses this to
    /// run one background detection after a fresh install or an account switch.
    pub models_known: bool,
    /// True when the official runtime has definitively refused prompts for this account/location.
    /// Sign-in and model discovery can both succeed in this state, so the picker must use this
    /// field rather than `signed_in` alone.
    pub inference_blocked: bool,
    pub blocked_reason: Option<String>,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountCache {
    email: String,
}

fn account_cache_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|directory| directory.join(ACCOUNT_CACHE))
}

fn cached_account_email(app: &AppHandle) -> Option<String> {
    let path = account_cache_path(app)?;
    let cache = serde_json::from_slice::<AccountCache>(&std::fs::read(path).ok()?).ok()?;
    let email = cache.email.trim().to_owned();
    (email.contains('@') && email.len() <= 320).then_some(email)
}

fn clear_cached_account(app: &AppHandle) {
    if let Some(path) = account_cache_path(app) {
        let _ = std::fs::remove_file(path);
    }
}

fn cache_account_email(app: &AppHandle, email: &str) {
    let email = email.trim();
    if !email.contains('@') || email.len() > 320 {
        return;
    }
    let Some(path) = account_cache_path(app) else { return };
    let Some(parent) = path.parent() else { return };
    if std::fs::create_dir_all(parent).is_err() {
        return;
    }
    let Ok(mut staged) = tempfile::NamedTempFile::new_in(parent) else { return };
    if serde_json::to_writer(&mut staged, &AccountCache { email: email.to_owned() }).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(staged.path(), std::fs::Permissions::from_mode(0o600));
    }
    let _ = staged.persist(path);
}

fn observe_account_event(app: &AppHandle, value: &Value) {
    match value.get("type").and_then(Value::as_str) {
        Some("logged_out") => {
            set_auth_override(Some(false));
            clear_cached_account(app);
            clear_model_cache(app);
            clear_eligibility_block(app);
        }
        Some("logged_in") => {
            set_auth_override(Some(true));
            clear_model_cache(app);
            // A different account (or a repaired entitlement) deserves a fresh inference attempt.
            clear_eligibility_block(app);
            if let Some(email) = value.pointer("/account/email").and_then(Value::as_str) {
                cache_account_email(app, email);
            }
        }
        Some("account_hint" | "profile") => {
            if let Some(email) = value.pointer("/account/email").and_then(Value::as_str) {
                cache_account_email(app, email);
            }
        }
        Some("models") => {
            if value.get("models").and_then(Value::as_array).is_some_and(|models| !models.is_empty()) {
                // A non-empty account catalog is proof the ACP request passed authorization.
                set_auth_override(Some(true));
            } else if models_error_is_auth_failure(value) {
                // The old cache may still list models from a previous login. Once the current ACP
                // rejects the credential, keeping that list made Settings look signed in and made
                // the picker hide newly published models behind a stale account filter.
                set_auth_override(Some(false));
                clear_model_cache(app);
            }
        }
        _ => {}
    }
}

fn models_error_is_auth_failure(value: &Value) -> bool {
    let error = value.get("error").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    error.contains("authentication required")
        || error.contains("not logged into antigravity")
        || error.contains("auth_required")
}

fn authentication_status() -> (bool, Option<String>) {
    if let Some(value) = auth_override_slot().read().ok().and_then(|slot| *slot) {
        return (value, Some("oauth-personal".to_owned()));
    }
    // The installed `agy` CLI (1.5.24+) and the legacy bundled ACP keep separate credentials.
    // Reading the legacy Keychain after switching runtimes made Settings claim the new CLI was
    // signed in while every ACP request still asked for login. Keep status aligned with the runtime
    // that start_bridge() will actually launch.
    if std::env::var_os("ALWITH_U_ANTIGRAVITY_BINARY").is_none() && local_cli_path().is_some() {
        // `agy` 1.5.24+ keeps its credential in a newer store than the legacy
        // `~/.gemini/oauth_creds.json`. That file can still be present and expired, or belong to a
        // different Google product, so it is not evidence that this ACP is signed in. Until the
        // startup `models` probe gets a real reply, report signed-out rather than guessing.
        return (false, Some("oauth-personal".to_owned()));
    }

    let keychain_signed_in = Command::new("security")
        .args(["find-generic-password", "-s", "gemini", "-a", "antigravity-acp"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let token_file = home
        .as_ref()
        .map(|home| home.join(".gemini/antigravity-acp/acp_token.json"))
        .is_some_and(|path| path.is_file());
    let auth_type = home
        .map(|home| home.join(".gemini/antigravity-acp/settings.json"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value.get("auth").and_then(|auth| auth.get("type")).and_then(|kind| kind.as_str()).map(str::to_owned)
        });
    (keychain_signed_in || token_file, auth_type)
}

#[derive(serde::Deserialize)]
struct LocalCliAccounts {
    #[serde(default)]
    active: Option<String>,
}

fn local_cli_config_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from).map(|home| home.join(".gemini"))
}

fn local_cli_account_email() -> Option<String> {
    let path = local_cli_config_dir()?.join("google_accounts.json");
    let text = std::fs::read_to_string(path).ok()?;
    let accounts = serde_json::from_str::<LocalCliAccounts>(&text).ok()?;
    let email = accounts.active?.trim().to_owned();
    (email.contains('@') && email.len() <= 320).then_some(email)
}

pub(crate) fn signed_in() -> bool {
    // Unit fixtures must never depend on the operator's real Google Keychain state. Production
    // reads the official ACP metadata below; test catalog fixtures intentionally have no Gemini.
    if cfg!(test) {
        return false;
    }
    authentication_status().0
}

/// A provider may only enter the shared picker when the account is signed in *and* the official
/// runtime has not already refused prompts for its location or entitlement. Model discovery alone
/// is not proof of eligibility.
pub(crate) fn inference_available() -> bool {
    signed_in() && inference_blocked_reason().is_none()
}

struct BridgeProcess {
    child: Child,
    stdin: ChildStdin,
    pending: Pending,
}

type Pending = Arc<Mutex<HashMap<String, mpsc::Sender<TurnEvent>>>>;

#[derive(Debug, serde::Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum TurnEvent {
    Delta {
        text: String,
    },
    Done {
        #[serde(rename = "stopReason")]
        stop_reason: String,
    },
    Error {
        message: String,
    },
    /// A tool the official Agent started/completed. Forwarded to the host to render a tool card.
    ToolCall {
        #[serde(rename = "toolCall")]
        tool_call: Value,
    },
    ToolCallUpdate {
        #[serde(rename = "toolCall")]
        _tool_call: Value,
    },
}

impl BridgeProcess {
    fn send(&mut self, value: &Value) -> Result<(), String> {
        writeln!(self.stdin, "{value}").and_then(|_| self.stdin.flush()).map_err(|error| error.to_string())
    }

    fn stop(self) {
        let Self { mut child, stdin, .. } = self;
        drop(stdin);
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}

#[derive(Default)]
pub struct AntigravityBridge {
    process: Mutex<Option<BridgeProcess>>,
}

impl Drop for AntigravityBridge {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.process.lock()
            && let Some(process) = guard.take()
        {
            process.stop();
        }
    }
}

struct Turn {
    id: String,
    app: AppHandle,
    events: mpsc::Receiver<TurnEvent>,
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.app.state::<AntigravityBridge>().process.lock()
            && let Some(process) = guard.as_mut()
        {
            let pending = process.pending.lock().unwrap().remove(&self.id).is_some();
            if pending {
                let _ = process.send(&json!({"type":"cancel", "requestId":self.id}));
            }
        }
    }
}

fn catalog() -> &'static Value {
    static CATALOG: OnceLock<Value> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/features/antigravity/catalog.json")).expect("Antigravity catalog")
    })
}

pub(crate) fn gateway_id() -> &'static str {
    catalog()["id"].as_str().expect("Antigravity gateway id")
}

pub(crate) fn catalog_models() -> Vec<Value> {
    catalog_models_with(available_model_entries().as_deref())
}

fn catalog_models_with(available: Option<&[AccountModel]>) -> Vec<Value> {
    let catalog = catalog();
    let default_context_window = catalog["contextWindow"].clone();
    let levels = catalog["efforts"]
        .as_array()
        .expect("Antigravity effort list")
        .iter()
        .map(|effort| json!({"effort":effort, "description":effort}))
        .collect::<Vec<_>>();
    let mut entries = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for model in catalog["models"].as_array().expect("Antigravity model list") {
        let id = model["id"].as_str().expect("Antigravity model id");
        // Until the account's real list is known, keep the static superset. Once known, hide
        // anything ACP did not publish: a visible-but-refused model is worse than a shorter
        // list, because the refusal only arrives after the reader sends a message.
        if !account_offers(available, id) {
            continue;
        }
        let account_label = available
            .and_then(|models| models.iter().find(|entry| entry.id == id))
            .and_then(|entry| entry.label.clone());
        entries.push(json!({
            "slug": format!("{}/{}", gateway_id(), id),
            "display_name": account_label.unwrap_or_else(|| model["label"].as_str().expect("Antigravity model label").to_owned()),
            "description": "Available through Google Antigravity.",
            "visibility": "hide",
            "context_window": model.get("contextWindow").cloned().unwrap_or_else(|| default_context_window.clone()),
            "max_context_window": model.get("contextWindow").cloned().unwrap_or_else(|| default_context_window.clone()),
            "supported_reasoning_levels": levels, "default_reasoning_level": catalog["defaultEffort"]
        }));
        seen.push(id.to_owned());
    }
    // The engine treats an unknown id as a hard refusal. Appending ids that the official runtime
    // published (but this build's static catalog predates) is what makes model updates visible
    // without shipping a new ALWith release.
    if let Some(models) = available {
        for model in models {
            if seen.iter().any(|id| id == &model.id) {
                continue;
            }
            entries.push(json!({
                "slug": format!("{}/{}", gateway_id(), model.id),
                "display_name": model.label.clone().unwrap_or_else(|| model.id.clone()),
                "description": "Available through Google Antigravity.",
                "visibility": "hide",
                "context_window": default_context_window,
                "max_context_window": default_context_window,
                "supported_reasoning_levels": levels, "default_reasoning_level": catalog["defaultEffort"]
            }));
            seen.push(model.id.clone());
        }
    }
    entries
}

/// `None` keeps the static superset; a detected list is authoritative for this account.
fn account_offers(available: Option<&[AccountModel]>, id: &str) -> bool {
    available.is_none_or(|models| models.iter().any(|offered| offered.id == id))
}

/// The shared router carries Antigravity traffic under the same provider identity used by every other
/// gateway. It intentionally has no upstream URL or bearer token: the official local ACP runtime
/// owns Google OAuth and is the only process that ever reads its refresh credential.
pub(crate) fn register_router_route() {
    crate::bridge::register_antigravity_route(gateway_id());
}

fn dispatch_event(pending: &Pending, mut value: Value) {
    if value["type"] == "tool_call" && value["toolCall"]["callId"].as_str().is_none() {
        value["type"] = json!("tool_call_update");
    }
    let Some(id) = value["requestId"].as_str().map(str::to_owned) else { return };
    let Ok(event) = serde_json::from_value::<TurnEvent>(value) else { return };
    let sender = {
        let mut pending = pending.lock().unwrap();
        match event {
            TurnEvent::Delta { .. } => pending.get(&id).cloned(),
            TurnEvent::Done { .. } | TurnEvent::Error { .. } => pending.remove(&id),
            // A tool call is the terminal output of this Responses request. Remove only this
            // request's receiver; the Bun bridge keeps the ACP prompt alive until the next
            // function_call_output arrives. This is the router's single tool execution path.
            TurnEvent::ToolCall { .. } => pending.remove(&id),
            TurnEvent::ToolCallUpdate { .. } => pending.get(&id).cloned(),
        }
    };
    if let Some(sender) = sender {
        let _ = sender.send(event);
    }
}

fn start_turn(
    app: &AppHandle, model: &str, effort: Option<&str>, prompt: Vec<Value>, tools: Vec<Value>, tool_results: Vec<Value>,
) -> Result<Turn, String> {
    let state = app.state::<AntigravityBridge>();
    let mut guard = state.process.lock().map_err(|error| error.to_string())?;
    start_bridge(app, &mut guard)?;
    let process = guard.as_mut().expect("Antigravity bridge started");
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, events) = mpsc::channel();
    process.pending.lock().unwrap().insert(id.clone(), sender);
    let result = process.send(&json!({
        "type":"turn", "requestId":id, "model":model, "effort":effort, "prompt":prompt,
        "tools":tools, "toolResults":tool_results
    }));
    if let Err(error) = result {
        process.pending.lock().unwrap().remove(&id);
        return Err(error);
    }
    Ok(Turn { id, app: app.clone(), events })
}

pub(crate) fn resource_root(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let _ = app;
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))
    }
    #[cfg(not(debug_assertions))]
    {
        app.path().resource_dir().map_err(|error| error.to_string())
    }
}

fn copy_runtime_file(source: &PathBuf, target: &PathBuf) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| format!("Cannot release {}: target has no parent directory", source.display()))?;
    // A previous release can leave the executable read-only (0555). Copying directly over it
    // fails with EACCES, which is exactly what the Antigravity screen showed as
    // "Cannot release ... localharness_external: Permission denied". Stage the new bytes beside
    // the target and rename them into place; directory replacement does not need the old inode to
    // be writable and never leaves a half-written executable if the app exits mid-copy.
    let staging = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Cannot prepare {}: {error}", target.display()))?;
    std::fs::copy(source, staging.path())
        .map_err(|error| format!("Cannot release {} to {}: {error}", source.display(), target.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(staging.path(), std::fs::Permissions::from_mode(0o755))
            .map_err(|error| format!("Cannot mark {} executable: {error}", target.display()))?;
    }
    staging.persist(target).map_err(|error| format!("Cannot replace {}: {}", target.display(), error.error))?;
    Ok(())
}

/// Release the runtime carried by the bundle to the writable Application Support directory.
///
/// The official harness writes beside its process and cannot run from a read-only `.app`, so the
/// first Antigravity start copies both files out. A stamp makes an app update replace them once,
/// instead of copying ~300 MB on every launch or leaving an older runtime behind.
fn ensure_official_runtime(app: &AppHandle) -> Result<PathBuf, String> {
    let target_dir = app.path().app_data_dir().map_err(|error| error.to_string())?.join("antigravity");
    let source_dir = resource_root(app)?.join("antigravity");
    let target = target_dir.join(RUNTIME_FILES[0]);
    let source_stamp = std::fs::read_to_string(source_dir.join(RUNTIME_STAMP)).ok();
    let target_stamp = std::fs::read_to_string(target_dir.join(RUNTIME_STAMP)).ok();
    let needs_release = RUNTIME_FILES.iter().any(|name| !target_dir.join(name).is_file())
        || source_stamp.as_ref().is_some_and(|stamp| target_stamp.as_ref() != Some(stamp));
    if needs_release {
        let source = source_dir.join(RUNTIME_FILES[0]);
        if !source.is_file() {
            if target.is_file() {
                return Ok(target);
            }
            // No bundled runtime (e.g. an app installed without the large optional payload): fetch
            // the pinned official release from dl.google.com, verify its SHA-256 against the ACP
            // registry hash, and release it atomically. This is what makes a fresh machine work.
            log::info!("[antigravity] runtime not bundled or installed; downloading pinned release");
            return runtime::download_into(&target_dir, &RUNTIME_FILES, DOWNLOAD_STAMP, |source, target| {
                copy_runtime_file(&source.to_path_buf(), &target.to_path_buf())
            });
        }
        std::fs::create_dir_all(&target_dir).map_err(|error| error.to_string())?;
        for name in RUNTIME_FILES {
            let source = source_dir.join(name);
            if !source.is_file() {
                return Err(format!("Bundled Antigravity runtime is incomplete: {}", source.display()));
            }
            copy_runtime_file(&source, &target_dir.join(name))?;
        }
        if let Some(stamp) = source_stamp {
            std::fs::write(target_dir.join(RUNTIME_STAMP), stamp).map_err(|error| error.to_string())?;
        }
    }
    Ok(target)
}

/// Locate a bundled ACP runtime that is already available on disk.
///
/// Newer installed `agy` builds can stop advertising `/usage`. The older bundled runtime stays
/// useful as a quota-only reader, but it must never trigger the ~300 MB fallback download on its
/// own: missing quota is harmless, while an unexpected download is not. Release bundled bytes when
/// they are present, otherwise return `None` and let the UI show its normal unavailable state.
fn available_official_runtime(app: &AppHandle) -> Option<PathBuf> {
    let target_dir = app.path().app_data_dir().ok()?.join("antigravity");
    let target = target_dir.join(RUNTIME_FILES[0]);
    if RUNTIME_FILES.iter().all(|name| target_dir.join(name).is_file()) {
        return Some(target);
    }
    let source_dir = resource_root(app).ok()?.join("antigravity");
    if !RUNTIME_FILES.iter().all(|name| source_dir.join(name).is_file()) {
        return None;
    }
    std::fs::create_dir_all(&target_dir).ok()?;
    for name in RUNTIME_FILES {
        copy_runtime_file(&source_dir.join(name), &target_dir.join(name)).ok()?;
    }
    if let Ok(stamp) = std::fs::read_to_string(source_dir.join(RUNTIME_STAMP)) {
        let _ = std::fs::write(target_dir.join(RUNTIME_STAMP), stamp);
    }
    Some(target)
}

/// Login state as the official ACP persisted it. This is deliberately a metadata check: the
/// refresh token never enters U⁺ and no Keychain prompt is shown.
#[tauri3_specta::command]
pub fn antigravity_status(app: AppHandle) -> AntigravityStatus {
    let (signed_in, auth_type) = authentication_status();
    let installed = local_cli_path().is_some()
        || app.path().app_data_dir().ok().is_some_and(|directory| {
            RUNTIME_FILES.iter().all(|name| directory.join("antigravity").join(name).is_file())
        });
    let account_email = signed_in.then(|| local_cli_account_email().or_else(|| cached_account_email(&app))).flatten();
    let blocked_reason = inference_blocked_reason();
    AntigravityStatus {
        installed,
        signed_in,
        auth_type,
        account_email,
        models_known: available_models().is_some(),
        inference_blocked: blocked_reason.is_some(),
        blocked_reason,
    }
}

/// Clears the local eligibility gate after the reader changes region, proxy, or plan. The official
/// runtime remains the only authority; if the next prompt is refused, the gate is persisted again.
#[tauri3_specta::command]
pub fn antigravity_recheck(app: AppHandle) -> AntigravityStatus {
    clear_eligibility_block(&app);
    antigravity_status(app)
}

/// Version of the ACP runtime that the next turn will use. The installed CLI updates on Google's
/// cadence; showing the bundled fallback's version after it has been replaced would mislead 关于.
#[tauri3_specta::command]
pub fn antigravity_version(app: AppHandle) -> Result<String, String> {
    let binary = match std::env::var_os("ALWITH_U_ANTIGRAVITY_BINARY") {
        Some(path) => PathBuf::from(path),
        None => local_cli_path().unwrap_or(ensure_official_runtime(&app)?),
    };
    let output = Command::new(&binary)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Cannot read Antigravity version from {}: {error}", binary.display()))?;
    if !output.status.success() {
        return Err(format!("Antigravity version check failed: {}", output.status));
    }
    let text = String::from_utf8(output.stdout).map_err(|error| error.to_string())?;
    Ok(text.trim().trim_start_matches('v').to_owned())
}

#[tauri3_specta::command]
pub fn antigravity_start(app: AppHandle, state: State<'_, AntigravityBridge>) -> Result<(), String> {
    let mut guard = state.process.lock().map_err(|error| error.to_string())?;
    start_bridge(&app, &mut guard)
}

fn start_bridge(app: &AppHandle, guard: &mut Option<BridgeProcess>) -> Result<(), String> {
    if let Some(process) = guard.as_mut() {
        match process.child.try_wait().map_err(|error| error.to_string())? {
            Some(_) => guard.take(),
            None => return Ok(()),
        };
    }

    // A new bridge has not proved authorization yet. Do not carry a previous login's override
    // across a process restart: the credential may have expired while the app was closed.
    set_auth_override(None);

    let script = resource_root(app)?.join("antigravity/bridge.js");
    if !script.is_file() {
        return Err(format!("Antigravity bridge missing at {}", script.display()));
    }
    // Prefer the user's installed Antigravity CLI. Its `agy acp` endpoint is updated by Google's
    // own updater and therefore receives new web models before the bundled fallback does. The
    // fallback remains available for a clean machine or a CLI installation that is absent.
    let (binary, binary_args) = match std::env::var_os("ALWITH_U_ANTIGRAVITY_BINARY") {
        Some(path) => (PathBuf::from(path), Vec::<String>::new()),
        None => {
            let local = std::env::var_os("HOME").map(PathBuf::from).map(|home| home.join(".gemini/bin/agy"));
            match local.filter(|path| path.is_file()) {
                Some(path) => (path, vec!["acp".to_owned()]),
                None => (ensure_official_runtime(app)?, Vec::new()),
            }
        }
    };
    if !binary.is_file() {
        return Err(format!(
            "Antigravity ACP binary missing at {}. Install the official ACP binary there first.",
            binary.display()
        ));
    }
    // A newer installed CLI may no longer implement `/usage`. Keep chat on it, but point the
    // bridge at an already-present bundled runtime for quota reads only. Filtering the primary
    // binary avoids launching the same ACP twice when the bundle itself is the chat runtime.
    let quota_binary = available_official_runtime(app).filter(|path| path != &binary);

    let mut command = Command::new(sidecar_path("bun")?);
    command.arg("--no-install").arg(&script);
    if let Some(quota) = &quota_binary {
        command.arg("--quota-binary").arg(quota);
    }
    command
        .arg("--binary")
        .arg(&binary)
        .args(&binary_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // The app is launched by Finder, so it inherits no shell proxy variables. The official
    // Antigravity ACP refreshes its Google token from Python and otherwise attempts a direct
    // connection to Google, which hangs on networks where the system proxy is required. Pass the
    // same macOS proxy to bun and the ACP child; preserve an explicitly supplied environment.
    let has_proxy_env = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|key| std::env::var_os(key).is_some());
    if !has_proxy_env && let Some(proxy) = crate::providers::system_proxy() {
        command.env("HTTPS_PROXY", &proxy).env("HTTP_PROXY", &proxy).env("ALL_PROXY", &proxy);
        log::info!("[antigravity] routing ACP through the macOS system proxy");
    }
    let mut child = command.spawn().map_err(|error| format!("Cannot start Antigravity bridge: {error}"))?;
    let stdin = child.stdin.take().ok_or("Antigravity bridge has no stdin")?;
    let stdout = child.stdout.take().ok_or("Antigravity bridge has no stdout")?;
    let stderr = child.stderr.take().ok_or("Antigravity bridge has no stderr")?;

    let event_app = app.clone();
    let pending = Pending::default();
    let event_pending = pending.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(line) => {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        observe_account_event(&event_app, &value);
                        if value.get("type").and_then(Value::as_str) == Some("models") {
                            persist_models_event(&event_app, &value);
                        }
                        if value.get("requestId").and_then(Value::as_str).is_some() {
                            dispatch_event(&event_pending, value);
                        } else {
                            let _ = event_app.emit(EVENT, line);
                        }
                    }
                }
                Err(error) => {
                    log::warn!("Antigravity bridge stdout ended: {error}");
                    break;
                }
            }
        }
        event_pending.lock().unwrap().clear();
        set_auth_override(None);
        let _ = event_app.emit(EVENT, r#"{"type":"exit"}"#);
    });
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            log::info!("[antigravity] {line}");
        }
    });

    *guard = Some(BridgeProcess { child, stdin, pending });
    Ok(())
}

#[tauri3_specta::command]
pub fn antigravity_send(message: String, state: State<'_, AntigravityBridge>) -> Result<(), String> {
    let message: Value = serde_json::from_str(&message).map_err(|error| error.to_string())?;
    if !matches!(message["type"].as_str(), Some("initialize" | "login" | "logout" | "usage" | "profile" | "models"))
        || (matches!(message["type"].as_str(), Some("usage" | "profile")) && message["readId"].as_str().is_none())
        || (message["type"].as_str() == Some("models") && message["readId"].as_str().is_none())
    {
        return Err("Unsupported Antigravity account command".into());
    }
    let mut guard = state.process.lock().map_err(|error| error.to_string())?;
    let process = guard.as_mut().ok_or("Antigravity bridge is not running")?;
    process.send(&message)
}

#[tauri3_specta::command]
pub fn antigravity_stop(state: State<'_, AntigravityBridge>) -> Result<(), String> {
    let mut guard = state.process.lock().map_err(|error| error.to_string())?;
    if let Some(process) = guard.take() {
        process.stop();
    }
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use std::io::Read;
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    #[test]
    fn interleaved_turns_only_receive_events_for_their_request() {
        let pending = Pending::default();
        let (first, first_events) = mpsc::channel();
        let (second, second_events) = mpsc::channel();
        pending.lock().unwrap().extend([("first".into(), first), ("second".into(), second)]);
        dispatch_event(&pending, json!({"type":"delta", "requestId":"second", "text":"second reply"}));
        assert!(first_events.try_recv().is_err());
        assert!(matches!(second_events.try_recv().unwrap(), TurnEvent::Delta {text} if text == "second reply"));
        dispatch_event(&pending, json!({"type":"done", "requestId":"first", "stopReason":"end_turn"}));
        assert!(matches!(first_events.try_recv().unwrap(), TurnEvent::Done { .. }));
        assert!(!pending.lock().unwrap().contains_key("first"));
        assert!(pending.lock().unwrap().contains_key("second"));
    }

    #[test]
    fn tool_activity_cannot_terminate_a_responses_request_or_execute_a_tool() {
        let pending = Pending::default();
        let (sender, events) = mpsc::channel();
        pending.lock().unwrap().insert("run".into(), sender);
        dispatch_event(
            &pending,
            json!({"type":"tool_call", "requestId":"run", "toolCall":{"toolCallId":"sdk-progress", "name":"codex-tools_exec"}}),
        );
        assert!(matches!(events.try_recv().unwrap(), TurnEvent::ToolCallUpdate { .. }));
        assert!(pending.lock().unwrap().contains_key("run"));
        dispatch_event(
            &pending,
            json!({"type":"tool_call", "requestId":"run", "toolCall":{"callId":"call-mcp", "name":"exec", "arguments":"{}"}}),
        );
        assert!(matches!(events.try_recv().unwrap(), TurnEvent::ToolCall { .. }));
        assert!(!pending.lock().unwrap().contains_key("run"));
    }

    #[test]
    fn releasing_replaces_a_read_only_runtime_and_makes_it_executable() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("localharness_external.new");
        let target = directory.path().join("localharness_external");
        std::fs::write(&source, b"new runtime").unwrap();
        std::fs::write(&target, b"old runtime").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o555)).unwrap();

        copy_runtime_file(&source, &target).unwrap();

        let mut released = String::new();
        std::fs::File::open(&target).unwrap().read_to_string(&mut released).unwrap();
        assert_eq!(released, "new runtime");
        assert_eq!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o755);
    }

    #[test]
    fn only_location_or_entitlement_refusals_block_inference() {
        assert_eq!(
            persistence_key(
                "antigravity_region_unsupported: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location."
            ),
            Some("antigravity_region_unsupported")
        );
        assert_eq!(
            persistence_key("User location is not supported for the API use."),
            Some("antigravity_region_unsupported")
        );
        assert_eq!(persistence_key("Authentication required"), None);
        assert_eq!(persistence_key("Antigravity stopped before replying."), None);
    }

    #[test]
    fn a_failed_release_leaves_the_previous_runtime_untouched() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("missing");
        let target = directory.path().join("localharness_external");
        std::fs::write(&target, b"old runtime").unwrap();

        assert!(copy_runtime_file(&source, &target).is_err());

        let mut released = String::new();
        std::fs::File::open(&target).unwrap().read_to_string(&mut released).unwrap();
        assert_eq!(released, "old runtime");
    }

    #[test]
    fn catalog_models_exposes_claude_and_per_model_context_windows() {
        let models = catalog_models();
        let opus = models.iter().find(|model| model["slug"] == "google-antigravity/claude-opus-5-5").unwrap();
        assert_eq!(opus["context_window"], 1_000_000);
        assert!(models.iter().any(|model| model["slug"] == "google-antigravity/claude-sonnet-5-5"));
        assert!(!models.iter().any(|model| model["slug"] == "google-antigravity/gemini-3.8-flash"));
        let neon = models.iter().find(|model| model["slug"] == "google-antigravity/gemini-4-neon").unwrap();
        assert_eq!(neon["context_window"], 512_000);
    }

    #[test]
    fn a_detected_account_list_narrows_the_static_superset() {
        // Until detection succeeds the full catalog is the only safe fallback.
        assert!(account_offers(None, "claude-sonnet-5-5"));
        let detected = vec![
            AccountModel { id: "gemini-4-neon".into(), label: None },
            AccountModel { id: "gemini-4-carbon".into(), label: None },
        ];
        let detected = Some(detected.as_slice());
        assert!(account_offers(detected, "gemini-4-neon"));
        assert!(!account_offers(detected, "claude-sonnet-5-5"));
        assert!(!account_offers(detected, "gemini-4-argon"));
    }

    #[test]
    fn a_new_account_model_is_added_without_a_new_app_release() {
        let detected = vec![
            AccountModel { id: "gemini-4-neon".into(), label: Some("Gemini 4 Neon (new)".into()) },
            AccountModel { id: "gemini-5-horizon".into(), label: Some("Gemini 5 Horizon".into()) },
        ];
        let models = catalog_models_with(Some(detected.as_slice()));
        let neon = models
            .iter()
            .find(|model| model["slug"] == "google-antigravity/gemini-4-neon")
            .expect("an offered static model remains visible");
        assert_eq!(neon["display_name"], "Gemini 4 Neon (new)");
        let horizon = models
            .iter()
            .find(|model| model["slug"] == "google-antigravity/gemini-5-horizon")
            .expect("a new ACP id is published into the catalog");
        assert_eq!(horizon["display_name"], "Gemini 5 Horizon");
        assert_eq!(horizon["context_window"], 512_000);
        assert!(!models.iter().any(|model| model["slug"] == "google-antigravity/claude-sonnet-5-5"));
    }

    #[test]
    fn only_a_real_auth_failure_clears_the_account_cache() {
        assert!(models_error_is_auth_failure(&json!({"type":"models", "error":"Authentication required"})));
        assert!(models_error_is_auth_failure(&json!({"type":"models", "error":"not logged into Antigravity"})));
        assert!(!models_error_is_auth_failure(&json!({"type":"models", "error":"Timed out"})));
        assert!(!models_error_is_auth_failure(&json!({"type":"models", "models":[]})));
    }
}
