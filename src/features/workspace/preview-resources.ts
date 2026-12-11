import type { PreviewResource } from "@alwith/module-editor/previews"
import { containsPath, dirname, type FileSystem, normalizePath } from "@alwith/module-fs"

const mimeTypes: Record<string, string> = {
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  ogg: "audio/ogg"
}
/** Native FS remains the authority for canonical and symlink boundaries. */
export async function resolvePreviewResource(
  fs: FileSystem,
  root: string,
  documentPath: string,
  reference: string
): Promise<PreviewResource> {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(reference)) throw new Error("Preview resource must be a local project file")
  const decoded = decodeURIComponent(reference.split(/[?#]/, 1)[0])
  const path = normalizePath(decoded.startsWith("/") ? `${root}/${decoded}` : `${dirname(documentPath)}/${decoded}`)
  if (!containsPath(root, documentPath) || !containsPath(root, path))
    throw new Error("Preview resource is outside the project")
  const bytes = await fs.readFile(path)
  const extension = path.split(".").at(-1)?.toLowerCase() ?? ""
  return { bytes, path, mimeType: mimeTypes[extension] ?? "application/octet-stream" }
}

/**
 * Toggles the document comment column.
 *
 * That column belongs to the drive module (collapsed it renders `comment-rail`, expanded it renders
 * `comment-drawer`), and the module exposes no visibility prop — so the toggle drives its own DOM:
 * the rail's button expands, the drawer's header button collapses. Structural selectors are used on
 * purpose: the buttons' accessible labels are localized by the module.
 */
function collapseCommentColumn(root: ParentNode = document): boolean {
  const drawer = root.querySelector('[data-testid="comment-drawer"]')
  if (drawer === null) return false
  const collapse = drawer.querySelector(":scope > div:first-child > button:first-child")
  if (collapse instanceof HTMLElement) {
    collapse.click()
    return true
  }
  return false
}

/** Opens the Drive comment drawer from its normally hidden rail button. */
function expandCommentColumn(root: ParentNode = document): boolean {
  const rail = root.querySelector('[data-testid="comment-rail"]')
  if (!(rail instanceof HTMLElement)) return false
  rail.click()
  return true
}

const COMMENTS_SEEN_PREFIX = "alwith:comments-seen:"

/** Applies the column switch without changing the reader's saved preference. */
export function applyCommentsVisibility(hidden: boolean): void {
  if (hidden) collapseCommentColumn()
  // The CSS rule keys off this attribute, so the column disappears even though the drive module
  // keeps it mounted.
  document.documentElement.dataset.commentsHidden = hidden ? "true" : "false"
}

/** Number of comments this file had the last time its drawer was opened. */
export function commentsSeen(path: string | null): number {
  if (path === null) return 0
  try {
    return Math.max(0, Number(localStorage.getItem(`${COMMENTS_SEEN_PREFIX}${path}`)) || 0)
  } catch {
    return 0
  }
}

export function markCommentsSeen(path: string | null, count: number): void {
  if (path === null) return
  try {
    localStorage.setItem(`${COMMENTS_SEEN_PREFIX}${path}`, String(Math.max(0, Math.trunc(count))))
  } catch {
    // Read state is a convenience; a full storage quota must not break the preview.
  }
}

export function openCommentsColumn(): void {
  applyCommentsVisibility(false)
  expandCommentColumn()
}
