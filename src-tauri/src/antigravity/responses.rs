use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::AppHandle;
use tiny_http::{Header, Request, Response, StatusCode};

use super::{Turn, TurnEvent, catalog, start_turn};
use crate::bridge::{ChatResponsesStream, STREAM_HARD_TIMEOUT, STREAM_IDLE_TIMEOUT, chat_to_responses};

const KEEP_ALIVE: Duration = Duration::from_secs(2);
static ACTIVE_TURNS: AtomicUsize = AtomicUsize::new(0);

struct TurnSlot;

impl TurnSlot {
    fn try_acquire() -> Option<Self> {
        ACTIVE_TURNS
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |count| (count < 2).then_some(count + 1))
            .ok()
            .map(|_| Self)
    }
}

impl Drop for TurnSlot {
    fn drop(&mut self) {
        ACTIVE_TURNS.fetch_sub(1, Ordering::Relaxed);
    }
}

fn clipped(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_owned()
    } else {
        format!("{}…[truncated]", text.chars().take(limit).collect::<String>())
    }
}

/// A compact, plain-text record of one historical tool item. These are context, never wire-level
/// tool outputs: only the contiguous outputs at the end may drive the pending MCP call.
fn historical_tool_text(item: &Value) -> Option<String> {
    let kind = item["type"].as_str()?;
    match kind {
        "function_call" | "custom_tool_call" => {
            let name = item["name"].as_str().unwrap_or("tool");
            let arguments = item
                .get("arguments")
                .or_else(|| item.get("input"))
                .map(|value| match value {
                    Value::String(text) => text.clone(),
                    value => value.to_string(),
                })
                .unwrap_or_default();
            Some(format!("Earlier tool call {name}: {}", clipped(&arguments, 800)))
        }
        "function_call_output" | "custom_tool_call_output" => {
            let output = match &item["output"] {
                Value::String(text) => text.clone(),
                value if !value.is_null() => value.to_string(),
                _ => String::new(),
            };
            Some(format!("Earlier tool result: {}", clipped(&output, 800)))
        }
        _ => None,
    }
}

/// A compaction summary is the only surviving record of turns the engine dropped. Without it the
/// next provider starts after the summary with no account of what came before.
fn compaction_text(item: &Value) -> Option<String> {
    let kind = item["type"].as_str()?;
    if !matches!(kind, "compaction" | "compaction_summary") {
        return None;
    }
    for pointer in ["/summary", "/text", "/content"] {
        if let Some(text) = item.pointer(pointer).and_then(Value::as_str).filter(|text| !text.trim().is_empty()) {
            return Some(format!("Earlier conversation summary:\n{}", clipped(text, 8_000)));
        }
    }
    None
}

fn has_codex_tools(body: &Value) -> bool {
    body["tools"].as_array().is_some_and(|tools| !tools.is_empty())
}

/// Antigravity exposes native file and terminal actions that the bridge deliberately cancels.
/// State the only valid execution path explicitly; otherwise models can answer from memory or
/// attempt a native action instead of calling the Codex-hosted MCP tools.
fn prepend_tool_policy(body: &Value, prompt: &mut Vec<Value>) {
    if !has_codex_tools(body) {
        return;
    }
    prompt.insert(
        0,
        json!({"type":"text", "text":concat!(
            "Codex host tool policy:\n",
            "- The `codex-tools` MCP server exposes the host's file, shell, patch, connector, and verification tools.\n",
            "- When the request requires reading or changing files, running commands or tests, inspecting local state, or using a connected capability, you must call the relevant `codex-tools` tool and wait for its result.\n",
            "- Do not use Antigravity-native file, terminal, or browser tools; they are disabled in this environment.\n",
            "- Never claim that an action or verification succeeded unless the corresponding `codex-tools` call returned a successful result.\n",
            "- Answer directly without a tool when the conversation already contains everything needed."
        )}),
    );
}

fn request_prompt(body: &Value) -> Result<Vec<Value>, &'static str> {
    // Gemini runs inside the shared Codex router and must receive the same host-tool contract as
    // every other routed model.
    let mut prompt = vec![json!({"type":"text", "text":concat!(
        "You are answering in an existing conversation. The labeled messages below are its history. ",
        "Reply to the latest user message. Use the supplied context and follow the Codex host tool policy when present."
    )})];
    prepend_tool_policy(body, &mut prompt);
    if let Some(instructions) = body["instructions"].as_str().filter(|text| !text.trim().is_empty()) {
        prompt.push(json!({"type":"text", "text":format!("System instructions:\n{instructions}")}));
    }
    let input = &body["input"];
    if let Some(text) = input.as_str().filter(|text| !text.trim().is_empty()) {
        prompt.push(json!({"type":"text", "text":text}));
        return Ok(prompt);
    }
    let messages = input.as_array().ok_or("Antigravity expects a conversation or a text prompt.")?;
    let last_user = messages
        .iter()
        .rposition(|message| message["role"] == "user")
        .ok_or("Antigravity needs a user message in the conversation.")?;
    // The tail of the request is the currently suspended MCP call. Its outputs go through
    // `tool_results`, not the prompt, so exclude exactly that contiguous block here.
    let mut trailing_start = messages.len();
    while trailing_start > 0
        && matches!(
            messages[trailing_start - 1]["type"].as_str(),
            Some("function_call_output" | "custom_tool_call_output")
        )
    {
        trailing_start -= 1;
    }
    for (index, message) in messages.iter().enumerate() {
        let item_type = message["type"].as_str();
        if index < trailing_start {
            if let Some(text) = compaction_text(message) {
                prompt.push(json!({"type":"text", "text":text}));
                continue;
            }
            if let Some(text) = historical_tool_text(message) {
                prompt.push(json!({"type":"text", "text":text}));
                continue;
            }
        }
        if !matches!(item_type, None | Some("message")) {
            continue;
        }
        let role = match message["role"].as_str() {
            Some("user") if index == last_user => "Latest user message",
            Some("user") => "Earlier user message",
            Some("assistant") => "Earlier assistant reply",
            _ => continue,
        };
        let content = &message["content"];
        if let Some(text) = content.as_str() {
            prompt.push(json!({"type":"text", "text":format!("{role}:\n{text}")}));
            continue;
        }
        let Some(parts) = content.as_array() else { continue };
        prompt.push(json!({"type":"text", "text":format!("{role}:")}));
        for part in parts {
            match part["type"].as_str() {
                Some("input_text" | "output_text" | "text") => {
                    if let Some(text) = part["text"].as_str() {
                        prompt.push(json!({"type":"text", "text":text}));
                    }
                }
                Some("input_image") => {
                    let inline = part["image_url"]
                        .as_str()
                        .and_then(|value| value.strip_prefix("data:"))
                        .and_then(|value| value.split_once(";base64,"))
                        .filter(|(mime, data)| {
                            matches!(*mime, "image/png" | "image/jpeg" | "image/webp" | "image/gif") && !data.is_empty()
                        });
                    if let Some((mime, data)) = inline {
                        prompt.push(json!({"type":"image", "mimeType":mime,"data":data}));
                    } else if index == last_user {
                        return Err("Antigravity requires an inline image attachment, not an image URL.");
                    }
                }
                Some("input_file" | "input_audio") if index == last_user => {
                    return Err("Antigravity supports text and inline images. Attach other content as text instead.");
                }
                _ => {}
            }
        }
    }
    Ok(prompt)
}

/// Number of visible user turns in the full Codex history. The bridge uses it to detect that a
/// conversation gained turns while another provider was active; a reused Antigravity session
/// would otherwise miss those turns entirely.
fn history_user_count(body: &Value) -> usize {
    let input = &body["input"];
    if input.as_str().is_some() {
        return 1;
    }
    let Some(messages) = input.as_array() else { return 0 };
    messages
        .iter()
        .filter(|message| {
            message["role"].as_str() == Some("user") && matches!(message["type"].as_str(), None | Some("message"))
        })
        .count()
}

/// The new user turn only. A reused ACP session already owns the earlier turns; resending the
/// whole history would duplicate it inside Antigravity's own context.
fn latest_user_prompt(body: &Value) -> Option<Vec<Value>> {
    let input = &body["input"];
    if let Some(text) = input.as_str().filter(|text| !text.trim().is_empty()) {
        let mut prompt = vec![json!({"type":"text", "text":text})];
        prepend_tool_policy(body, &mut prompt);
        return Some(prompt);
    }
    let messages = input.as_array()?;
    let latest = messages.iter().rev().find(|message| {
        matches!(message["role"].as_str(), Some("user")) && matches!(message["type"].as_str(), None | Some("message"))
    })?;
    let content = &latest["content"];
    if let Some(text) = content.as_str().filter(|text| !text.trim().is_empty()) {
        let mut prompt = vec![json!({"type":"text", "text":text})];
        prepend_tool_policy(body, &mut prompt);
        return Some(prompt);
    }
    let parts = content.as_array()?;
    let mut blocks = Vec::new();
    for part in parts {
        match part["type"].as_str() {
            Some("input_text" | "output_text" | "text") => {
                if let Some(text) = part["text"].as_str().filter(|text| !text.is_empty()) {
                    blocks.push(json!({"type":"text", "text":text}));
                }
            }
            Some("input_image") => {
                let inline = part["image_url"]
                    .as_str()
                    .and_then(|value| value.strip_prefix("data:"))
                    .and_then(|value| value.split_once(";base64,"))
                    .filter(|(mime, data)| {
                        matches!(*mime, "image/png" | "image/jpeg" | "image/webp" | "image/gif") && !data.is_empty()
                    })?;
                blocks.push(json!({"type":"image", "mimeType":inline.0, "data":inline.1}));
            }
            Some("input_file" | "input_audio") => return None,
            _ => {}
        }
    }
    if blocks.is_empty() {
        return None;
    }
    prepend_tool_policy(body, &mut blocks);
    Some(blocks)
}

fn tool_results(body: &Value) -> Vec<Value> {
    // The Router replays whole Codex history. Only the contiguous tool outputs at the *end* of a
    // request belong to the currently suspended MCP call; forwarding every historical output
    // would make a later user message look like a stale tool continuation.
    let Some(input) = body["input"].as_array() else { return Vec::new() };
    input
        .iter()
        .rev()
        .take_while(|item| matches!(item["type"].as_str(), Some("function_call_output" | "custom_tool_call_output")))
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .filter_map(|item| {
            let call_id = item["call_id"].as_str()?.to_owned();
            let output = match &item["output"] {
                Value::String(text) => text.clone(),
                value if !value.is_null() => serde_json::to_string(value).ok()?,
                _ => String::new(),
            };
            Some(json!({"callId":call_id, "output":output}))
        })
        .collect()
}

fn tool_definitions(body: &Value) -> Vec<Value> {
    body["tools"].as_array().cloned().unwrap_or_default()
}

fn tool_call_fields(tool_call: &Value) -> Option<(String, String, String, Option<String>, bool)> {
    let call_id = tool_call.get("callId").or_else(|| tool_call.get("toolCallId")).and_then(Value::as_str)?.to_owned();
    let name = tool_call.get("name").and_then(Value::as_str)?.to_owned();
    let arguments = tool_call
        .get("arguments")
        .or_else(|| tool_call.get("rawInput"))
        .map(|value| match value {
            Value::String(text) => text.clone(),
            value => serde_json::to_string(value).unwrap_or_else(|_| "{}".into()),
        })
        .unwrap_or_else(|| "{}".into());
    let namespace = tool_call["namespace"].as_str().map(str::to_owned);
    Some((call_id, name, arguments, namespace, tool_call["custom"].as_bool() == Some(true)))
}

fn tool_response(id: &str, call_id: &str, name: &str, arguments: &str, namespace: Option<&str>, custom: bool) -> Value {
    let output = if custom {
        let input = serde_json::from_str::<Value>(arguments)
            .ok()
            .and_then(|value| value["input"].as_str().map(str::to_owned))
            .unwrap_or_else(|| arguments.to_owned());
        json!({"id":format!("ctc_{call_id}"), "type":"custom_tool_call", "status":"completed",
            "call_id":call_id, "name":name, "input":input})
    } else {
        json!({"id":format!("fc_{call_id}"), "type":"function_call", "status":"completed",
            "call_id":call_id, "name":name, "arguments":arguments})
    };
    let mut response = json!({
        "id":id, "object":"response", "status":"completed", "error":Value::Null,
        "output":[output],
        "model":Value::Null, "usage":Value::Null
    });
    if let Some(namespace) = namespace {
        response["output"][0]["namespace"] = json!(namespace);
    }
    response
}

fn reply_json(request: Request, status: u16, value: &Value) -> Result<(), String> {
    request
        .respond(
            Response::from_data(value.to_string())
                .with_status_code(StatusCode(status))
                .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
        )
        .map_err(|error| error.to_string())
}

fn error_reply(request: Request, status: u16, kind: &str, message: &str) -> Result<(), String> {
    reply_json(request, status, &json!({"error":{"type":kind,"message":message}}))
}

fn finish_reason(stop_reason: &str) -> &str {
    match stop_reason {
        "max_tokens" => "length",
        "refusal" => "content_filter",
        _ => "stop",
    }
}

struct TurnUpdates {
    turn: Turn,
    deadline: Instant,
    last_update: Instant,
}

impl TurnUpdates {
    fn new(turn: Turn) -> Self {
        let now = Instant::now();
        Self { turn, deadline: now + STREAM_HARD_TIMEOUT, last_update: now }
    }

    fn wait_for_event(&mut self) -> Option<TurnEvent> {
        let now = Instant::now();
        let idle_deadline = self.last_update + STREAM_IDLE_TIMEOUT;
        let deadline = self.deadline.min(idle_deadline);
        if let Some(message) = wait_failure(now, idle_deadline, self.deadline) {
            return Some(TurnEvent::Error { message: message.into() });
        }
        match self.turn.events.recv_timeout(KEEP_ALIVE.min(deadline - now)) {
            Ok(event) => {
                self.last_update = Instant::now();
                Some(event)
            }
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(TurnEvent::Error {
                message: "antigravity_bridge_exited: Local ACP bridge closed before completion.".into(),
            }),
        }
    }
}

fn wait_failure(now: Instant, idle: Instant, hard: Instant) -> Option<&'static str> {
    if now >= hard {
        Some("antigravity_run_deadline: Local Antigravity request run limit reached.")
    } else if now >= idle {
        Some("antigravity_wait_deadline: Local Antigravity bridge wait limit reached.")
    } else {
        None
    }
}

fn stream_events(mut writer: impl Write, mut next: impl FnMut() -> Option<TurnEvent>) -> io::Result<()> {
    writer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nTransfer-Encoding: chunked\r\n\r\n")?;
    writer.flush()?;
    let mut translator = ChatResponsesStream::new();
    loop {
        let event = next();
        let finished = matches!(event, Some(TurnEvent::Done { .. } | TurnEvent::Error { .. }));
        let payload = match event {
            Some(TurnEvent::Delta { text }) => Some(json!({"choices":[{"delta":{"content":text}}]})),
            Some(TurnEvent::Done { stop_reason }) => {
                Some(json!({"choices":[{"delta":{},"finish_reason":finish_reason(&stop_reason)}]}))
            }
            Some(TurnEvent::Error { message }) => Some(json!({"error":{"code":"antigravity_error","message":message}})),
            Some(TurnEvent::ToolCall { tool_call }) => {
                let (call_id, name, arguments, namespace, custom) = tool_call_fields(&tool_call)
                    .ok_or_else(|| io::Error::other("Antigravity returned an invalid tool call."))?;
                // Feed the already-tested Chat Completions -> Responses translator a synthetic
                // tool delta. This preserves Codex's strict response.created/item lifecycle for
                // streaming callers without introducing a second wire protocol.
                if custom {
                    let input = serde_json::from_str::<Value>(&arguments)
                        .ok()
                        .and_then(|value| value["input"].as_str().map(str::to_owned))
                        .unwrap_or(arguments);
                    return stream_custom_tool_call(&mut writer, &call_id, &name, namespace.as_deref(), &input);
                }
                return stream_function_tool_call(&mut writer, &call_id, &name, namespace.as_deref(), &arguments);
            }
            Some(TurnEvent::ToolCallUpdate { .. }) | None => None,
        };
        let mut frame = payload.map_or_else(
            || b": antigravity\n\n".to_vec(),
            |payload| translator.translate(format!("data: {payload}\n\n").as_bytes()),
        );
        if finished {
            frame.extend(translator.translate(b"data: [DONE]\n\n"));
        }
        if !frame.is_empty() {
            write!(writer, "{:x}\r\n", frame.len())?;
            writer.write_all(&frame)?;
            writer.write_all(b"\r\n")?;
            writer.flush()?;
        }
        if finished {
            writer.write_all(b"0\r\n\r\n")?;
            return writer.flush();
        }
    }
}

fn write_chunk(writer: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    if bytes.is_empty() {
        return Ok(());
    }
    write!(writer, "{:x}\r\n", bytes.len())?;
    writer.write_all(bytes)?;
    writer.write_all(b"\r\n")?;
    writer.flush()
}

fn stream_custom_tool_call(
    writer: &mut impl Write, call_id: &str, name: &str, namespace: Option<&str>, input: &str,
) -> io::Result<()> {
    let response_id = "antigravity_tool";
    let item_id = format!("ctc_{call_id}");
    let mut item = json!({"id":item_id,"type":"custom_tool_call","status":"completed","call_id":call_id,"name":name,"input":input});
    if let Some(namespace) = namespace {
        item["namespace"] = json!(namespace);
    }
    let frames = [
        (
            "response.created",
            json!({"response":{"id":response_id,"object":"response","status":"in_progress","output":[],"error":Value::Null}}),
        ),
        ("response.output_item.added", json!({"output_index":0,"item":item})),
        ("response.custom_tool_call_input.delta", json!({"item_id":item_id,"output_index":0,"delta":input})),
        ("response.custom_tool_call_input.done", json!({"item_id":item_id,"output_index":0,"input":input})),
        ("response.output_item.done", json!({"output_index":0,"item":item})),
        (
            "response.completed",
            json!({"response":{"id":response_id,"object":"response","status":"completed","output":[item],"error":Value::Null}}),
        ),
    ];
    let mut wire = Vec::new();
    for (sequence, (kind, mut body)) in frames.into_iter().enumerate() {
        body["type"] = json!(kind);
        body["sequence_number"] = json!(sequence);
        wire.extend_from_slice(format!("event: {kind}\ndata: {body}\n\n").as_bytes());
    }
    write_chunk(writer, &wire)?;
    writer.write_all(b"0\r\n\r\n")?;
    writer.flush()
}

fn stream_function_tool_call(
    writer: &mut impl Write, call_id: &str, name: &str, namespace: Option<&str>, arguments: &str,
) -> io::Result<()> {
    let response_id = "antigravity_tool";
    let item_id = format!("fc_{call_id}");
    let mut item = json!({"id":item_id,"type":"function_call","status":"completed","call_id":call_id,"name":name,"arguments":arguments});
    if let Some(namespace) = namespace {
        item["namespace"] = json!(namespace);
    }
    let frames = [
        (
            "response.created",
            json!({"response":{"id":response_id,"object":"response","status":"in_progress","output":[],"error":Value::Null}}),
        ),
        (
            "response.output_item.added",
            json!({"output_index":0,"item":{"id":item_id,"type":"function_call","status":"in_progress","call_id":call_id,"name":name,"arguments":""}}),
        ),
        ("response.function_call_arguments.delta", json!({"item_id":item_id,"output_index":0,"delta":arguments})),
        ("response.function_call_arguments.done", json!({"item_id":item_id,"output_index":0,"arguments":arguments})),
        ("response.output_item.done", json!({"output_index":0,"item":item})),
        (
            "response.completed",
            json!({"response":{"id":response_id,"object":"response","status":"completed","output":[item],"error":Value::Null}}),
        ),
    ];
    let mut wire = Vec::new();
    for (sequence, (kind, mut body)) in frames.into_iter().enumerate() {
        body["type"] = json!(kind);
        body["sequence_number"] = json!(sequence);
        wire.extend_from_slice(format!("event: {kind}\ndata: {body}\n\n").as_bytes());
    }
    write_chunk(writer, &wire)?;
    writer.write_all(b"0\r\n\r\n")?;
    writer.flush()
}

pub(crate) fn respond_to_turn(
    app: Option<&AppHandle>, request: Request, model: &str, body: &Value, trusted_router: bool,
) -> Result<(), String> {
    let authorization = format!("Bearer {}", crate::providers::ROUTER_TOKEN);
    // Codex's local HTTP client may send an Origin header even for a loopback request. The
    // unguessable router bearer is the actual boundary here; rejecting every Origin header made
    // the local conversation engine reject its own Gemini turns with HTTP 403.
    if !trusted_router
        && !request
            .headers()
            .iter()
            .any(|header| header.field.equiv("Authorization") && header.value.as_str() == authorization)
    {
        return error_reply(
            request,
            403,
            "antigravity_forbidden",
            "Antigravity is only available to the local conversation engine.",
        );
    }
    let Some(app) = app.filter(|_| cfg!(target_os = "macos")) else {
        return error_reply(
            request,
            400,
            "antigravity_unavailable",
            "Antigravity is not available on this installation.",
        );
    };
    let known = catalog()["models"].as_array().is_some_and(|models| models.iter().any(|row| row["id"] == model));
    if !known {
        return error_reply(request, 400, "antigravity_model_invalid", "This Antigravity model is not available.");
    }
    let Some(_slot) = TurnSlot::try_acquire() else {
        return error_reply(request, 429, "antigravity_busy", "Antigravity 同时只能运行 2 轮，请等一轮结束后重试。");
    };
    if super::inference_blocked_reason().is_some() {
        return error_reply(
            request,
            400,
            "antigravity_region_unsupported",
            "antigravity_region_unsupported: current account is not eligible for Antigravity in this location.",
        );
    }
    if !super::signed_in() {
        return error_reply(
            request,
            400,
            "antigravity_sign_in_required",
            "请先在「设置 → 大模型 → Antigravity」连接 Google 账号，再重试。",
        );
    }
    let prompt = match request_prompt(body) {
        Ok(prompt) => prompt,
        Err(error) => return error_reply(request, 400, "antigravity_input", error),
    };
    let effort = body.pointer("/reasoning/effort").and_then(Value::as_str).filter(|effort| {
        catalog()["efforts"].as_array().is_some_and(|efforts| efforts.iter().any(|level| level == *effort))
    });
    // One ACP session per Codex thread *and model*. Switching the model starts a fresh Antigravity
    // session (the ACP agent cannot swap model families mid-conversation reliably), so a model
    // change still gets the full history; ordinary turns send only the new user message.
    let session_key = body["prompt_cache_key"]
        .as_str()
        .filter(|key| !key.is_empty() && key.len() <= 200)
        .map(|key| format!("{key}::{model}"));
    let delta_prompt = latest_user_prompt(body);
    let turn = match start_turn(
        app,
        model,
        effort,
        prompt,
        delta_prompt,
        tool_definitions(body),
        tool_results(body),
        session_key.as_deref(),
        history_user_count(body),
    ) {
        Ok(turn) => turn,
        Err(error) => return error_reply(request, 400, "antigravity_unavailable", &error),
    };
    let mut stream = TurnUpdates::new(turn);
    if body["stream"].as_bool() == Some(true) {
        let event_app = app.clone();
        return stream_events(request.into_writer(), move || {
            let event = stream.wait_for_event();
            if let Some(TurnEvent::Error { message }) = &event {
                super::note_inference_error(Some(&event_app), message);
            }
            event
        })
        .map_err(|error| error.to_string());
    }
    let mut text = String::new();
    loop {
        match stream.wait_for_event() {
            Some(TurnEvent::Delta { text: delta }) => text.push_str(&delta),
            Some(TurnEvent::Done { stop_reason }) => {
                let value = json!({"id":stream.turn.id,"choices":[{"message":{"content":text},"finish_reason":finish_reason(&stop_reason)}]});
                return reply_json(request, 200, &chat_to_responses(&value));
            }
            Some(TurnEvent::Error { message }) => {
                super::note_inference_error(Some(app), &message);
                let code = if message.contains("antigravity_region_unsupported") {
                    "antigravity_region_unsupported"
                } else {
                    "antigravity_error"
                };
                return error_reply(request, 400, code, &message);
            }
            Some(TurnEvent::ToolCall { tool_call }) => {
                let Some((call_id, name, arguments, namespace, custom)) = tool_call_fields(&tool_call) else {
                    return error_reply(
                        request,
                        502,
                        "antigravity_tool_protocol",
                        "Antigravity returned an invalid tool call.",
                    );
                };
                return reply_json(
                    request,
                    200,
                    &tool_response(&stream.turn.id, &call_id, &name, &arguments, namespace.as_deref(), custom),
                );
            }
            Some(TurnEvent::ToolCallUpdate { .. }) | None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_antigravity_output_is_neither_a_disconnect_nor_a_sign_in_failure() {
        let start = Instant::now();
        let idle = start + STREAM_IDLE_TIMEOUT;
        let hard = start + STREAM_HARD_TIMEOUT;
        assert_eq!(wait_failure(start + Duration::from_secs(180), idle, hard), None);
        assert!(wait_failure(idle, idle, hard).unwrap().starts_with("antigravity_wait_deadline"));
        assert!(wait_failure(hard, idle, hard).unwrap().starts_with("antigravity_run_deadline"));
    }

    #[test]
    fn replays_visible_history_and_keeps_only_the_pending_tool_output_out_of_the_prompt() {
        let prompt = request_prompt(&json!({"instructions":"Codex internal instructions","input":[
            {"role":"developer","content":"not conversation history"},
            {"role":"user","content":[{"type":"input_text","text":"The project is Orchid."}]},
            {"role":"assistant","content":[{"type":"output_text","text":"I will remember Orchid."}]},
            {"type":"function_call_output","output":"historical tool output"},
            {"role":"user","content":[{"type":"input_text","text":"What is its name?"},{"type":"input_image","image_url":"data:image/png;base64,AQID"}]},
            {"type":"function_call_output","output":"pending tool output"}
        ]})).unwrap();
        let wire = json!(prompt).to_string();
        assert!(wire.contains("The project is Orchid."));
        assert!(wire.contains("I will remember Orchid."));
        assert!(wire.contains("What is its name?"));
        assert!(wire.contains("System instructions"));
        assert!(wire.contains("Codex internal instructions"));
        assert!(wire.contains("historical tool output"));
        assert!(!wire.contains("not conversation history"));
        assert!(!wire.contains("pending tool output"));
        assert_eq!(prompt.last().unwrap(), &json!({"type":"image","mimeType":"image/png","data":"AQID"}));
    }

    #[test]
    fn delta_prompt_is_only_the_latest_user_turn() {
        let delta = latest_user_prompt(&json!({"input":[
            {"role":"user","content":"old question"},
            {"role":"assistant","content":"old answer"},
            {"role":"user","content":[{"type":"input_text","text":"new question"},{"type":"input_image","image_url":"data:image/png;base64,AQID"}]}
        ]})).unwrap();
        let wire = json!(delta).to_string();
        assert!(wire.contains("new question"));
        assert!(wire.contains("image/png"));
        assert!(!wire.contains("old question"));
        assert!(latest_user_prompt(&json!({"input":[{"role":"assistant","content":"only answer"}]})).is_none());
    }

    #[test]
    fn tells_models_to_use_codex_tools_when_host_tools_are_available() {
        let body = json!({
            "tools":[{"type":"function","name":"exec_command","parameters":{"type":"object"}}],
            "input":[{"role":"user","content":"Inspect the project and run the tests."}]
        });
        let prompt = request_prompt(&body).unwrap();
        let opening = prompt[0]["text"].as_str().unwrap();
        assert!(opening.contains("Codex host tool policy"));
        assert!(opening.contains("`codex-tools`"));
        assert!(opening.contains("Do not use Antigravity-native"));

        let delta = latest_user_prompt(&body).unwrap();
        assert!(delta[0]["text"].as_str().unwrap().contains("`codex-tools`"));
        assert!(delta[1]["text"].as_str().unwrap().contains("Inspect the project"));
    }

    #[test]
    fn does_not_force_tool_use_for_an_answerable_conversation() {
        let body = json!({"input":[{"role":"user","content":"Summarize the previous reply."}]});
        let prompt = request_prompt(&body).unwrap();
        assert_eq!(prompt.len(), 2);
        assert!(!prompt.iter().any(|block| {
            block["text"].as_str().is_some_and(|text| text.contains("Codex host tool policy:"))
        }));
        let delta = latest_user_prompt(&body).unwrap();
        assert_eq!(delta, vec![json!({"type":"text","text":"Summarize the previous reply."})]);
    }

    #[test]
    fn keeps_compaction_summaries_and_the_user_tail_attached_to_a_legacy_packet() {
        let prompt = request_prompt(&json!({"input":[
            {"type":"compaction","summary":"The earlier work built Orchid and kept its API stable."},
            {"role":"user","content":"【跨厂商上下文包 v1｜仅含可见对话】\n预算：12000 tokens\n旧摘要"},
            {"role":"user","content":"现在继续。"}
        ]}))
        .unwrap();
        let wire = json!(prompt).to_string();
        assert!(wire.contains("Orchid and kept its API stable"));
        // A legacy packet was concatenated with the real prompt in one ACP user message. Dropping
        // the whole message would drop the reader's words too, so the packet stays readable.
        assert!(wire.contains("跨厂商上下文包"));
        assert!(wire.contains("现在继续"));
    }

    #[test]
    fn refuses_unforwardable_attachments_without_fetching_the_url() {
        let body = json!({"input":[{"role":"user","content":[{"type":"input_image","image_url":"https://example.invalid/image"}]}]});
        assert!(request_prompt(&body).is_err());
    }

    #[test]
    fn preserves_tool_outputs_for_the_pending_mcp_call() {
        let results = tool_results(&json!({"input":[
            {"type":"function_call_output","call_id":"historic","output":"old"},
            {"type":"message","role":"user","content":"new question"},
            {"type":"function_call_output","call_id":"call_function","output":"ok"},
            {"type":"custom_tool_call_output","call_id":"call_custom","output":[{"type":"input_text","text":"patch applied"}]},
        ]}));
        assert_eq!(results.len(), 2);
        assert_eq!(results[0]["callId"], "call_function");
        assert_eq!(results[0]["output"], "ok");
        assert_eq!(results[1]["callId"], "call_custom");
        assert!(results[1]["output"].as_str().unwrap().contains("patch applied"));
    }

    #[test]
    fn returns_custom_and_namespaced_calls_in_the_responses_shape() {
        let custom = tool_response("resp", "call_patch", "apply_patch", r#"{"input":"*** Begin Patch"}"#, None, true);
        assert_eq!(custom["output"][0]["type"], "custom_tool_call");
        assert_eq!(custom["output"][0]["input"], "*** Begin Patch");
        let namespaced =
            tool_response("resp", "call_space", "_find_pages", "{}", Some("mcp__codex_apps__chatgpt_space"), false);
        assert_eq!(namespaced["output"][0]["type"], "function_call");
        assert_eq!(namespaced["output"][0]["namespace"], "mcp__codex_apps__chatgpt_space");
    }

    #[test]
    fn streams_namespaced_function_calls_with_a_complete_responses_lifecycle() {
        let mut wire = Vec::new();
        stream_function_tool_call(&mut wire, "call_space", "_find_pages", Some("mcp__codex_apps__chatgpt_space"), "{}")
            .unwrap();
        let wire = String::from_utf8(wire).unwrap();
        assert!(wire.contains("response.created"));
        assert!(wire.contains("response.function_call_arguments.done"));
        assert!(wire.contains("mcp__codex_apps__chatgpt_space"));
        assert!(wire.contains("response.completed"));
        assert!(wire.ends_with("0\r\n\r\n"));
    }

    #[test]
    fn streams_text_lifecycle_and_flushes_before_the_turn_completes() {
        #[derive(Default)]
        struct Sink {
            bytes: Vec<u8>,
            flushes: usize,
        }
        impl Write for Sink {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                self.bytes.write(bytes)
            }
            fn flush(&mut self) -> io::Result<()> {
                self.flushes += 1;
                Ok(())
            }
        }
        let mut sink = Sink::default();
        let mut events = [
            None,
            Some(TurnEvent::Delta { text: "Gemini reply".into() }),
            Some(TurnEvent::Done { stop_reason: "end_turn".into() }),
        ]
        .into_iter();
        stream_events(&mut sink, || events.next().expect("end of test turn")).unwrap();
        let wire = String::from_utf8(sink.bytes).unwrap();
        assert!(wire.contains(": antigravity"));
        assert!(wire.contains("response.output_item.added"));
        assert!(wire.contains("response.output_text.delta"));
        assert!(wire.contains("Gemini reply"));
        assert!(wire.contains("response.output_item.done"));
        assert!(wire.contains("response.completed"));
        assert!(wire.ends_with("0\r\n\r\n"));
        assert_eq!(sink.flushes, 5);
    }

    #[test]
    fn an_upstream_error_ends_the_turn_without_marking_it_completed() {
        let mut wire = Vec::new();
        stream_events(&mut wire, || Some(TurnEvent::Error { message: "Google refused the turn".into() })).unwrap();
        let wire = String::from_utf8(wire).unwrap();
        assert!(wire.contains("response.failed"));
        assert!(wire.contains("Google refused the turn"));
        assert!(!wire.contains("response.completed"));
    }
}
