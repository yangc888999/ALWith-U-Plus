use std::{fs, path::PathBuf};

const MAX_PROMPT_BYTES: usize = 2 * 1024 * 1024;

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
        assert_eq!(fs::read_to_string(prompt).unwrap(), "# New prompt\n");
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
}
