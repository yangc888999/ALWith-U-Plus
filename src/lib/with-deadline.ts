/** A rejected promise with a stable, user-safe deadline label. */
export class DeadlineExceededError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`)
    this.name = "DeadlineExceededError"
  }
}

/**
 * Races a promise against a deadline and always clears the timer. Use this for IPC or cross-window
 * requests that have no transport-level timeout of their own; a caller must never be left pending
 * just because the other window stopped answering.
 */
export function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineExceededError(label, ms)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}
