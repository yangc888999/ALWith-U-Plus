import { afterEach, expect, test, vi } from "vitest"

import { startSessionCacheSweep } from "../session-cache-sweep"

afterEach(() => vi.useRealTimers())

test("high performance mode reclaims inactive projections sooner without touching task execution", async () => {
  vi.useFakeTimers()
  const trimSessionCache = vi.fn().mockResolvedValue([])
  const protectedIds = () => new Set(["main", "floating", "unsent"])
  let performanceMode = false
  const stop = startSessionCacheSweep(
    { trimSessionCache },
    { protectedIds, performanceMode: () => performanceMode },
    vi.fn()
  )
  expect(trimSessionCache).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(trimSessionCache).toHaveBeenLastCalledWith(6, protectedIds, 5 * 60_000)
  performanceMode = true
  await vi.advanceTimersByTimeAsync(30_000)
  expect(trimSessionCache).toHaveBeenLastCalledWith(1, protectedIds, 60_000)
  stop()
  await vi.advanceTimersByTimeAsync(90_000)
  expect(trimSessionCache).toHaveBeenCalledTimes(2)
})

test("slow cleanup never accumulates concurrent sweeps", async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<string[]>()
  const trimSessionCache = vi.fn().mockReturnValue(pending.promise)
  const stop = startSessionCacheSweep(
    { trimSessionCache },
    { protectedIds: () => new Set(), performanceMode: () => false },
    vi.fn()
  )
  await vi.advanceTimersByTimeAsync(150_000)
  expect(trimSessionCache).toHaveBeenCalledTimes(1)
  pending.resolve([])
  await vi.advanceTimersByTimeAsync(30_000)
  expect(trimSessionCache).toHaveBeenCalledTimes(2)
  stop()
})
