//! Reads a session's original model/provider from its rollout.
//!
//! Codex resumes a thread by replaying its recorded history through the provider it is asked to
//! use. Replaying a gateway (Claude/DeepSeek) history through the native OpenAI provider makes
//! the Responses API reject it (`input[n].content` too long for a reasoning item → 400), which
//! surfaced as "打开这个聊天" cards and `api request internal error`. The fix is to resume on the
//! provider that recorded the thread: this command hands the caller that origin.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{File, Metadata, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionOrigin {
    /// `openai`, `deepseek`, `hakimi`, … as recorded in the rollout's session_meta.
    pub provider: Option<String>,
    /// The model the thread was created with (first turn_context).
    pub model: Option<String>,
}

fn codex_home() -> Result<PathBuf, String> {
    if let Ok(value) = std::env::var("CODEX_HOME")
        && !value.trim().is_empty()
    {
        return Ok(PathBuf::from(value));
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join(".codex"))
}

fn find_rollout(directory: &Path, session_id: &str, budget: &mut usize) -> Option<PathBuf> {
    if *budget == 0 {
        return None;
    }
    let entries = std::fs::read_dir(directory).ok()?;
    for entry in entries.flatten() {
        *budget = budget.saturating_sub(1);
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_rollout(&path, session_id, budget) {
                return Some(found);
            }
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("rollout-") && name.contains(session_id) && name.ends_with(".jsonl"))
        {
            return Some(path);
        }
    }
    None
}

/// Finds a rollout in either the live session tree or the archived tree.
///
/// Archived chats are still replayable, and their reasoning history needs the same repair as a
/// live one. Looking only under `sessions` made the repair command return "rollout not found" and
/// the UI fall back to "history cannot be replayed; start a new chat".
fn find_session_rollout(home: &Path, session_id: &str) -> Option<PathBuf> {
    for directory in ["sessions", "archived_sessions"] {
        let mut budget = 20_000usize;
        if let Some(found) = find_rollout(&home.join(directory), session_id, &mut budget) {
            return Some(found);
        }
    }
    None
}

/// The model recorded by the first `turn_context` in a rollout.
///
/// A transcript whose later turns were switched across vendors may only be replayable on the
/// model that created it. The app uses this to open the same thread before switching it back to
/// the reader's current model.
#[tauri3_specta::command]
pub fn session_first_model(session_id: String) -> Result<Option<String>, String> {
    if session_id.len() < 8 || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid session id".into());
    }
    let Some(path) = find_session_rollout(&codex_home()?, &session_id) else {
        return Ok(None);
    };
    let file = File::open(path).map_err(|error| error.to_string())?;
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if value.get("type").and_then(|kind| kind.as_str()) != Some("turn_context") {
            continue;
        }
        return Ok(value
            .pointer("/payload/model")
            .and_then(|entry| entry.as_str())
            .or_else(|| value.pointer("/payload/turn_context/model").and_then(|entry| entry.as_str()))
            .map(str::to_string));
    }
    Ok(None)
}

/// The runtime provider id for a custom provider is `custom-<hex(id)>`; the model picker knows it
/// as the raw id (`custom_<…>`). Decode so the resume hint names something the adapter resolves.
fn provider_name(raw: &str) -> String {
    if let Some(encoded) = raw.strip_prefix("custom-")
        && let Ok(bytes) = hex::decode(encoded)
        && let Ok(decoded) = String::from_utf8(bytes)
    {
        return decoded;
    }
    raw.to_string()
}

#[tauri3_specta::command]
pub fn session_origin(session_id: String) -> Result<Option<SessionOrigin>, String> {
    if session_id.len() < 8 || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid session id".into());
    }
    let Some(path) = find_session_rollout(&codex_home()?, &session_id) else {
        return Ok(None);
    };
    let contents = std::fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let mut provider = None;
    let mut model = None;
    // The *last* turn_context names the model the conversation actually ended on — that is the
    // one its history is formatted for. (The first one would resume a later-switched thread on
    // the original model and replay foreign history.)
    for line in contents.lines() {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        match value.get("type").and_then(|kind| kind.as_str()) {
            Some("session_meta") => {
                provider =
                    value.pointer("/payload/model_provider").and_then(|entry| entry.as_str()).map(str::to_string);
            }
            Some("turn_context") => {
                if let Some(found) = value
                    .pointer("/payload/model")
                    .and_then(|entry| entry.as_str())
                    .or_else(|| value.pointer("/payload/turn_context/model").and_then(|entry| entry.as_str()))
                {
                    model = Some(found.to_string());
                }
            }
            _ => {}
        }
    }
    if provider.is_none() && model.is_none() {
        return Ok(None);
    }
    Ok(Some(SessionOrigin { provider: provider.map(|raw| provider_name(&raw)), model }))
}

#[derive(Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RepairAuditEntry {
    /// Unix seconds; the UI shows the local time.
    pub at: u64,
    pub session_id: String,
    pub rollout: String,
    pub removed_reasoning: u64,
    pub malformed_lines: u64,
    pub backup: Option<String>,
    pub quarantine: Option<String>,
}

const REPAIR_AUDIT_MAX_BYTES: u64 = 2 * 1024 * 1024;

fn repair_audit_path() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join(".alwith").join("usage").join("repair-audit.jsonl"))
}

fn append_repair_audit(entry: &RepairAuditEntry) -> Result<(), String> {
    let path = repair_audit_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    // Keep the audit bounded; a repair loop must not grow this file forever. Rotate by rewriting
    // the newest half when it crosses the cap.
    if std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0) > REPAIR_AUDIT_MAX_BYTES {
        if let Ok(contents) = std::fs::read_to_string(&path) {
            let lines: Vec<&str> = contents.lines().collect();
            let keep = lines.len() / 2;
            let mut trimmed = lines[keep..].join("\n");
            trimmed.push('\n');
            let _ = std::fs::write(&path, trimmed);
        }
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| error.to_string())?;
    let line = serde_json::to_string(entry).map_err(|error| error.to_string())?;
    writeln!(file, "{line}").map_err(|error| error.to_string())
}

/// Recent repair/quarantine records, newest first. The settings diagnostics card reads this;
/// a missing ledger simply means no repair has run on this machine.
#[tauri3_specta::command]
pub fn repair_audit_report() -> Result<Vec<RepairAuditEntry>, String> {
    let path = repair_audit_path()?;
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut entries: Vec<RepairAuditEntry> = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<RepairAuditEntry>(&line).ok())
        .collect();
    entries.reverse();
    entries.truncate(50);
    Ok(entries)
}

#[derive(Debug, PartialEq, Eq)]
struct RolloutFingerprint {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

fn rollout_fingerprint(metadata: &Metadata) -> RolloutFingerprint {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;

    RolloutFingerprint {
        len: metadata.len(),
        modified: metadata.modified().ok(),
        #[cfg(unix)]
        identity: (metadata.dev(), metadata.ino(), metadata.ctime(), metadata.ctime_nsec()),
    }
}

type CleanRollouts = VecDeque<(PathBuf, RolloutFingerprint)>;
const CLEAN_ROLLOUT_LIMIT: usize = 128;
// Also serializes repairs now that the command no longer runs on the UI thread. Two callers must
// not write the same backup, quarantine or staging file at the same time.
static CLEAN_ROLLOUTS: Mutex<CleanRollouts> = Mutex::new(VecDeque::new());

fn take_clean_rollout(cache: &mut CleanRollouts, path: &Path, current: &RolloutFingerprint) -> bool {
    let Some(index) = cache.iter().position(|(cached, _)| cached == path) else { return false };
    let entry = cache.remove(index).expect("the index came from the cache");
    if current.modified.is_some() && &entry.1 == current {
        cache.push_back(entry);
        return true;
    }
    false
}

/// Removes the `reasoning` items from a session's rollout so its history can be replayed by a
/// different provider.
///
/// Gateway models record reasoning text that the Responses API only accepts in an empty `content`
/// array; replaying such a history (especially through another gateway or the native provider)
/// fails with `input[n].content` 400s or an internal error. The user/assistant turns and tool
/// calls are untouched, so the conversation keeps its content — only the model's private
/// thinking is dropped. A `.bak-repair` copy is written before the first rewrite.
#[tauri3_specta::command]
pub async fn repair_session_rollout(session_id: String) -> Result<u64, String> {
    if session_id.len() < 8 || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid session id".into());
    }
    tokio::task::spawn_blocking(move || {
        let mut cache = CLEAN_ROLLOUTS.lock().map_err(|error| error.to_string())?;
        let path = find_session_rollout(&codex_home()?, &session_id).ok_or("Session rollout not found")?;
        repair_rollout_at(&path, &session_id, &mut cache)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn repair_rollout_at(path: &Path, session_id: &str, cache: &mut CleanRollouts) -> Result<u64, String> {
    let fingerprint = || {
        std::fs::metadata(path).map(|metadata| rollout_fingerprint(&metadata)).map_err(|error| error.to_string())
    };
    let original = fingerprint()?;
    if take_clean_rollout(cache, path, &original) {
        return Ok(0);
    }
    let contents = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let mut kept: Vec<&str> = Vec::new();
    let mut malformed: Vec<&str> = Vec::new();
    let mut removed = 0u64;
    for line in contents.lines() {
        let parsed = serde_json::from_str::<serde_json::Value>(line);
        let Ok(value) = parsed else {
            // A rollout is JSONL. A line that cannot be parsed corrupts every later projection;
            // keep the raw bytes in a quarantine sidecar instead of silently dropping them.
            malformed.push(line);
            continue;
        };
        let is_reasoning = value.get("type").and_then(|kind| kind.as_str()) == Some("response_item")
            && value.pointer("/payload/type").and_then(|kind| kind.as_str()) == Some("reasoning");
        if is_reasoning {
            removed += 1;
        } else {
            kept.push(line);
        }
    }
    if removed == 0 && malformed.is_empty() {
        if original.modified.is_some() && fingerprint().is_ok_and(|current| current == original) {
            if cache.len() >= CLEAN_ROLLOUT_LIMIT {
                cache.pop_front();
            }
            cache.push_back((path.to_path_buf(), original));
        }
        return Ok(0);
    }
    if fingerprint()? != original {
        return Err("Rollout changed while repair was being prepared".into());
    }
    let backup = path.with_extension("jsonl.bak-repair");
    if !backup.exists() {
        std::fs::copy(path, &backup).map_err(|error| error.to_string())?;
    }
    if !malformed.is_empty() {
        let quarantine = path.with_extension("jsonl.quarantine");
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&quarantine)
            .map_err(|error| error.to_string())?;
        for line in &malformed {
            writeln!(file, "{line}").map_err(|error| error.to_string())?;
        }
        log::warn!(
            "rollout {} quarantined {} malformed line(s) to {}",
            path.display(),
            malformed.len(),
            quarantine.display()
        );
    }
    let mut out = kept.join("\n");
    out.push('\n');
    // Never truncate a rollout in place. A process crash between truncate and write would make
    // the entire conversation unreadable; staging beside the target keeps the old file intact
    // until the replacement is complete.
    // The engine may still append while a repair is prepared. Never replace a changed file:
    // the appended turn would be lost because the rename swaps the inode under the writer.
    let staging = path.with_extension("jsonl.repair-tmp");
    std::fs::write(&staging, out).map_err(|error| error.to_string())?;
    if fingerprint()? != original {
        let _ = std::fs::remove_file(&staging);
        return Err("Rollout changed while repair was being prepared".into());
    }
    std::fs::rename(&staging, path).map_err(|error| error.to_string())?;
    let audit = RepairAuditEntry {
        at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0),
        session_id: session_id.to_owned(),
        rollout: path.display().to_string(),
        removed_reasoning: removed,
        malformed_lines: malformed.len() as u64,
        backup: backup.exists().then(|| backup.display().to_string()),
        quarantine: if malformed.is_empty() {
            None
        } else {
            Some(path.with_extension("jsonl.quarantine").display().to_string())
        },
    };
    if let Err(error) = append_repair_audit(&audit) {
        log::warn!("repair audit append failed: {error}");
    }
    Ok(removed + malformed.len() as u64)
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RouterMigration {
    /// Threads whose recorded provider was moved onto the shared router.
    pub threads: u64,
    /// Rollout files whose `session_meta` had to be rewritten to match.
    pub rollouts: u64,
}

/// Shells out to the system SQLite. The state DB is a WAL database owned by Codex; this only runs
/// before the runtime starts, so nothing else has it open.
fn sqlite(db: &Path, sql: &str) -> Result<String, String> {
    let output = std::process::Command::new("/usr/bin/sqlite3")
        .arg("-json")
        .arg(db)
        .arg(sql)
        .output()
        .map_err(|error| format!("sqlite3: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// The provider/model recorded by a rollout's `session_meta` line.
type RolloutRoute = (Option<String>, Option<String>);

fn rollout_route(path: &Path) -> Result<Option<RolloutRoute>, String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let mut first = String::new();
    BufReader::new(file).read_line(&mut first).map_err(|error| error.to_string())?;
    let Ok(meta) = serde_json::from_str::<serde_json::Value>(first.trim_end()) else {
        return Ok(None);
    };
    if meta.get("type").and_then(|kind| kind.as_str()) != Some("session_meta") {
        return Ok(None);
    }
    let provider = meta.pointer("/payload/model_provider").and_then(|value| value.as_str()).map(str::to_string);
    let model = meta.pointer("/payload/model").and_then(|value| value.as_str()).map(str::to_string);
    Ok(Some((provider, model)))
}

/// Converts a provider-scoped bare model into the routed slug used by the shared router.
///
/// The adapter can resolve `gateway:<provider>:<model>` and `<provider>/<model>` after the thread
/// provider becomes `alwith`. A bare model would otherwise lose its vendor and be treated as a
/// native model. Native OpenAI models deliberately stay bare.
fn routed_model_for_provider(model: Option<&str>, provider: Option<&str>, router: &str) -> Option<String> {
    let model = model?;
    let Some(provider) = provider else {
        return Some(model.to_string());
    };
    if model.is_empty()
        || provider == router
        || provider == "openai"
        || model.starts_with("gateway:")
        || model.starts_with("native:")
        || model.contains('/')
    {
        return Some(model.to_string());
    }
    Some(format!("{}/{}", provider_name(provider), model))
}

/// Rewrites the provider, and optionally the model, in a rollout's `session_meta` line while
/// keeping every other field and byte. Returns whether the file actually changed.
fn rewrite_rollout_route(path: &Path, router: &str, model: Option<&str>) -> Result<bool, String> {
    let contents = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let mut lines: Vec<String> = contents.lines().map(str::to_string).collect();
    let Some(first) = lines.first() else {
        return Ok(false);
    };
    let Ok(mut meta) = serde_json::from_str::<serde_json::Value>(first) else {
        return Ok(false);
    };
    if meta.get("type").and_then(|kind| kind.as_str()) != Some("session_meta") {
        return Ok(false);
    }
    let Some(payload) = meta.get_mut("payload").and_then(|value| value.as_object_mut()) else {
        return Ok(false);
    };
    let mut changed = payload.get("model_provider").and_then(|value| value.as_str()) != Some(router);
    if changed {
        payload.insert("model_provider".into(), serde_json::Value::String(router.to_string()));
    }
    if let Some(model) = model
        && payload.get("model").and_then(|value| value.as_str()) != Some(model)
    {
        payload.insert("model".into(), serde_json::Value::String(model.to_string()));
        changed = true;
    }
    if !changed {
        return Ok(false);
    }
    lines[0] = serde_json::to_string(&meta).map_err(|error| error.to_string())?;
    let backup = path.with_extension("jsonl.bak-router");
    if !backup.exists() {
        std::fs::copy(path, &backup).map_err(|error| error.to_string())?;
    }
    let mut out = lines.join("\n");
    out.push('\n');
    // Write beside the rollout and rename: a half-written file would lose the conversation.
    let staging = path.with_extension("jsonl.router-tmp");
    std::fs::write(&staging, out).map_err(|error| error.to_string())?;
    std::fs::rename(&staging, path).map_err(|error| error.to_string())?;
    Ok(true)
}

/// Moves every thread written before the shared router onto it, in place.
///
/// A thread records the provider it was born on and codex refuses to resume it anywhere else. The
/// old remedy was forking the thread, which changed its id and added a sidebar row. Rewriting the
/// provider in both records keeps the same thread id, title and list position. Gateway models are
/// converted to routed slugs first so the shared provider can still identify their vendor.
///
/// This runs synchronously from Tauri setup, before the Codex runtime can open the state DB. The
/// DB is copied once to `state_5.sqlite.bak-router` and each changed rollout keeps a
/// `.jsonl.bak-router`; a missing or locked DB is a no-op, not a failure.
#[tauri3_specta::command]
pub fn migrate_threads_to_router() -> Result<RouterMigration, String> {
    migrate_threads_at(&codex_home()?)
}

fn migrate_threads_at(home: &Path) -> Result<RouterMigration, String> {
    let router = crate::bridge::ROUTER_ID;
    let db = home.join("state_5.sqlite");
    if !db.is_file() {
        return Ok(RouterMigration { threads: 0, rollouts: 0 });
    }
    let listing = match sqlite(&db, "SELECT id, model, model_provider, rollout_path FROM threads") {
        Ok(listing) => listing,
        Err(error) => {
            log::warn!("thread router migration skipped: {error}");
            return Ok(RouterMigration { threads: 0, rollouts: 0 });
        }
    };
    if listing.trim().is_empty() {
        return Ok(RouterMigration { threads: 0, rollouts: 0 });
    }
    let rows: Vec<serde_json::Value> = serde_json::from_str(&listing).map_err(|error| error.to_string())?;
    let backup = db.with_extension("sqlite.bak-router");
    if !backup.exists() {
        std::fs::copy(&db, &backup).map_err(|error| error.to_string())?;
    }

    let mut rollouts = 0u64;
    let mut threads = 0u64;
    for row in &rows {
        let Some(id) = row.get("id").and_then(|value| value.as_str()) else {
            continue;
        };
        let provider = row.get("model_provider").and_then(|value| value.as_str());
        let model = row.get("model").and_then(|value| value.as_str());
        let path = row.get("rollout_path").and_then(|value| value.as_str());
        let route = path.and_then(|path| rollout_route(Path::new(path)).ok().flatten());
        let rollout_provider = route.as_ref().and_then(|(recorded, _)| recorded.as_deref());
        // A previous interrupted migration may already have changed the DB provider while the
        // rollout still names the old one. Use that recorded provider to route a bare model too.
        let effective_provider = match provider {
            Some(recorded) if recorded != router => Some(recorded),
            _ => rollout_provider,
        };
        let routed_model = routed_model_for_provider(model, effective_provider, router);
        let provider_changed = provider != Some(router);
        let model_changed = routed_model.as_deref() != model;
        let legacy_route = effective_provider.is_some_and(|recorded| recorded != router);

        if let Some(path) = path {
            let rollout_provider_changed = rollout_provider != Some(router);
            let rollout_model_changed = legacy_route
                && routed_model
                    .as_deref()
                    .is_some_and(|target| route.as_ref().and_then(|(_, recorded)| recorded.as_deref()) != Some(target));
            if rollout_provider_changed || rollout_model_changed {
                match rewrite_rollout_route(
                    Path::new(path),
                    router,
                    legacy_route.then_some(routed_model.as_deref()).flatten(),
                ) {
                    Ok(true) => rollouts += 1,
                    Ok(false) => {}
                    Err(error) => log::warn!("rollout {path} not migrated: {error}"),
                }
            }
        }

        if !provider_changed && !model_changed {
            continue;
        }
        let id = id.replace('\'', "''");
        let model_sql =
            routed_model.map(|value| format!("'{}'", value.replace('\'', "''"))).unwrap_or_else(|| "NULL".into());
        sqlite(&db, &format!("UPDATE threads SET model_provider = '{router}', model = {model_sql} WHERE id = '{id}'"))?;
        threads += 1;
    }
    log::info!("thread router migration: {threads} threads, {rollouts} rollouts");
    Ok(RouterMigration { threads, rollouts })
}

/// Points the Codex engine at another provider (top-level `model_provider` in config.toml).
///
/// codex fixes its provider per process, so a thread recorded on another provider can only be
/// resumed after the engine restarts on that provider. The model itself is left alone: model
/// names are provider-scoped but writing a stale one would break new chats.
#[tauri3_specta::command]
pub fn apply_session_provider(provider: String) -> Result<(), String> {
    if provider.is_empty() || !provider.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Invalid provider".into());
    }
    let config = codex_home()?.join("config.toml");
    let contents = std::fs::read_to_string(&config).map_err(|error| error.to_string())?;
    let backup = config.with_extension("toml.bak-provider");
    if !backup.exists() {
        std::fs::copy(&config, &backup).map_err(|error| error.to_string())?;
    }
    // Rewrite only the top-level table: everything after the first `[section]` belongs to a
    // section and must stay byte-for-byte untouched.
    let mut top: Vec<String> = Vec::new();
    let mut rest: Vec<String> = Vec::new();
    let mut in_section = false;
    for line in contents.lines() {
        let trimmed = line.trim_start();
        if !in_section && trimmed.starts_with('[') {
            in_section = true;
        }
        if in_section {
            rest.push(line.to_string());
        } else if !trimmed.starts_with("model_provider") && !trimmed.starts_with("model ") {
            top.push(line.to_string());
        }
    }
    while top.last().is_some_and(|line| line.trim().is_empty()) {
        top.pop();
    }
    top.push(format!("model_provider = \"{provider}\""));
    if !rest.is_empty() {
        top.push(String::new());
        top.extend(rest);
    }
    let mut out = top.join("\n");
    out.push('\n');
    std::fs::write(&config, out).map_err(|error| error.to_string())?;
    Ok(())
}

/// Restarts the app so a provider change takes effect (the engine spawns per launch).
#[tauri3_specta::command]
pub fn restart_app(app: tauri::AppHandle) {
    app.restart();
}

/// Appends one line to the self-test log (`~/Library/Logs/ai.alwith.u/autotest.log`).
#[tauri3_specta::command]
pub fn append_diagnostic(line: String) -> Result<(), String> {
    use std::io::Write;
    let log_dir = std::path::PathBuf::from(std::env::var("HOME").map_err(|_| "HOME is not set")?)
        .join("Library/Logs/ai.alwith.u");
    std::fs::create_dir_all(&log_dir).map_err(|error| error.to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("autotest.log"))
        .map_err(|error| error.to_string())?;
    writeln!(file, "{line}").map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_short_or_unsafe_ids() {
        assert!(session_origin("short".into()).is_err());
        assert!(session_origin("../../etc/passwd".into()).is_err());
    }

    #[test]
    fn finds_archived_rollouts_for_repair() {
        let home = std::env::temp_dir().join(format!("alwith-archive-test-{}", std::process::id()));
        let archived = home.join("archived_sessions");
        std::fs::create_dir_all(&archived).unwrap();
        let rollout = archived.join("rollout-2026-12-07T13-52-53-test-session.jsonl");
        std::fs::write(&rollout, "{}\n").unwrap();

        assert_eq!(find_session_rollout(&home, "test-session"), Some(rollout));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn clean_rollout_cache_reuses_only_an_unchanged_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rollout-test-session.jsonl");
        let line = format!(
            "{{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"text\":\"{}\"}}}}\n",
            "x".repeat(4096)
        );
        std::fs::write(&path, line.repeat(3800)).unwrap();
        let mut cache = CleanRollouts::new();
        let start = std::time::Instant::now();
        assert_eq!(repair_rollout_at(&path, "test-session", &mut cache).unwrap(), 0);
        let cold = start.elapsed();
        assert_eq!(cache.len(), 1);
        let start = std::time::Instant::now();
        assert_eq!(repair_rollout_at(&path, "test-session", &mut cache).unwrap(), 0);
        eprintln!("rollout verification: cold {cold:?}, unchanged {:?}", start.elapsed());

        let previous = rollout_fingerprint(&std::fs::metadata(&path).unwrap());
        writeln!(OpenOptions::new().append(true).open(&path).unwrap(), "{{}}").unwrap();
        let grown = rollout_fingerprint(&std::fs::metadata(&path).unwrap());
        assert!(!take_clean_rollout(&mut cache, &path, &grown));
        assert!(cache.is_empty());
        assert_ne!(previous, grown);
        assert_eq!(repair_rollout_at(&path, "test-session", &mut cache).unwrap(), 0);
        assert!(take_clean_rollout(&mut cache, &path, &grown));
    }

    #[test]
    fn routes_only_bare_gateway_models() {
        assert_eq!(
            routed_model_for_provider(Some("deepseek-v4-pro"), Some("deepseek"), "alwith").as_deref(),
            Some("deepseek/deepseek-v4-pro")
        );
        assert_eq!(
            routed_model_for_provider(Some("gpt-6-astra"), Some("openai"), "alwith").as_deref(),
            Some("gpt-6-astra")
        );
        assert_eq!(
            routed_model_for_provider(Some("gateway:qwen:qwen3.8-flash"), Some("qwen"), "alwith").as_deref(),
            Some("gateway:qwen:qwen3.8-flash")
        );
        assert_eq!(
            routed_model_for_provider(Some("hakimi/claude-opus-5-5"), Some("hakimi"), "alwith").as_deref(),
            Some("hakimi/claude-opus-5-5")
        );
    }

    #[test]
    fn rewrites_rollout_route_without_touching_history() {
        let directory = std::env::temp_dir().join(format!("alwith-router-test-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("rollout-test.jsonl");
        let history = r#"{"type":"response_item","payload":{"type":"message"}}"#;
        std::fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"model_provider\":\"deepseek\",\"model\":\"deepseek-v4-pro\"}}}}\n{history}\n"
            ),
        )
        .unwrap();

        assert!(rewrite_rollout_route(&path, "alwith", Some("deepseek/deepseek-v4-pro")).unwrap());
        let rewritten = std::fs::read_to_string(&path).unwrap();
        let first: serde_json::Value = serde_json::from_str(rewritten.lines().next().unwrap()).unwrap();
        assert_eq!(first.pointer("/payload/model_provider").and_then(|value| value.as_str()), Some("alwith"));
        assert_eq!(first.pointer("/payload/model").and_then(|value| value.as_str()), Some("deepseek/deepseek-v4-pro"));
        assert_eq!(rewritten.lines().nth(1), Some(history));
        assert!(path.with_extension("jsonl.bak-router").exists());

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn migrates_legacy_threads_without_changing_their_ids() {
        let home = std::env::temp_dir().join(format!("alwith-router-db-test-{}", std::process::id()));
        std::fs::create_dir_all(&home).unwrap();
        let db = home.join("state_5.sqlite");
        let deepseek = home.join("deepseek.jsonl");
        let openai = home.join("openai.jsonl");
        let partial = home.join("partial.jsonl");
        for (path, provider, model) in [
            (&deepseek, "deepseek", "deepseek-v4-pro"),
            (&openai, "openai", "gpt-6-astra"),
            (&partial, "hakimi", "claude-opus-5-5"),
        ] {
            std::fs::write(
                path,
                format!(
                    "{{\"type\":\"session_meta\",\"payload\":{{\"model_provider\":\"{provider}\",\"model\":\"{model}\"}}}}\n{{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\"}}}}\n"
                ),
            )
            .unwrap();
        }
        sqlite(
            &db,
            &format!(
                "CREATE TABLE threads (id TEXT PRIMARY KEY, model TEXT, model_provider TEXT, rollout_path TEXT);\
                 INSERT INTO threads VALUES ('deepseek-id', 'deepseek-v4-pro', 'deepseek', '{}');\
                 INSERT INTO threads VALUES ('openai-id', 'gpt-6-astra', 'openai', '{}');\
                 INSERT INTO threads VALUES ('partial-id', 'claude-opus-5-5', 'alwith', '{}');",
                deepseek.display(),
                openai.display(),
                partial.display()
            ),
        )
        .unwrap();

        let migration = migrate_threads_at(&home).unwrap();
        assert_eq!(migration.threads, 3);
        assert_eq!(migration.rollouts, 3);

        let rows: Vec<serde_json::Value> =
            serde_json::from_str(&sqlite(&db, "SELECT id, model, model_provider FROM threads ORDER BY id").unwrap())
                .unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].pointer("/model").and_then(|value| value.as_str()), Some("deepseek/deepseek-v4-pro"));
        assert_eq!(rows[0].pointer("/model_provider").and_then(|value| value.as_str()), Some("alwith"));
        assert_eq!(rows[1].pointer("/model").and_then(|value| value.as_str()), Some("gpt-6-astra"));
        assert_eq!(rows[2].pointer("/model").and_then(|value| value.as_str()), Some("hakimi/claude-opus-5-5"));
        assert_eq!(rows[2].pointer("/model_provider").and_then(|value| value.as_str()), Some("alwith"));

        std::fs::remove_dir_all(home).unwrap();
    }
}

/// Minimal ChatGPT credentials for the plugin service, read directly from Codex's auth file.
///
/// The ACP adapter's `plugin_service_auth` also requires `workspaceRouting`, which a personal
/// ChatGPT login does not always publish. The token itself is still valid for the plugin service;
/// this fallback keeps the market usable instead of reporting "not signed in" while the account
/// panel clearly shows a ChatGPT login. It is only consulted after the adapter declines.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginServiceAuthFallback {
    pub backend_origin: String,
    pub account_id: String,
    pub access_token: String,
}

#[tauri3_specta::command]
pub fn plugin_service_auth_fallback() -> Result<Option<PluginServiceAuthFallback>, String> {
    let path = codex_home()?.join("auth.json");
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if value.get("auth_mode").and_then(|mode| mode.as_str()) != Some("chatgpt") {
        return Ok(None);
    }
    let tokens = value.get("tokens").and_then(|tokens| tokens.as_object());
    let account_id = tokens
        .and_then(|tokens| tokens.get("account_id"))
        .and_then(|id| id.as_str())
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let access_token = tokens
        .and_then(|tokens| tokens.get("access_token"))
        .and_then(|token| token.as_str())
        .map(str::trim)
        .filter(|token| !token.is_empty());
    match (account_id, access_token) {
        (Some(account_id), Some(access_token)) => Ok(Some(PluginServiceAuthFallback {
            backend_origin: "https://chatgpt.com".to_string(),
            account_id: account_id.to_string(),
            access_token: access_token.to_string(),
        })),
        _ => Ok(None),
    }
}
