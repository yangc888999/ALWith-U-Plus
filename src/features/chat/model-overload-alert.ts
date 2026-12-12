// An inline capacity notice requires both an explicit upstream error and its own session id.

import type { Session } from "@alwith/api"
import { listen } from "@tauri-apps/api/event"
import { info } from "@tauri-apps/plugin-log"

import { selectedModelId } from "@/agent/native-models"
import { activeTool, awaitingUser } from "@/core/turn-activity"
import { client } from "@/lib/client"
import { recordRetryMetric } from "@/lib/switch-metrics"
import { parseModelIdentity, sameModelIdentity } from "@/lib/model-identity"
import { overloadNoticeEnabled } from "@/lib/overload-retry-settings"
import { displayModelLabel } from "@/lib/providers"

type StallEvent = {
  model: string
  sessionId?: string
  reason?: string
  retryAfter: number | null
  /** Real 1-based overload attempt from the engine; absent on legacy bridge events. */
  attempt?: number
  requestId?: string
}
type Choice = { value: string; name: string }

export type OverloadNotice = {
  sessionId: string
  model: string
  modelName: string
  minutes: number | null
  /** Raw `retry-after` in seconds, so the row can count down instead of rounding to minutes. */
  retryAfter: number | null
  reason: "overloaded"
  at: number
}

const lastShown = new Map<string, number>()
const listeners = new Set<() => void>()
const notices = new Map<string, OverloadNotice>()

/** The banner right above the composer subscribes here; no global toast is involved. */
export function subscribeOverload(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function overloadNotice(sessionId: string): OverloadNotice | null {
  return notices.get(sessionId) ?? null
}

export function dismissOverload(sessionId?: string): void {
  if (sessionId === undefined) {
    if (notices.size === 0) return
    notices.clear()
  } else if (!notices.delete(sessionId)) return
  for (const listener of listeners) listener()
}

function emit(): void {
  for (const listener of listeners) listener()
}

/** Model selectors nest gateway choices one level deep, so flatten both shapes. */
function choices(session: Session): Choice[] {
  const option = session.configOptions.find((entry) => entry.category === "model" && entry.type === "select")
  if (option === undefined || option.type !== "select") return []
  const rows: unknown[] = Array.isArray(option.options) ? option.options : []
  const result: Choice[] = []
  for (const row of rows) {
    const nested = (row as { options?: unknown }).options
    for (const entry of Array.isArray(nested) ? nested : [row]) {
      const choice = entry as { value?: unknown; name?: unknown }
      if (typeof choice.value === "string" && choice.value !== "") {
        result.push({ value: choice.value, name: typeof choice.name === "string" ? choice.name : choice.value })
      }
    }
  }
  return result
}

function label(session: Session, value: string): string {
  // The bridge reports a route id (`deepseek/deepseek-flash`) while the picker stores a gateway
  // selection (`gateway:deepseek:deepseek-flash`). Resolve the saved display label first, then the
  // matching picker row, so an external provider never appears as a raw routing string.
  const saved = displayModelLabel(value)
  if (saved !== null) return saved
  return choices(session).find((choice) => matchesReportedModel(choice.value, value))?.name ?? value
}

function turnKey(session: Session, model: string): string | null {
  const user = [...session.items].reverse().find((item) => item.kind === "user")
  return user === undefined ? null : `${session.id}:${model}:${user.id}`
}

/** A turn executing a local tool has no upstream request open, so it cannot be stalling upstream. */
/**
 * The bridge names a gateway model `deepseek/deepseek-flash`; the session config names the same
 * model `gateway:deepseek:deepseek-flash`. Both shapes must resolve to one turn, or a real stall is
 * dropped while a notice raised for another conversation keeps being shown.
 */
export function matchesReportedModel(selected: string | null, reported: string): boolean {
  if (selected === null) return false
  if (selected === reported) return true
  const identity = parseModelIdentity(selected)
  if (identity.kind !== "gateway") return sameModelIdentity(selected, reported)
  return identity.routeId === reported || sameModelIdentity(selected, reported)
}

/** Subscribe once at startup. Returns the unsubscribe handle. */
export async function startModelOverloadAlerts(): Promise<() => void> {
  return listen<StallEvent>("model:stalled", (event) => {
    const { model, retryAfter, requestId, sessionId } = event.payload
    // An unknown or missing reason is not evidence of an overload. Defaulting every unexpected
    // payload to `overloaded` used to turn a malformed event into 「当前模型已满负荷」.
    const reason = event.payload.reason
    if (reason !== "overloaded" || !overloadNoticeEnabled()) return
    if (typeof model !== "string" || model === "" || typeof sessionId !== "string" || sessionId === "") return
    // A `retry-after` of a few seconds is the engine's own retry loop doing its job: the turn keeps
    // streaming, so a "model is at capacity" row would contradict the transcript right above it.
    // Only a wait the reader would actually feel deserves a notice.
    if (typeof retryAfter === "number" && retryAfter < 30) return
    const session = client.state.sessions[sessionId]
    if (session?.state !== "running" || !matchesReportedModel(selectedModelId(session.configOptions), model)) return
    const now = Date.now()
    const turn = turnKey(session, model)
    if (turn === null) return
    // Keep distinct upstream requests apart so a later request's real stall is not swallowed by an
    // earlier one's throttle stamp. Legacy events have no request id and fall back to the turn key.
    const dedupeKey = typeof requestId === "string" && requestId !== "" ? `${turn}:${requestId}` : turn
    for (const [key, at] of lastShown) if (now - at >= 60_000) lastShown.delete(key)
    if (lastShown.has(dedupeKey) || activeTool(session) !== null || awaitingUser(session)) return
    lastShown.set(dedupeKey, now)
    recordRetryMetric({
      model,
      kind: "stalled",
      attempt: typeof event.payload.attempt === "number" ? event.payload.attempt : 1,
      sessionId: session.id,
      requestId: typeof requestId === "string" ? requestId : undefined
    })
    const minutes = typeof retryAfter === "number" && retryAfter > 0 ? Math.max(1, Math.round(retryAfter / 60)) : null
    for (const [id, entry] of notices) {
      if (now - entry.at >= Math.max(120, entry.retryAfter ?? 0) * 1_000) notices.delete(id)
    }
    notices.set(session.id, {
      sessionId: session.id,
      model,
      modelName: label(session, model),
      minutes,
      retryAfter: typeof retryAfter === "number" && retryAfter > 0 ? retryAfter : null,
      reason,
      at: now
    })
    emit()
    void info(`[stall] notice session=${session.id} model=${model} reason=${reason} retryAfter=${String(retryAfter)}`)
  })
}
