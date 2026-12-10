import type { CodexClient } from "@/agent/client"

const CACHE_LIMIT = 6
const IDLE_MS = 5 * 60_000

export function startSessionCacheSweep(
  client: Pick<CodexClient, "trimSessionCache">,
  options: { protectedIds: () => ReadonlySet<string> },
  onError: (error: unknown) => void
): () => void {
  let active = true
  let running = false
  const tick = async (): Promise<void> => {
    if (!active || running) return
    running = true
    try {
      await client.trimSessionCache(CACHE_LIMIT, options.protectedIds, IDLE_MS)
    } catch (error) {
      onError(error)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => {
    void tick()
  }, 30_000)
  return () => {
    active = false
    clearInterval(timer)
  }
}
