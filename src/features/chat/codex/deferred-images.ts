import { isImage, type Session } from "@alwith/api"

/** Keep the latest turns visually rich while avoiding eager decoding of old attachments. */
export const RECENT_IMAGE_TURNS = 3

const IMAGE_PLACEHOLDER_MARKER = "#alwith-deferred-image="
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

// Base64 is retained only for the lightbox, so an unbounded count turns a long image-heavy chat
// into a second in-memory transcript. Bound bytes as well as entries; an evicted item stays a
// harmless thumbnail and can be loaded again from the persisted session when the chat is reopened.
const MAX_DEFERRED_IMAGES = 96
const MAX_DEFERRED_IMAGE_BYTES = 48 * 1024 * 1024
const deferredImages = new Map<string, { data: string; mimeType: string; bytes: number }>()
let deferredImageBytes = 0

function rememberDeferredImage(key: string, image: { data: string; mimeType: string }): void {
  // Refresh insertion order so the least-recently used image is evicted first. Unlike the old
  // global clear-on-session-switch, switching back to a chat keeps its lightbox payloads.
  const bytes = image.data.length
  const previous = deferredImages.get(key)
  if (previous) deferredImageBytes -= previous.bytes
  deferredImages.delete(key)
  deferredImages.set(key, { ...image, bytes })
  deferredImageBytes += bytes
  while (deferredImages.size > MAX_DEFERRED_IMAGES || deferredImageBytes > MAX_DEFERRED_IMAGE_BYTES) {
    const oldest = deferredImages.keys().next().value
    if (oldest === undefined) break
    const removed = deferredImages.get(oldest)
    if (removed) deferredImageBytes -= removed.bytes
    deferredImages.delete(oldest)
  }
}
function placeholderFor(sessionId: string, itemId: string, blockIndex: number): string {
  const key = encodeURIComponent(`${sessionId}:${itemId}:${blockIndex}`)
  return `${TINY_PNG}${IMAGE_PLACEHOLDER_MARKER}${key}`
}

function placeholderKey(src: string): string | null {
  const marker = src.indexOf(IMAGE_PLACEHOLDER_MARKER)
  if (marker === -1) return null
  return src.slice(marker + IMAGE_PLACEHOLDER_MARKER.length)
}

/** Resolves a UI-only placeholder without changing the Codex-owned session record. */
export function resolveDeferredImage(src: string): string {
  const key = placeholderKey(src)
  if (key === null) return src
  const image = deferredImages.get(decodeURIComponent(key))
  return image === undefined ? src : `data:${image.mimeType};base64,${image.data}`
}

/**
 * Creates the display projection used by ConversationView.
 *
 * The original ACP image blocks are intentionally untouched. Only old images in the projection
 * receive a short marker, so WebKit does not decode or lay out their Base64 payload until the
 * user opens one. The resolver above restores the original payload for the existing lightbox,
 * copy and download paths.
 */
export function deferHistoricalImages(items: Session["items"], sessionId: string): Session["items"] {
  const turnByItemId = new Map<string, number>()
  const totalTurns = items.reduce((count, item) => count + Number(item.kind === "user"), 0)
  let turn = 0
  for (const item of items) {
    if (item.kind === "user") turn += 1
    turnByItemId.set(item.id, turn)
  }

  return items.map((item) => {
    if (item.kind !== "user" && item.kind !== "assistant") return item
    const itemTurn = turnByItemId.get(item.id) ?? 0
    if (itemTurn === 0 || itemTurn > totalTurns - RECENT_IMAGE_TURNS) return item

    let changed = false
    const content = item.content.map((block, blockIndex) => {
      if (!isImage(block)) return block
      changed = true
      const placeholder = placeholderFor(sessionId, item.id, blockIndex)
      rememberDeferredImage(`${sessionId}:${item.id}:${blockIndex}`, { data: block.data, mimeType: block.mimeType })
      return { ...block, data: placeholder }
    })
    return changed ? { ...item, content } : item
  })
}
