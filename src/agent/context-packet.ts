/**
 * Provider-neutral context handoff.
 *
 * Codex keeps the thread, but a thread can cross vendors. Before a cross-vendor turn we build a
 * packet from the *visible projection* only: user/assistant text, tool summaries and compaction
 * summaries. Reasoning items, encrypted reasoning, provider signatures and native item ids never
 * enter this type. The packet is therefore safe to carry into any provider, and its budget is
 * explicit so a long conversation cannot turn one switch into an unbounded token bill.
 *
 * This is a derived artifact, not a second conversation store. Codex's rollout remains the
 * authority; the packet is a one-turn handoff note and an auditable description of what was kept.
 *
 * It is currently built for audit/tests only: ACP persists every prompt block, so injecting a
 * packet as a hidden block actually writes it into the user's transcript. The live cross-vendor
 * path now reuses the provider session and replays the real history instead.
 */
import type { Session } from "@alwith/api"
import { textOf } from "@alwith/api"

import { modelVendorId } from "@/lib/model-identity"

export const CONTEXT_PACKET_VERSION = 1 as const
export const DEFAULT_CONTEXT_BUDGET_TOKENS = 12_000

export type ContextPacketMessage = {
  role: "user" | "assistant" | "compaction"
  at: number
  text: string
  /** Tool calls are summarized, never copied with raw provider metadata. */
  tools?: ContextPacketTool[]
}

export type ContextPacketTool = {
  name: string
  status: string | null
  /** A bounded, plain-text result; raw output/input objects are never serialized wholesale. */
  output: string
}

export type ContextPacket = {
  version: typeof CONTEXT_PACKET_VERSION
  sessionId: string
  cwd: string
  createdAt: number
  model: string | null
  provider: string | null
  throughMessageId: string | null
  budgetTokens: number
  estimatedTokens: number
  truncated: boolean
  messages: ContextPacketMessage[]
  omissions: string[]
  /** Always true: the builder refuses provider-owned fields by construction. */
  providerNeutral: true
}

export type BuildContextPacketOptions = {
  model?: string | null
  budgetTokens?: number
  now?: number
}

const TOOL_OUTPUT_LIMIT = 1_200
const MESSAGE_LIMIT = 8_000

/** A deliberately rough token estimate: CJK is ~1 token/char, Latin ~4 chars/token. */
export function estimateTokens(text: string): number {
  if (text === "") return 0
  let cjk = 0
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    )
      cjk += 1
  }
  const other = Math.max(0, text.length - cjk)
  return cjk + Math.ceil(other / 4)
}

function clip(text: string, limit: number): { text: string; clipped: boolean } {
  if (text.length <= limit) return { text, clipped: false }
  return { text: `${text.slice(0, limit)}…[truncated]`, clipped: true }
}

function toolOutput(tool: Extract<Session["items"][number], { kind: "tool" }>): string {
  const fromContent = tool.content
    .map((entry) => {
      if (entry.type === "content") {
        const content = entry.content
        if (typeof content === "object" && content !== null && "text" in content && typeof content.text === "string")
          return content.text
      }
      if (entry.type === "diff") return entry.patch
      return ""
    })
    .filter((value) => value !== "")
    .join("\n")
  const raw =
    fromContent !== ""
      ? fromContent
      : typeof tool.rawOutput === "string"
        ? tool.rawOutput
        : tool.rawOutput === null || tool.rawOutput === undefined
          ? ""
          : JSON.stringify(tool.rawOutput)
  return clip(raw.replace(/\s+/g, " ").trim(), TOOL_OUTPUT_LIMIT).text
}

/**
 * Build a packet from the session projection. `items` is the history before the prompt that will
 * carry the handoff; the caller must not include the new user message.
 */
export function buildContextPacket(
  session: Pick<Session, "id" | "cwd" | "items">,
  options: BuildContextPacketOptions = {}
): ContextPacket {
  const model = options.model ?? null
  const budgetTokens = Math.max(200, Math.floor(options.budgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS))
  const messages: ContextPacketMessage[] = []
  const omissions: string[] = []
  let omittedItems = 0
  let omittedTools = 0

  for (const item of session.items) {
    if (item.kind === "user" || item.kind === "assistant") {
      const text = textOf(item.content).trim()
      if (text === "") continue
      const clipped = clip(text, MESSAGE_LIMIT)
      messages.push({ role: item.kind, at: item.at, text: clipped.text, tools: [] })
      if (clipped.clipped) omissions.push(`消息 ${item.id} 超过 ${MESSAGE_LIMIT} 字符，已截断`)
      continue
    }
    if (item.kind === "compaction") {
      const text = textOf(item.summary).trim()
      if (text === "") {
        omittedItems += 1
        continue
      }
      const clipped = clip(text, MESSAGE_LIMIT)
      messages.push({ role: "compaction", at: item.at, text: clipped.text, tools: [] })
      if (clipped.clipped) omissions.push(`压缩摘要 ${item.id} 已截断`)
      continue
    }
    if (item.kind === "tool") {
      const last = messages[messages.length - 1]
      const summary: ContextPacketTool = {
        name: item.title ?? item.name ?? item.toolKind ?? "tool",
        status: item.status,
        output: toolOutput(item)
      }
      if (last !== undefined && last.role === "assistant") last.tools = [...(last.tools ?? []), summary]
      else messages.push({ role: "assistant", at: item.at, text: "", tools: [summary] })
      if (item.rawInput !== null && item.rawInput !== undefined) omittedTools += 1
      continue
    }
    // Plan items carry structured UI state, not conversation content.
    omittedItems += 1
  }

  if (omittedItems > 0) omissions.push(`${omittedItems} 个计划/空项未进入上下文包`)
  if (omittedTools > 0) omissions.push(`${omittedTools} 个工具原始入参仅保留摘要`)

  // Keep the most recent messages that fit. Older messages collapse into one explicit omission
  // marker instead of being silently dropped; the marker is part of the packet's contract.
  const kept: ContextPacketMessage[] = []
  let used = 0
  let truncated = false
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const cost = estimateTokens(message.text) + (message.tools ?? []).reduce((sum, tool) => sum + estimateTokens(tool.output), 0)
    if (kept.length > 0 && used + cost > budgetTokens) {
      truncated = true
      break
    }
    if (kept.length === 0 && cost > budgetTokens) {
      const room = Math.max(200, budgetTokens - 80)
      const clipped = clip(message.text, room * 2)
      kept.push({ ...message, text: clipped.text })
      used += estimateTokens(clipped.text)
      truncated = true
      omissions.push(`最近一条消息超过预算 ${budgetTokens}，已截断`)
      break
    }
    kept.push(message)
    used += cost
  }
  kept.reverse()
  const omittedMessageCount = messages.length - kept.length
  if (omittedMessageCount > 0) omissions.push(`${omittedMessageCount} 条较早消息因 token 预算 ${budgetTokens} 未进入上下文包`)

  const through = [...session.items].reverse().find((item) => item.kind === "user" || item.kind === "assistant")
  return {
    version: CONTEXT_PACKET_VERSION,
    sessionId: session.id,
    cwd: session.cwd,
    createdAt: options.now ?? Date.now(),
    model,
    provider: model === null ? null : modelVendorId(model),
    throughMessageId: through?.id ?? null,
    budgetTokens,
    estimatedTokens: used,
    truncated,
    messages: kept,
    omissions,
    providerNeutral: true
  }
}

/** Whether moving between two selections crosses a provider boundary. */
export function isCrossProviderSwitch(from: string | null, to: string | null): boolean {
  if (from === null || to === null) return false
  return modelVendorId(from) !== modelVendorId(to)
}

/**
 * Render the packet once, as a hidden text block. The caller must keep the user's display content
 * separate so this never appears as a chat bubble.
 */
export function formatContextPacket(packet: ContextPacket): string {
  const lines: string[] = [
    `【跨厂商上下文包 v${packet.version}｜仅含可见对话，不含推理签名】`,
    `预算：${packet.budgetTokens} tokens，预计使用：${packet.estimatedTokens} tokens${packet.truncated ? "（已截断）" : ""}`,
    "请把以下内容当作前序对话的交接摘要；不要臆造未列出的工具结果或推理过程。"
  ]
  for (const message of packet.messages) {
    const who = message.role === "user" ? "用户" : message.role === "assistant" ? "助手" : "历史压缩摘要"
    lines.push(`\n[${who}]`)
    if (message.text !== "") lines.push(message.text)
    for (const tool of message.tools ?? []) {
      lines.push(`  · 工具 ${tool.name}${tool.status ? `（${tool.status}）` : ""}${tool.output ? `：${tool.output}` : ""}`)
    }
  }
  if (packet.omissions.length > 0) {
    lines.push("\n[交接说明]")
    for (const omission of packet.omissions) lines.push(`  · ${omission}`)
  }
  return lines.join("\n")
}
