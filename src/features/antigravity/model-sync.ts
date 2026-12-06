import { isTauri } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"

import { commands } from "@/bindings"
import { loadProviders } from "@/lib/providers"

// Version the key so an existing install gets one refresh after the discovery protocol changes.
const SYNC_KEY = "alwith.antigravity.modelsSyncedAt.v2"
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000
const TIMEOUT_MS = 20_000
let inFlight: Promise<void> | null = null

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
export async function syncAntigravityModels(force = false): Promise<void> {
  if (inFlight !== null) return inFlight
  inFlight = syncAntigravityModelsOnce(force).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function syncAntigravityModelsOnce(force: boolean): Promise<void> {
  if (!isTauri()) return
  try {
    const status = await commands.antigravityStatus()
    if (!status.installed) return
    const last = Number(localStorage.getItem(SYNC_KEY) ?? 0)
    // `modelsKnown` only says that a cache exists. It is intentionally not a freshness signal:
    // Antigravity publishes models independently of ALwith, so an old cache must still refresh.
    // A six-hour throttle is only safe while the cached login is trusted. When Settings already
    // reports signed-out, a fresh-looking cache may belong to an expired credential, so probe it.
    if (!force && status.signedIn && Number.isFinite(last) && last > 0 && Date.now() - last < RETRY_AFTER_MS)
      return

    const readId = crypto.randomUUID()
    let stop: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      stop?.()
      if (timer !== undefined) clearTimeout(timer)
    }
    stop = await listen<string>("antigravity:event", (event) => {
      try {
        const message = JSON.parse(event.payload) as {
          type?: string
          readId?: string
          models?: unknown[]
          error?: string
        }
        if (message.type !== "models" || message.readId !== readId) return
        cleanup()
        if (Array.isArray(message.models) && message.models.length > 0) {
          // Only a successful reply starts the six-hour window; a timeout retries next launch.
          localStorage.setItem(SYNC_KEY, String(Date.now()))
        }
        // Even an auth error changes the provider snapshot: Rust marks the account signed out and
        // drops the stale model cache. Refresh both success and failure so the picker cannot keep
        // showing models that the current ACP just refused.
        void loadProviders().catch(() => {})
      } catch {
        // A malformed event is not a reason to keep a listener alive.
      }
    })
    timer = setTimeout(cleanup, TIMEOUT_MS)
    await commands.antigravityStart()
    // The bridge's internal initialize starts ACP, but it does not emit `ready` to the webview.
    // Sending it explicitly lets Settings update its login badge from the same probe.
    await commands.antigravitySend({ message: JSON.stringify({ type: "initialize" }) })
    await commands.antigravitySend({ message: JSON.stringify({ type: "models", readId }) })
  } catch {
    // Best effort: the full static catalog remains available and a refusal still names the model.
  }
}
