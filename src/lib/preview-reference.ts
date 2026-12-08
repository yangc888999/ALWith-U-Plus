import type { Session } from "@alwith/api"

/**
 * The preview reference is injected into the prompt so the agent knows which file the user is
 * talking about. The engine stores that prompt verbatim, so history would otherwise show the whole
 * title, absolute path and two-line explanation above every message.
 *
 * Display keeps the reference but reduces it to one line: the full path stays in the model request
 * and in the composer chip's tooltip, never in the transcript.
 */
const PATTERN = /^【当前预览文档】([^\n]+)\n([^\n]+)\n（下面这条消息针对预览中打开的该文档\/内容）\s*$/u

export interface PreviewReference {
  title: string
  path: string
}

export function parsePreviewReference(text: string): PreviewReference | null {
  const match = PATTERN.exec(text.trim())
  if (match === null) return null
  const title = match[1].trim()
  const path = match[2].trim()
  return title && path ? { title, path } : null
}

const HREF_PREFIX = "alwith-file:"

/** The absolute path behind a transcript reference link, or null for every other link. */
export function previewReferencePath(href: string): string | null {
  if (!href.startsWith(HREF_PREFIX)) return null
  return decodeURIComponent(href.slice(HREF_PREFIX.length))
}

/** A link the chat renderer turns into a compact pill; clicking it opens the file in the workspace. */
export function previewReferenceLink(reference: PreviewReference): string {
  const label = reference.title.replace(/[\\[\]]/g, "\\$&")
  return `[${label}](${HREF_PREFIX}${encodeURIComponent(reference.path)})`
}

export function compactPreviewReference(text: string): string {
  const reference = parsePreviewReference(text)
  return reference === null ? text : previewReferenceLink(reference)
}

/** Rewrites only the reference blocks; every other item keeps its identity so memoized views stay put. */
export function compactPreviewReferences(items: Session["items"]): Session["items"] {
  let changed = false
  const next = items.map((item) => {
    if (item.kind !== "user") return item
    let touched = false
    const content = item.content.map((block) => {
      if (block.type !== "text" || typeof block.text !== "string") return block
      const text = compactPreviewReference(block.text)
      if (text === block.text) return block
      touched = true
      return { ...block, text }
    })
    if (!touched) return item
    changed = true
    return { ...item, content }
  })
  return changed ? next : items
}