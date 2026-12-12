import type * as acp from "@agentclientprotocol/sdk/experimental/v2/unstable"

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** The standard ACP projection of a Codex network retry, not a warning inferred from silence. */
export function modelReconnectTurn(update: acp.SessionUpdate): string | null {
  if (update.sessionUpdate !== "session_info_update") return null
  const codex = record(record(update._meta)?.codex)
  const error = record(codex?.error)
  if (error?.willRetry !== true || typeof error.turnId !== "string" || error.turnId === "") return null
  const info = record(error.codexErrorInfo)
  if (info === null) return null
  const transport = ["httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected"]
  for (const kind of transport) {
    if (!Object.hasOwn(info, kind)) continue
    const status = record(info[kind])?.httpStatusCode
    // A refusal is an HTTP response, not a lost connection, even if the SDK decides to retry it.
    if (typeof status === "number" && status >= 400 && status < 500) return null
    return error.turnId
  }
  return null
}
