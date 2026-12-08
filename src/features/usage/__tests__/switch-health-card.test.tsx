import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, test } from "vitest"

import { initI18n } from "@/lib/i18n"
import { recordRetryMetric, recordSwitchMetric, resetSwitchMetricsForTest, SWITCH_METRICS_KEY } from "@/lib/switch-metrics"

import { SwitchHealthCard } from "../switch-health-card"

await initI18n("en")

afterEach(() => {
  cleanup()
  localStorage.removeItem(SWITCH_METRICS_KEY)
  resetSwitchMetricsForTest()
})

test("shows local switch success, latency and retry counts", () => {
  recordSwitchMetric({
    sessionId: "s1",
    from: "gpt-6.1-sol",
    to: "gateway:deepseek:deepseek-flash",
    outcome: "applied",
    durationMs: 120
  })
  recordSwitchMetric({
    sessionId: "s2",
    from: "gpt-6.1-sol",
    to: "gateway:deepseek:deepseek-flash",
    outcome: "failed",
    durationMs: 80,
    error: "no"
  })
  recordRetryMetric({ model: "gateway:deepseek:deepseek-flash", kind: "retrying", attempt: 2 })
  render(<SwitchHealthCard />)
  expect(screen.getByText("50.0%")).toBeTruthy()
  expect(screen.getByText("100 ms")).toBeTruthy()
  expect(screen.getByText("1 / 0")).toBeTruthy()
  expect(screen.getByText("deepseek")).toBeTruthy()
})
