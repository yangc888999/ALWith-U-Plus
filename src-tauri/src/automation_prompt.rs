use std::{fs, path::PathBuf};

const MAX_PROMPT_BYTES: usize = 2 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

fn resolve_prompt_path(cwd: &str, path: &str) -> Result<PathBuf, String> {
    let root = crate::groups::expand_home(cwd.trim());
    let file = crate::groups::expand_home(path.trim());
    if !root.is_absolute() || !file.is_absolute() {
        return Err("Prompt paths must be absolute".into());
    }
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    if !root.is_dir() {
        return Err("Workspace is not a directory".into());
    }
    let parent = file.parent().ok_or("Prompt file has no parent directory")?;
    let parent = parent.canonicalize().map_err(|error| error.to_string())?;
    if !parent.starts_with(&root) {
        return Err("Prompt file must be inside the workspace".into());
    }
    let name = file.file_name().ok_or("Prompt file name is missing")?;
    let suffix = file.extension().and_then(|value| value.to_str()).map(str::to_lowercase).unwrap_or_default();
    if suffix != "md" && suffix != "markdown" {
        return Err("Prompt file must be Markdown".into());
    }
    let candidate = parent.join(name);
    if candidate.exists() {
        let resolved = candidate.canonicalize().map_err(|error| error.to_string())?;
        if !resolved.starts_with(&root) || !resolved.is_file() {
            return Err("Prompt file must be a regular file inside the workspace".into());
        }
        return Ok(resolved);
    }
    Ok(candidate)
}

/// Saves the Markdown prompt edited directly in the task dialog.
///
/// The file stays the source of truth: every run reads it again. Validating the parent directory
/// and an existing file's resolved path keeps a symlink from escaping the selected workspace.
#[tauri3_specta::command]
pub fn automation_prompt_write(cwd: String, path: String, content: String) -> Result<(), String> {
    if content.trim().is_empty() {
        return Err("The prompt file cannot be empty".into());
    }
    if content.len() > MAX_PROMPT_BYTES {
        return Err("The prompt file is too large".into());
    }
    let file = resolve_prompt_path(&cwd, &path)?;
    fs::write(file, content).map_err(|error| error.to_string())
}

/// Reads the task's Markdown prompt with the same path and size contract as the writer. The
/// generic `read_text_file` command has a different 256 KiB/document-extension policy, so using it
/// here made a valid 300 KiB prompt fail with "只支持读取 markdown 或文本文件" at run time.
#[tauri3_specta::command]
pub fn automation_prompt_read(cwd: String, path: String) -> Result<String, String> {
    let file = resolve_prompt_path(&cwd, &path)?;
    let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_PROMPT_BYTES as u64 {
        return Err("The prompt file is too large".into());
    }
    fs::read_to_string(&file).map_err(|error| error.to_string())
}

fn valid_run_id(run_id: &str) -> bool {
    !run_id.is_empty()
        && run_id.len() <= 80
        && run_id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn read_automation_manifest_at(cwd: &str, run_id: &str) -> Result<String, String> {
    if !valid_run_id(run_id) {
        return Err("Automation run ID is invalid".into());
    }
    let root = crate::groups::expand_home(cwd.trim());
    if !root.is_absolute() {
        return Err("Workspace must be absolute".into());
    }
    let root = root.canonicalize().map_err(|error| format!("Workspace is unavailable: {error}"))?;
    if !root.is_dir() {
        return Err("Workspace is not a directory".into());
    }
    let expected = root.join(".alwith").join("automation").join(run_id).join("result.json");
    let file = expected.canonicalize().map_err(|error| format!("Automation result manifest is missing: {error}"))?;
    if !file.starts_with(&root) || !file.is_file() {
        return Err("Automation result manifest must be a regular file inside the workspace".into());
    }
    let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_MANIFEST_BYTES {
        return Err("Automation result manifest is too large".into());
    }
    fs::read_to_string(&file).map_err(|error| error.to_string())
}

/// Reads this run's Lark result manifest without widening `read_text_file`'s role/document allowlist.
///
/// The path is built here from the workspace and the validated run id, so the renderer cannot ask
/// for an arbitrary JSON file and a copied task keeps using the target machine's workspace.
#[tauri3_specta::command]
pub fn read_automation_manifest(cwd: String, run_id: String) -> Result<String, String> {
    read_automation_manifest_at(&cwd, &run_id)
}

const MAX_RUN_IMAGES: usize = 8;
const MAX_RUN_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
const MAX_RUN_IMAGES_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
const MAX_RUN_IMAGE_DEPTH: usize = 4;

fn collect_run_images(dir: &std::path::Path, depth: usize, out: &mut Vec<PathBuf>) -> Result<(), String> {
    if depth > MAX_RUN_IMAGE_DEPTH {
        return Ok(());
    }
    let entries = fs::read_dir(dir).map_err(|error| error.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let file_type = entry.file_type().map_err(|error| error.to_string())?;
        // Never follow a link: the run directory is agent-writable, and a link could point outside.
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_run_images(&path, depth + 1, out)?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let suffix = path.extension().and_then(|value| value.to_str()).map(str::to_lowercase).unwrap_or_default();
        if matches!(suffix.as_str(), "png" | "jpg" | "jpeg" | "webp") {
            out.push(path);
        }
    }
    Ok(())
}

/// Lists the images the model produced for this run in `.alwith/automation/<runId>/`.
///
/// Unvalidated delivery has no result manifest, so the directory itself is the contract: every
/// regular PNG/JPEG/WebP inside it belongs to this run. The path is rebuilt here from the
/// workspace and the validated run id, links are ignored, and the same size limits as the manifest
/// path apply.
#[tauri3_specta::command]
pub fn automation_run_images(cwd: String, run_id: String) -> Result<Vec<String>, String> {
    if !valid_run_id(&run_id) {
        return Err("Automation run ID is invalid".into());
    }
    let root = crate::groups::expand_home(cwd.trim());
    if !root.is_absolute() {
        return Err("Workspace must be absolute".into());
    }
    let root = root.canonicalize().map_err(|error| format!("Workspace is unavailable: {error}"))?;
    if !root.is_dir() {
        return Err("Workspace is not a directory".into());
    }
    let directory = root.join(".alwith").join("automation").join(&run_id);
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let directory = directory.canonicalize().map_err(|error| error.to_string())?;
    if !directory.starts_with(&root) || !directory.is_dir() {
        return Err("Automation run directory must be inside the workspace".into());
    }
    let mut files = Vec::new();
    collect_run_images(&directory, 0, &mut files)?;
    files.sort();
    let mut images = Vec::new();
    let mut total = 0_u64;
    for file in files {
        if images.len() >= MAX_RUN_IMAGES {
            break;
        }
        let metadata = fs::metadata(&file).map_err(|error| error.to_string())?;
        if metadata.len() > MAX_RUN_IMAGE_BYTES {
            continue;
        }
        total = total.saturating_add(metadata.len());
        if total > MAX_RUN_IMAGES_TOTAL_BYTES {
            break;
        }
        let relative = file.strip_prefix(&directory).map_err(|error| error.to_string())?;
        let relative = relative.to_string_lossy().replace('\\', "/");
        images.push(format!(".alwith/automation/{run_id}/{relative}"));
    }
    Ok(images)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_only_markdown_inside_the_selected_workspace() {
        let root = tempfile::tempdir().unwrap();
        let prompt = root.path().join("daily.md");
        fs::write(&prompt, "old").unwrap();
        automation_prompt_write(
            root.path().to_string_lossy().into(),
            prompt.to_string_lossy().into(),
            "# New prompt\n".into(),
        )
        .unwrap();
        assert_eq!(fs::read_to_string(&prompt).unwrap(), "# New prompt\n");
        assert_eq!(
            automation_prompt_read(root.path().to_string_lossy().into(), prompt.to_string_lossy().into()).unwrap(),
            "# New prompt\n"
        );
    }

    #[test]
    fn rejects_escapes_empty_content_and_non_markdown_files() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_prompt = outside.path().join("outside.md");
        fs::write(&outside_prompt, "outside").unwrap();
        assert!(
            automation_prompt_write(
                root.path().to_string_lossy().into(),
                outside_prompt.to_string_lossy().into(),
                "changed".into(),
            )
            .is_err()
        );
        let text = root.path().join("prompt.txt");
        assert!(
            automation_prompt_write(
                root.path().to_string_lossy().into(),
                text.to_string_lossy().into(),
                "changed".into(),
            )
            .is_err()
        );
        let markdown = root.path().join("prompt.md");
        assert!(
            automation_prompt_write(
                root.path().to_string_lossy().into(),
                markdown.to_string_lossy().into(),
                "  \n".into(),
            )
            .is_err()
        );
        assert!(!markdown.exists());
    }

    #[test]
    fn reads_this_runs_json_manifest() {
        let root = tempfile::tempdir().unwrap();
        let run = root.path().join(".alwith/automation/run-1");
        fs::create_dir_all(&run).unwrap();
        fs::write(run.join("result.json"), r#"{"runId":"run-1","status":"ready","text":"ok","images":[]}"#).unwrap();
        assert_eq!(
            read_automation_manifest_at(&root.path().to_string_lossy(), "run-1").unwrap(),
            r#"{"runId":"run-1","status":"ready","text":"ok","images":[]}"#
        );
    }

    #[test]
    fn rejects_traversal_missing_and_outside_manifests() {
        let root = tempfile::tempdir().unwrap();
        assert!(read_automation_manifest_at(&root.path().to_string_lossy(), "../..").is_err());
        assert!(read_automation_manifest_at(&root.path().to_string_lossy(), "run-missing").is_err());

        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("result.json"), "{}").unwrap();
        let run = root.path().join(".alwith/automation/run-link");
        fs::create_dir_all(&run).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path().join("result.json"), run.join("result.json")).unwrap();
            assert!(read_automation_manifest_at(&root.path().to_string_lossy(), "run-link").is_err());
        }
    }

    #[test]
    fn lists_only_regular_images_inside_this_runs_directory() {
        let root = tempfile::tempdir().unwrap();
        let run = root.path().join(".alwith/automation/run-1");
        fs::create_dir_all(run.join("sub")).unwrap();
        fs::write(run.join("a.png"), b"x").unwrap();
        fs::write(run.join("note.txt"), b"not an image").unwrap();
        fs::write(run.join("sub/b.webp"), b"x").unwrap();
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("outside.png"), b"x").unwrap();
            std::os::unix::fs::symlink(outside.path().join("outside.png"), run.join("linked.png")).unwrap();
        }
        assert_eq!(
            automation_run_images(root.path().to_string_lossy().into(), "run-1".into()).unwrap(),
            vec![".alwith/automation/run-1/a.png".to_string(), ".alwith/automation/run-1/sub/b.webp".to_string()]
        );
    }

    #[test]
    fn a_missing_run_directory_yields_no_images() {
        let root = tempfile::tempdir().unwrap();
        assert!(automation_run_images(root.path().to_string_lossy().into(), "run-missing".into()).unwrap().is_empty());
    }
}
