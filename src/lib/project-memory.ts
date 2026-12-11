// Project `memory.md` writes go through the native command: the project directory is outside
// the asset-protocol scope, and the file must exist even before the file tree is opened.
import type { Session } from "@alwith/api"
import { invoke, isTauri } from "@tauri-apps/api/core"
import { info } from "@tauri-apps/plugin-log"

const MAX_FIELD = 4000

type SessionItem = Session["items"][number]
type ConversationMessage = { kind: "user" | "assistant"; content: unknown }

function isConversationMessage(item: SessionItem): item is SessionItem & ConversationMessage {
  return item.kind === "user" || item.kind === "assistant"
}

/** Creates `<root>/memory.md` when missing. Failures are non-fatal: memory is best-effort. */
export async function ensureProjectMemory(root: string | null | undefined): Promise<void> {
  if (!isTauri() || !root) return
  try {
    await invoke("project_memory_ensure", { root })
  } catch {
    // A read-only or missing project must not break chat startup.
  }
}

/** One append at a time per project, so a burst of finished turns cannot interleave writes. */
const appends = new Map<string, Promise<void>>()
const compressionGates = new Map<string, Promise<void>>()

/** Every writer goes through here: two independent paths appending to the same synced
 *  `memory.md` within milliseconds is what made Drive generate 冲突副本 copies. */
export async function appendProjectMemory(root: string, block: string): Promise<void> {
  if (!isTauri() || !block.trim()) return
  // Capture the gate at call time. An append already queued when compression begins must finish
  // before that compression, not wait for a gate that is itself waiting for this append.
  const gate = compressionGates.get(root)
  const previous = appends.get(root) ?? Promise.resolve()
  // Keep the public operation rejecting when the native write fails so callers do not advance
  // their durable watermark. The queue tail itself recovers from a failed predecessor, allowing
  // a later completed turn to retry instead of permanently poisoning this project's writer lane.
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      // A compression owns memory.md until the agent has written its summary. Appending during
      // that window would be overwritten; wait for the gate instead of losing the turn.
      if (gate !== undefined) await gate
      void info(`[project-memory] append root=${root} bytes=${block.length}`)
      try {
        await invoke("project_memory_append", { root, block })
      } catch (error) {
        void info(`[project-memory] append failed root=${root} error=${String(error)}`)
        throw error
      }
    })
  appends.set(root, next)
  await next
}

/**
 * Serializes compression against every memory writer for this project.
 *
 * The returned release must be called only after the compression turn has settled, not when the
 * prompt was merely accepted; the agent may still be rewriting `memory.md` at that point.
 */
export async function beginProjectMemoryCompression(root: string): Promise<() => void> {
  const previousAppend = appends.get(root) ?? Promise.resolve()
  const previousGate = compressionGates.get(root) ?? Promise.resolve()
  let releaseGate!: () => void
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  const tail = Promise.all([previousAppend, previousGate]).then(() => gate)
  // `tail` is also published as a gate for future appends. Observe a predecessor failure here so
  // a compression request that returns that error does not leave an unhandled rejection behind.
  void tail.catch(() => undefined)
  compressionGates.set(root, tail)
  try {
    await Promise.all([previousAppend, previousGate])
  } catch (error) {
    // Do not leave a permanently pending gate behind when an earlier append failed. Otherwise
    // every later append would capture this abandoned compression and wait forever.
    if (compressionGates.get(root) === tail) compressionGates.delete(root)
    throw error
  }
  return () => {
    releaseGate()
    if (compressionGates.get(root) === tail) compressionGates.delete(root)
  }
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue
    const value = block as { type?: unknown; text?: unknown }
    if (value.type === "text" && typeof value.text === "string") parts.push(value.text)
  }
  return parts.join("\n").trim()
}

/** A small, non-binary reference to attachments so a text-only memory file does not forget them. */
function attachmentLabel(content: unknown): string | null {
  if (!Array.isArray(content)) return null
  let images = 0
  const files: string[] = []
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue
    const value = block as { type?: unknown; name?: unknown; resource?: { uri?: unknown } }
    if (value.type === "image") images += 1
    else if (value.type === "resource_link" && typeof value.name === "string" && value.name.trim())
      files.push(value.name.trim())
    else if (value.type === "resource" && typeof value.resource?.uri === "string")
      files.push(value.resource.uri.split("/").at(-1) || "附件")
  }
  const labels = [...(images > 0 ? [`${images} 张图片`] : []), ...files]
  return labels.length > 0 ? labels.join("、") : null
}

function clip(text: string): string {
  if (text.length <= MAX_FIELD) return text
  return `${text.slice(0, MAX_FIELD)}\n\n…（已截断 ${text.length - MAX_FIELD} 字）`
}

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
}

/** The header line of a record: `YYYY-MM-DD HH:mm` then a title of at most this many chars. */
const TITLE_MAX = 15

/** ≤15 chars, summarizing what the turn was about. The session's own title wins; a long one is
 *  clipped, and an empty one falls back to the user's own words. */
function summarizeTitle(session: Session, user: string): string {
  const source = session.title?.trim() || user.replace(/\s+/g, " ").trim() || session.id.slice(0, 8)
  return Array.from(source).slice(0, TITLE_MAX).join("")
}

/** The final assistant message of the turn — the concluding answer, not the tool-call chatter. */
function finalReply(messages: Session["items"], lastUser: number): string {
  let best = ""
  for (let index = lastUser + 1; index < messages.length; index += 1) {
    const item = messages[index]
    if (item === undefined || item.kind !== "assistant") continue
    const text = textOf(item.content)
    if (text.length > 0) best = text
  }
  return best
}

/** Renders the last completed turn of `session` as a Markdown section, or `null` when empty. */

export function buildTurnMemoryBlock(session: Session): string | null {
  const messages = session.items.filter(isConversationMessage)
  if (messages.length === 0) return null
  let lastUser = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].kind === "user") {
      lastUser = index
      break
    }
  }
  const user = lastUser >= 0 ? textOf(messages[lastUser].content) : ""
  const attachments = lastUser >= 0 ? attachmentLabel(messages[lastUser].content) : null
  const reply = lastUser >= 0 ? finalReply(messages, lastUser) : ""
  if (user.length === 0 && reply.length === 0 && attachments === null) return null
  // The entry title is the only structure a reader scans by; keep it bold (it lost the markers at
  // some point and every entry started to read as one grey paragraph).
  // The marker starts the entry, so compression can later archive exactly the entries that are new
  // since the last snapshot. It is also the idempotency key the native append checks.
  const marker = `<!-- alwith-turn:${session.id}:${messages.at(-1)?.id ?? "unknown"} -->`
  const parts = [`${marker}\n\n**${stamp()}：${summarizeTitle(session, user)}**`]
  if (user.length > 0) parts.push(`用户：${clip(user)}${attachments === null ? "" : `（附件：${attachments}）`}`)
  else if (attachments !== null) parts.push(`用户：[附件：${attachments}]`)
  if (reply.length > 0) parts.push(`助手：${clip(reply)}`)
  // Each turn is its own section: a horizontal rule between them is what the reader scans by.
  return parts.join("\n\n---\n\n")
}

/** Appends a completed turn to the project's `memory.md`. */
export async function recordTurnInProjectMemory(session: Session): Promise<void> {
  const block = buildTurnMemoryBlock(session)
  if (block !== null) await appendProjectMemory(session.cwd, block)
}

/**
 * Archives uncompressed turns into `<root>/history.md` right before a memory compression.
 *
 * The first archive is an exact copy of `memory.md`. Later archives append only turn blocks whose
 * marker is not already in `history.md`, verbatim; the compressed summary that replaced older turns
 * is not copied again. Unlike the best-effort writers above, a failure propagates: compressing
 * without a saved history would destroy the only copy of the old text.
 */
export async function snapshotProjectMemory(root: string | null | undefined): Promise<void> {
  if (!isTauri() || !root) throw new Error("Compress memory requires a project directory")
  await invoke("project_memory_snapshot", { root, timestamp: stamp() })
}
