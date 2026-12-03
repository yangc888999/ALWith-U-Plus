import type { CodexClient } from "@/agent/client"

const DEFAULT_CACHE_LIMIT = 6
const DEFAULT_IDLE_MS = 5 * 60_000
const HIGH_PERFORMANCE_CACHE_LIMIT = 1
const HIGH_PERFORMANCE_IDLE_MS = 60_000

export function startSessionCacheSweep(
  client: Pick<CodexClient, "trimSessionCache">,
  options: { protectedIds: () => ReadonlySet<string>; performanceMode: () => boolean },
  onError: (error: unknown) => void
): () => void {
  let active = true
  let running = false
  const tick = async (): Promise<void> => {
    if (!active || running) return
    running = true
    try {
      const highPerformance = options.performanceMode()
      await client.trimSessionCache(
        highPerformance ? HIGH_PERFORMANCE_CACHE_LIMIT : DEFAULT_CACHE_LIMIT,
        options.protectedIds,
        highPerformance ? HIGH_PERFORMANCE_IDLE_MS : DEFAULT_IDLE_MS
      )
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
