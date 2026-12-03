//! Per-project `memory.md`: created when a project chat starts, appended after every turn.
//!
//! Kept native (instead of the frontend fs adapter) because the project directory is outside
//! the asset protocol scope and the write must work even when the file tree has never opened.
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

const HEADER: &str = "# 项目记忆\n\n> 本文件由 ALWith U⁺ 自动维护：新建项目会话时创建，每轮对话结束后追加记录。\n\n";

fn memory_path(root: &str) -> Result<PathBuf, String> {
    let directory = Path::new(root);
    if !directory.is_dir() {
        return Err(format!("project directory does not exist: {root}"));
    }
    Ok(directory.join("memory.md"))
}

fn history_path(root: &str) -> Result<PathBuf, String> {
    let directory = Path::new(root);
    if !directory.is_dir() {
        return Err(format!("project directory does not exist: {root}"));
    }
    Ok(directory.join("history.md"))
}

fn ensure_file(path: &Path) -> Result<bool, String> {
    if path.exists() {
        return Ok(false);
    }
    fs::write(path, HEADER).map_err(|error| error.to_string())?;
    Ok(true)
}

/// Creates `memory.md` when missing. Returns `true` when the file was created by this call.
fn ensure_project_memory(root: &str) -> Result<bool, String> {
    let path = memory_path(root)?;
    ensure_file(&path)
}

#[tauri3_specta::command]
pub async fn project_memory_ensure(root: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_project_memory(&root))
        .await
        .map_err(|error| format!("project memory task failed: {error}"))?
}

struct TurnMarkerSpan<'a> {
    start: usize,
    end: usize,
    marker: &'a str,
}

/// Returns every turn marker, including the old U+2063 form and the current HTML comment form.
fn turn_marker_spans(content: &str) -> Vec<TurnMarkerSpan<'_>> {
    const SEP: char = '\u{2063}';
    let mut markers = Vec::new();
    let mut offset = 0;
    while offset < content.len() {
        let html = content[offset..].find("<!-- alwith-turn:").map(|relative| offset + relative);
        let invisible = content[offset..].find(SEP).map(|relative| offset + relative);
        let start = match (html, invisible) {
            (Some(html), Some(invisible)) => html.min(invisible),
            (Some(html), None) => html,
            (None, Some(invisible)) => invisible,
            (None, None) => break,
        };
        if html == Some(start) {
            let rest = &content[start..];
            let Some(relative_end) = rest.find("-->") else {
                break;
            };
            let end = start + relative_end + 3;
            markers.push(TurnMarkerSpan { start, end, marker: &content[start..end] });
            offset = end;
            continue;
        }
        let rest = &content[start..];
        let inner = &rest[SEP.len_utf8()..];
        if inner.starts_with("alwith-turn:")
            && let Some(relative_end) = inner.find(SEP)
        {
            let end = start + SEP.len_utf8() + relative_end + SEP.len_utf8();
            markers.push(TurnMarkerSpan { start, end, marker: &content[start..end] });
            offset = end;
        } else {
            offset = start + SEP.len_utf8();
        }
    }
    markers
}

/// The idempotency marker a turn block carries, when present.
fn turn_marker(block: &str) -> Option<&str> {
    turn_marker_spans(block).first().map(|span| span.marker)
}

fn line_end(content: &str, start: usize) -> usize {
    content[start..].find('\n').map_or(content.len(), |relative| start + relative)
}

fn next_nonempty_line_start(content: &str, from: usize) -> Option<usize> {
    let mut index = from;
    while index < content.len() {
        let end = line_end(content, index);
        if !content[index..end].trim().is_empty() {
            return Some(index);
        }
        index = end.saturating_add(1);
    }
    None
}

fn is_entry_title_line(content: &str, start: usize) -> bool {
    let line = content[start..line_end(content, start)].trim();
    let candidate = line.strip_prefix("**").unwrap_or(line);
    let bytes = candidate.as_bytes();
    bytes.len() >= 10
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes[10] == b' '
}

/// Old turn blocks put the marker at the end. Find their heading so the archive starts at the
/// whole turn, not at the trailing marker line. New blocks already start with the marker.
fn marker_block_start(content: &str, marker: &TurnMarkerSpan<'_>) -> usize {
    if let Some(next) = next_nonempty_line_start(content, marker.end)
        && is_entry_title_line(content, next)
    {
        return marker.start;
    }
    let window_start = marker.start.saturating_sub(256 * 1024);
    let mut last_title = None;
    let mut index = window_start;
    while index < marker.start {
        if is_entry_title_line(content, index) {
            last_title = Some(index);
        }
        index = line_end(content, index).saturating_add(1);
    }
    last_title.unwrap_or(marker.start)
}

/// The tail beginning at the first turn that has not been archived yet.
fn unarchived_tail<'a>(memory: &'a str, history: &str) -> Option<&'a str> {
    // Build the archived-marker set once. Scanning the whole history for every marker made a
    // compression on an old, large project quadratic on the low-end machines this app supports.
    let archived: HashSet<&str> = turn_marker_spans(history).into_iter().map(|span| span.marker).collect();
    turn_marker_spans(memory)
        .into_iter()
        .find(|marker| !archived.contains(marker.marker))
        .map(|marker| &memory[marker_block_start(memory, &marker)..])
}

/// Archives uncompressed turns into `<root>/history.md` before a compression.
///
/// The first archive is an exact copy of `memory.md`, so no text is lost before the agent rewrites
/// it. Later archives append only the tail whose turn markers are absent from `history.md`; the
/// already-compressed summary is not copied again. The timestamp is retained in the command shape
/// for existing callers and diagnostics, but the history itself stays raw text.
fn snapshot_project_memory(root: &str, _timestamp: &str) -> Result<(), String> {
    let path = memory_path(root)?;
    ensure_file(&path)?;
    let content = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    let history = history_path(root)?;
    if !history.exists() || fs::metadata(&history).map_err(|error| error.to_string())?.len() == 0 {
        fs::write(&history, &content).map_err(|error| error.to_string())?;
        return Ok(());
    }
    let existing = fs::read_to_string(&history).map_err(|error| error.to_string())?;
    let Some(tail) = unarchived_tail(&content, &existing) else {
        return Ok(());
    };
    let mut file = OpenOptions::new().create(true).append(true).open(&history).map_err(|error| error.to_string())?;
    if !existing.ends_with('\n') {
        file.write_all(b"\n").map_err(|error| error.to_string())?;
    }
    if !existing.ends_with("\n\n") {
        file.write_all(b"\n").map_err(|error| error.to_string())?;
    }
    file.write_all(tail.as_bytes()).map_err(|error| error.to_string())?;
    if !tail.ends_with('\n') {
        file.write_all(b"\n").map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri3_specta::command]
pub async fn project_memory_snapshot(root: String, timestamp: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || snapshot_project_memory(&root, &timestamp))
        .await
        .map_err(|error| format!("project memory task failed: {error}"))?
}

/// Appends a Markdown block to `memory.md`, creating the file (and header) when missing.
///
/// The same turn can reach this command twice — the main window and the floating chat both observe
/// the conversation, and a relaunch can replay one already recorded. A block that is already in the
/// file is skipped, so a synced project is not written twice in a row for the same turn. A turn
/// archived during a previous compression is also already durable and must not be revived into
/// the compact live memory during a startup replay.
fn append_project_memory(root: &str, block: &str) -> Result<(), String> {
    let path = memory_path(root)?;
    ensure_file(&path)?;
    if let Some(marker) = turn_marker(block) {
        if fs::read_to_string(&path).is_ok_and(|existing| existing.contains(marker)) {
            return Ok(());
        }
        let history = history_path(root)?;
        if history.is_file() && fs::read_to_string(&history).is_ok_and(|existing| existing.contains(marker)) {
            return Ok(());
        }
    }
    let mut file = OpenOptions::new().create(true).append(true).open(&path).map_err(|error| error.to_string())?;
    writeln!(file, "{}", block.trim_end()).map_err(|error| error.to_string())
}

#[tauri3_specta::command]
pub async fn project_memory_append(root: String, block: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || append_project_memory(&root, &block))
        .await
        .map_err(|error| format!("project memory task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!("alwith-memory-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).expect("temp project");
        directory
    }

    fn turn_block(session: &str, message: &str, text: &str) -> String {
        format!(
            "<!-- alwith-turn:{session}:{message} -->\n\n**2026-01-01 00:00：{text}**\n\n---\n\n用户：{text}\n\n---\n\n助手：ok"
        )
    }

    #[test]
    fn recognizes_both_marker_forms() {
        let invisible = format!("\u{2063}alwith-turn:s:m1\u{2063}");
        assert_eq!(turn_marker(&invisible), Some(invisible.as_str()));
        let html = "<!-- alwith-turn:s:m2 -->";
        assert_eq!(turn_marker(html), Some(html));
    }

    #[test]
    fn trailing_legacy_marker_archives_from_the_turn_heading_not_the_marker() {
        const SEP: char = '\u{2063}';
        let first = format!(
            "**2026-01-01 00:00：first**\n\n---\n\n用户：first body\n\n---\n\n助手：one\n\n---\n\n{SEP}alwith-turn:s:m1{SEP}"
        );
        let second = format!(
            "**2026-01-02 00:00：second**\n\n---\n\n用户：second body\n\n---\n\n助手：two\n\n---\n\n{SEP}alwith-turn:s:m2{SEP}"
        );
        let memory = format!("{first}\n\n---\n\n{second}\n");
        let history = format!("{first}\n");
        let tail = unarchived_tail(&memory, &history).expect("second turn is new");
        assert!(tail.starts_with("**2026-01-02 00:00：second**"));
        assert!(tail.contains("用户：second body"));
        assert!(tail.contains("助手：two"));
    }

    #[test]
    fn ensure_creates_once_and_never_rewrites_existing_memory() {
        let directory = temp_project("idempotent");
        let root = directory.to_string_lossy().to_string();
        assert!(ensure_project_memory(&root).expect("first ensure creates"));
        let after_first = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        // A second visit to the same project must be a no-op.
        assert!(!ensure_project_memory(&root).expect("second ensure is a no-op"));
        assert_eq!(fs::read_to_string(directory.join("memory.md")).expect("memory exists"), after_first);
        append_project_memory(&root, "## 2026-01-01 00:00 · test\n\nhello").expect("append");
        let content = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        assert!(content.starts_with("# 项目记忆"));
        assert!(content.contains("hello"));
        assert_eq!(content.matches("# 项目记忆").count(), 1, "header is written once only");
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn append_creates_the_file_for_a_project_that_never_called_ensure() {
        let directory = temp_project("append-first");
        let root = directory.to_string_lossy().to_string();
        append_project_memory(&root, "first turn").expect("append creates");
        let content = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        assert!(content.starts_with("# 项目记忆"));
        assert!(content.contains("first turn"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn first_snapshot_is_an_exact_copy_and_later_snapshots_append_only_new_turns() {
        let directory = temp_project("snapshot");
        let root = directory.to_string_lossy().to_string();
        ensure_project_memory(&root).expect("ensure");
        append_project_memory(&root, &turn_block("s1", "m1", "first turn")).expect("append first");
        let before = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        snapshot_project_memory(&root, "2026-01-02 09:00").expect("first snapshot");
        let history = fs::read_to_string(directory.join("history.md")).expect("history exists");
        assert_eq!(history, before, "the first archive is the exact pre-compression file");

        // The agent's rewrite replaces the old turn with a summary; later turns are appended raw.
        fs::write(
            directory.join("memory.md"),
            "# 项目记忆\n\n> 本文件由 ALWith U⁺ 自动维护：新建项目会话时创建，每轮对话结束后追加记录。\n\n整理后摘要：保留 first turn。\n"
        ).expect("simulate compression");
        append_project_memory(&root, &turn_block("s1", "m2", "second turn")).expect("append second");
        append_project_memory(&root, &turn_block("s1", "m3", "third turn")).expect("append third");
        snapshot_project_memory(&root, "2026-01-02 10:00").expect("second snapshot");
        let history = fs::read_to_string(directory.join("history.md")).expect("history exists");
        assert_eq!(history.matches("alwith-turn:s1:m1").count(), 1);
        assert_eq!(history.matches("alwith-turn:s1:m2").count(), 1);
        assert_eq!(history.matches("alwith-turn:s1:m3").count(), 1);
        assert!(!history.contains("整理后摘要"), "the live compressed summary is not copied");
        let second_snapshot = history.clone();

        // Repeating without new turns is a no-op, even if the agent rewrites memory again.
        fs::write(directory.join("memory.md"), "# 项目记忆\n\n整理后摘要：second + third。\n").expect("compression");
        snapshot_project_memory(&root, "2026-01-02 11:00").expect("idempotent snapshot");
        assert_eq!(fs::read_to_string(directory.join("history.md")).expect("history exists"), second_snapshot);

        // The next generation archives only its own new turn and keeps all earlier raw turns once.
        append_project_memory(&root, &turn_block("s1", "m4", "fourth turn")).expect("append fourth");
        snapshot_project_memory(&root, "2026-01-02 12:00").expect("third snapshot");
        let history = fs::read_to_string(directory.join("history.md")).expect("history exists");
        assert_eq!(history.matches("alwith-turn:s1:m2").count(), 1);
        assert_eq!(history.matches("alwith-turn:s1:m3").count(), 1);
        assert_eq!(history.matches("alwith-turn:s1:m4").count(), 1);
        assert!(!history.contains("整理后摘要"));
        // The live memory is never touched by archiving.
        let memory = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        assert!(memory.contains("fourth turn"));
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn snapshot_rejects_a_missing_project_directory() {
        let root = "/nonexistent/alwith-project-nowhere";
        assert!(snapshot_project_memory(root, "2026-01-02 09:00").is_err());
    }

    #[test]
    fn the_same_turn_is_never_appended_twice() {
        let directory = temp_project("idempotent-turn");
        let root = directory.to_string_lossy().to_string();
        let block = "## 2026-01-01 00:00 · chat\n\nhello\n\n<!-- alwith-turn:s1:m7 -->";
        append_project_memory(&root, &block).expect("first append");
        append_project_memory(&root, &block).expect("duplicate append is a no-op");
        let content = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        assert_eq!(content.matches("hello").count(), 1, "one turn, one block");
        assert_eq!(content.matches("alwith-turn:s1:m7").count(), 1);
        let _ = fs::remove_dir_all(&directory);
    }

    #[test]
    fn archived_turn_is_not_reintroduced_by_a_later_replay() {
        let directory = temp_project("archived-turn");
        let root = directory.to_string_lossy().to_string();
        let block = turn_block("s1", "m7", "already archived");
        ensure_project_memory(&root).expect("ensure");
        fs::write(directory.join("history.md"), format!("# history\n\n{block}\n")).expect("history");
        fs::write(directory.join("memory.md"), "# 项目记忆\n\n整理后的摘要。\n").expect("compact memory");

        append_project_memory(&root, &block).expect("replayed append");

        let memory = fs::read_to_string(directory.join("memory.md")).expect("memory exists");
        assert!(!memory.contains("already archived"));
        let _ = fs::remove_dir_all(&directory);
    }
}
