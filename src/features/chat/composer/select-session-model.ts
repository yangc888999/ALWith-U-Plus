import { toast } from "sonner"

import { client } from "@/lib/client"
import { describeError } from "@/lib/error-text"
import i18n from "@/lib/i18n"

/** Fired when a terminated chat is recovered onto a replacement thread. */
export const MODEL_FORK_EVENT = "alwith:model-forked"

export type ModelForkDetail = { from: string; to: string }

/**
 * Applies a model choice to the existing thread.
 *
 * Every vendor is registered under the shared `alwith` runtime provider, so a model switch is a
 * config write on the same thread. This path must never fork: forking changes the thread id and
 * adds a sidebar row. Legacy provider records are migrated in place during Tauri setup.
 */
export async function selectSessionModel(sessionId: string, model: string): Promise<void> {
  try {
    await client.setConfig(sessionId, "model", model)
    toast.success(i18n.t("chat.modelSwitched"), { id: `model-choice:${sessionId}` })
  } catch (error) {
    client.log("[model-route] setConfig rejected", { sessionId, model, error: String(error) })
    toast.error(describeError(error), { id: `model-choice:${sessionId}` })
  }
}
