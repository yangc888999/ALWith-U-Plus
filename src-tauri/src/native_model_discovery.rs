//! Read the signed-in Codex catalog before ALWith's router and per-session picker narrow it.

use alwith_api::process::HideConsoleExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader, Lines};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct NativeModel {
    pub id: String,
    pub label: String,
    pub efforts: Vec<String>,
    pub default_effort: String,
}

fn visible_model(value: &Value) -> Option<NativeModel> {
    if value["hidden"].as_bool() != Some(false) {
        return None;
    }
    let id = value["model"].as_str()?.trim();
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-._".contains(&byte)) {
        return None;
    }
    let mut seen = BTreeSet::new();
    let efforts: Vec<String> = value["supportedReasoningEfforts"]
        .as_array()?
        .iter()
        .filter_map(|entry| entry["reasoningEffort"].as_str())
        .filter(|effort| !effort.is_empty() && seen.insert(*effort))
        .map(str::to_owned)
        .collect();
    let default_effort = value["defaultReasoningEffort"].as_str()?;
    if !efforts.iter().any(|effort| effort == default_effort) {
        return None;
    }
    let label = value["displayName"].as_str().map(str::trim).filter(|label| !label.is_empty()).unwrap_or(id);
    Some(NativeModel { id: id.into(), label: label.into(), efforts, default_effort: default_effort.into() })
}

async fn send(output: &mut (impl AsyncWrite + Unpin), message: Value) -> Result<(), String> {
    let line = format!("{message}\n");
    output.write_all(line.as_bytes()).await.map_err(|_| "Could not write to Codex model discovery")?;
    output.flush().await.map_err(|_| "Could not flush Codex model discovery".into())
}

async fn request(
    output: &mut (impl AsyncWrite + Unpin), input: &mut Lines<impl AsyncBufRead + Unpin>, id: u64, method: &str,
    params: Value,
) -> Result<Value, String> {
    send(output, json!({"id": id, "method": method, "params": params})).await?;
    while let Some(line) = input.next_line().await.map_err(|_| "Could not read Codex model discovery")? {
        let Ok(mut reply) = serde_json::from_str::<Value>(&line) else { continue };
        if reply["id"].as_u64() != Some(id) {
            continue;
        }
        if let Some(result) = reply.get_mut("result") {
            return Ok(result.take());
        }
        // Do not expose app-server payloads: account/initialize can contain private data.
        return Err(format!("Codex did not complete {method}"));
    }
    Err(format!("Codex stopped before completing {method}"))
}

fn workspace(account: &Value) -> Result<Option<&str>, String> {
    if account["account"]["type"].as_str() != Some("chatgpt") {
        return Err("Sign in to ChatGPT in Codex to refresh its model list".into());
    }
    Ok(account["workspaceRouting"]["chatgptAccountId"].as_str().filter(|id| !id.is_empty()))
}

async fn read_catalog(
    output: &mut (impl AsyncWrite + Unpin), input: &mut Lines<impl AsyncBufRead + Unpin>,
    expected_workspace: Option<&str>,
) -> Result<Vec<NativeModel>, String> {
    request(
        output,
        input,
        1,
        "initialize",
        json!({
            "clientInfo": {"name": "alwith-u", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": true}
        }),
    )
    .await?;
    send(output, json!({"method": "initialized"})).await?;
    let account = request(output, input, 2, "account/read", json!({"refreshToken": false})).await?;
    let workspace_id = workspace(&account)?;
    if expected_workspace.zip(workspace_id).is_some_and(|(expected, actual)| expected != actual) {
        return Err("The Codex account changed while refreshing models".into());
    }
    let mut models = Vec::new();
    let mut seen = BTreeSet::new();
    let mut cursors = BTreeSet::new();
    let mut cursor = None::<String>;
    for id in 3..=22 {
        let page = request(
            output,
            input,
            id,
            "model/list",
            json!({
                "cursor": cursor, "limit": 100, "includeHidden": false
            }),
        )
        .await?;
        let data = page["data"].as_array().ok_or("Codex returned an invalid model list")?;
        models.extend(data.iter().filter_map(visible_model).filter(|model| seen.insert(model.id.clone())));
        match &page["nextCursor"] {
            Value::String(next) if !next.is_empty() && cursors.insert(next.clone()) => cursor = Some(next.clone()),
            Value::Null => {
                let current = request(output, input, id + 1, "account/read", json!({"refreshToken": false})).await?;
                if workspace(&current)? != workspace_id || current["account"] != account["account"] {
                    return Err("The Codex account changed while refreshing models".into());
                }
                return if models.is_empty() { Err("Codex returned no selectable models".into()) } else { Ok(models) };
            }
            _ => return Err("Codex returned an invalid model list cursor".into()),
        }
    }
    Err("Codex model list exceeded the page limit".into())
}

pub(crate) async fn discover(directory: &Path, expected_workspace: Option<&str>) -> Result<Vec<NativeModel>, String> {
    // Deliberately use the bundled binary, not the launcher: the latter injects ALWith's own
    // merged catalog. Keep CODEX_HOME and never copy credentials or start a conversation.
    let mut child = tokio::process::Command::new(crate::runtime::bundled_codex_path())
        .args(["app-server", "--listen", "stdio://", "-c", "model_provider=\"openai\""])
        .current_dir(directory)
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .hide_console()
        .spawn()
        .map_err(|_| "Could not start Codex model discovery")?;
    let mut output = child.stdin.take().ok_or("Codex discovery stdin unavailable")?;
    let mut input = BufReader::new(child.stdout.take().ok_or("Codex discovery stdout unavailable")?).lines();
    let result =
        tokio::time::timeout(Duration::from_secs(15), read_catalog(&mut output, &mut input, expected_workspace)).await;
    let _ = child.kill().await;
    result.map_err(|_| "Codex model discovery timed out".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(workspace: &str) -> Value {
        json!({"account": {"type": "chatgpt"}, "workspaceRouting": {"chatgptAccountId": workspace}})
    }

    fn model(id: &str, hidden: bool) -> Value {
        json!({
            "model": id, "displayName": id, "hidden": hidden, "defaultReasoningEffort": "low",
            "supportedReasoningEfforts": [{"reasoningEffort": "low"}, {"reasoningEffort": "high"}]
        })
    }

    async fn replay(workspace_after: &str, output: &mut Vec<u8>) -> Result<Vec<NativeModel>, String> {
        let messages = [
            json!({"id": 1, "result": {}}),
            json!({"id": 2, "result": account("current")}),
            json!({"method": "account/updated", "params": {}}),
            json!({"id": 3, "result": {"data": [model("gpt-native-a", false), model("internal", true)], "nextCursor": "page-two"}}),
            json!({"id": 4, "result": {"data": [model("gpt-native-a", false), model("gpt-native-b", false)], "nextCursor": null}}),
            json!({"id": 5, "result": account(workspace_after)}),
        ];
        let input = messages.map(|reply| format!("{reply}\n")).concat();
        read_catalog(output, &mut BufReader::new(input.as_bytes()).lines(), Some("current")).await
    }

    #[tokio::test]
    async fn discovery_lists_all_visible_pages_and_keeps_official_efforts() {
        let mut output = Vec::new();
        let result = replay("current", &mut output).await.unwrap();
        assert_eq!(result.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["gpt-native-a", "gpt-native-b"]);
        assert_eq!(result[0].efforts, ["low", "high"]);
        assert_eq!(result[0].default_effort, "low");
        let requests = String::from_utf8(output).unwrap();
        assert!(requests.contains("\"includeHidden\":false"));
        assert!(requests.contains("\"cursor\":\"page-two\""));
    }

    #[tokio::test]
    async fn discovery_discards_in_flight_results_after_workspace_change() {
        assert!(replay("changed", &mut Vec::new()).await.unwrap_err().contains("account changed"));
    }
}
