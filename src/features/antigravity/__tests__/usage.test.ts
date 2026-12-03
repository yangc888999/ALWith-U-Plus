import { expect, test } from "vitest"

import { parseAntigravityUsage } from "../usage"

test("parses the official weekly quota window with its reset time", () => {
  const report = [
    "### Quota Limits",
    "- **Gemini Models**",
    "  - **7 days:** 90% remaining (resets 2026/12/10 15:38)",
    "- **Claude Models**",
    "  - **7 days:** 75% remaining (resets 2026/12/10 15:38)"
  ].join("\n")
  expect(parseAntigravityUsage(report)).toEqual({
    status: "ready",
    limits: [
      {
        group: "Gemini Models",
        label: "7 days",
        resetsAt: Date.parse("2026/12/10 15:38"),
        remainingPercent: 90
      },
      {
        group: "Claude Models",
        label: "7 days",
        resetsAt: Date.parse("2026/12/10 15:38"),
        remainingPercent: 75
      }
    ]
  })
})

test("reports unavailable or failed official quota reads", () => {
  expect(parseAntigravityUsage("plain answer")).toEqual({ status: "unavailable" })
  expect(parseAntigravityUsage("### Quota Limits\n- Unable to retrieve quota status")).toEqual({ status: "error" })
})
