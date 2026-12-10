/** The editor controller refuses files above this size, so larger previews stay static. */
export const EDITABLE_MARKDOWN_BYTES = 16 * 1024 * 1024

/**
 * The shared editor currently falls back to a static reader at 1 MiB. That cut normal working
 * documents such as a long memory.md out of editing entirely. Keep the safety boundary at the
 * controller's real 16 MiB limit so every document the controller accepts remains editable.
 */
export function patchEditableMarkdownThreshold(source: string): string {
  const before = ">=1048576&&k!=="
  if (source.split(before).length !== 2) {
    throw new Error("Editable Markdown threshold anchor changed or duplicated")
  }
  return source.replace(before, `>=${EDITABLE_MARKDOWN_BYTES}&&k!==`)
}
