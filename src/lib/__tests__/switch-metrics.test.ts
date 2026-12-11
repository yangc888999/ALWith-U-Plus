import { afterEach, expect, test, vi } from "vitest"

import {
  clearSwitchMetrics,
  recordRetryMetric,
  recordSwitchMetric,
  resetSwitchMetricsForTest,
  subscribeSwitchMetrics,
  SWITCH_METRICS_KEY,
  switchMetrics
} from "../switch-metrics"

afterEach(() => {
  localStorage.removeItem(SWITCH_METRICS_KEY)
  resetSwitchMetricsForTest()
})

test("records switch outcomes with provider names and notifies subscribers", () => {
  const seen = vi.fn()
  const stop = subscribeSwitchMetrics(seen)
  recordSwitchMetric({
    sessionId: "s1",
    from: "gpt-6.1-sol",
    to: "gateway:deepseek:deepseek-flash",
    outcome: "applied",
    durationMs: 42
  })
  const snapshot = switchMetrics()
  expect(snapshot.switches).toHaveLength(1)
  expect(snapshot.switches[0]).toMatchObject({ fromProvider: "native", toProvider: "deepseek", durationMs: 42 })
  expect(seen).toHaveBeenCalledTimes(1)
  stop()
})

test("retry and stall entries stay in one bounded ledger", () => {
  recordRetryMetric({ model: "gateway:qwen:qwen4", kind: "retrying", attempt: 2, requestId: "r1" })
  recordRetryMetric({ model: "gateway:qwen:qwen4", kind: "stalled", attempt: 3 })
  expect(switchMetrics().retries.map((entry) => entry.kind)).toEqual(["retrying", "stalled"])
  clearSwitchMetrics()
  expect(switchMetrics()).toEqual({ switches: [], retries: [] })
})
