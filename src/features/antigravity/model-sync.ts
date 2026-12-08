import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

import { commands } from "@/bindings"
import { loadProviders } from "@/lib/providers"

// Version the key so an existing install gets one refresh after the discovery protocol changes.
const SYNC_KEY = "alwith.antigravity.modelsSyncedAt.v4"
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000
const TIMEOUT_MS = 20_000
export type AntigravityModelSyncResult =
  | { ok: true; count: number; cached?: boolean }
  | { ok: false; code: "unavailable" | "timeout" | "error"; message?: string }
let inFlight: Promise<AntigravityModelSyncResult> | null = null

/** A new account must not inherit the previous account's six-hour throttle. */
export function resetAntigravityModelSync(): void {
  try {
    localStorage.removeItem(SYNC_KEY)
  } catch {
    // Private/storage-disabled webviews simply keep the in-memory throttle.
  }
}

/**
 * Detects the signed-in Antigravity account's real model list once (and at most every six hours),
 * so the picker never offers a model that ACP will refuse. The Rust bridge persists the reply;
 * this helper only triggers the read and refreshes the provider snapshot afterwards.
 */
export async function syncAntigravityModels(force = false): Promise<AntigravityModelSyncResult> {
  if (inFlight !== null) return inFlight
  inFlight = syncAntigravityModelsOnce(force).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function syncAntigravityModelsOnce(force: boolean): Promise<AntigravityModelSyncResult> {
  if (!isTauri()) return { ok: false, code: "unavailable" }
  try {
    const status = await commands.antigravityStatus()
    if (!status.installed || !status.signedIn) return { ok: false, code: "unavailable" }
    const last = Number(localStorage.getItem(SYNC_KEY) ?? 0)
    if (!force && Number.isFinite(last) && last > 0 && Date.now() - last < RETRY_AFTER_MS)
      return { ok: true, count: 0, cached: true }

    const readId = crypto.randomUUID()
    let stop: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let resolve!: (result: AntigravityModelSyncResult) => void
    const completion = new Promise<AntigravityModelSyncResult>((done) => {
      resolve = done
    })
    const cleanup = (): void => {
      stop?.()
      if (timer !== undefined) clearTimeout(timer)
    }
    const finish = (result: AntigravityModelSyncResult): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    stop = await listen<string>("antigravity:event", (event) => {
      try {
        const message = JSON.parse(event.payload) as {
          type?: string
          readId?: string
          models?: unknown[]
          error?: string
        }
        if (message.type === "error" && message.readId === readId) {
          finish({ ok: false, code: "error", message: message.error })
          return
        }
        if (message.type !== "models" || message.readId !== readId) return
        if (Array.isArray(message.models) && message.models.length > 0) {
          localStorage.setItem(SYNC_KEY, String(Date.now()))
          void loadProviders().catch(() => {})
          finish({ ok: true, count: message.models.length })
        } else {
          finish({ ok: false, code: "error", message: "The account returned no models." })
        }
      } catch {
        // A malformed event is not a reason to keep a listener alive.
      }
    })
    timer = setTimeout(() => finish({ ok: false, code: "timeout" }), TIMEOUT_MS)
    await commands.antigravityStart()
    await commands.antigravitySend({ message: JSON.stringify({ type: "initialize" }) })
    await commands.antigravitySend({ message: JSON.stringify({ type: "models", readId }) })
    return await completion
  } catch (error) {
    return { ok: false, code: "error", message: error instanceof Error ? error.message : String(error) }
  }
}
