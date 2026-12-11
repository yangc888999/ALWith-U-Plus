import { expect, test } from "bun:test"

import { AntigravityUsageReader } from "../antigravity-usage"

test("usage-only ACP sessions retain quota text without joining the chat session map", async () => {
  const reader = new AntigravityUsageReader()
  const report = [
    "### Quota Limits",
    "- **Gemini Models**",
    "  - **5 hours:** 80% remaining (resets 2026/12/04 12:00)"
  ].join("\n")

  const result = await reader.read(
    {
      open: async () => {
        queueMicrotask(() => reader.commands("usage-session", true))
        return { sessionId: "usage-session" }
      },
      prompt: async (sessionId) => {
        reader.text(sessionId, report)
        return { stopReason: "end_turn" }
      },
      close: () => {}
    },
    AbortSignal.timeout(1_000)
  )

  expect(result.usage).toEqual({
    status: "ready",
    limits: [
      {
        group: "Gemini Models",
        label: "5 hours",
        resetsAt: Date.parse("2026/12/04 12:00"),
        remainingPercent: 80
      }
    ]
  })
})

test("an ACP without a usage command releases its probe session", async () => {
  const reader = new AntigravityUsageReader()
  let closed = 0

  const result = await reader.read(
    {
      open: async () => {
        queueMicrotask(() => reader.commands("no-usage-session", false))
        return { sessionId: "no-usage-session" }
      },
      prompt: async () => {
        throw new Error("an unsupported ACP must not receive a prompt")
      },
      close: () => {
        closed += 1
      }
    },
    AbortSignal.timeout(1_000)
  )

  expect(result.usage).toEqual({ status: "unavailable" })
  expect(closed).toBe(1)
})
