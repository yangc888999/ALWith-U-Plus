import { expect, test } from "bun:test"

import { AntigravityToolQueue, toolPermissionChoice } from "../antigravity-tool-queue"

type ToolCall = { callId: string; turn: object }

test("MCP permission chooses an explicit allow option regardless of the agent's ordering", () => {
  expect(
    toolPermissionChoice([
      { kind: "reject_once", optionId: "reject" },
      { kind: "allow_always", optionId: "always" },
      { kind: "allow_once", optionId: "once" }
    ])
  ).toBe("once")
  expect(toolPermissionChoice([{ kind: "reject_once", optionId: "reject" }])).toBeNull()
  expect(toolPermissionChoice([])).toBeNull()
})

test("a cancelled Gemini tool cannot block another turn or publish its queued siblings", () => {
  const published: string[] = []
  const cancelled: string[] = []
  const queue = new AntigravityToolQueue<object, ToolCall>(
    (call) => published.push(call.callId),
    (call) => cancelled.push(call.callId)
  )
  const first = {}
  const next = {}
  queue.enqueue({ callId: "first", turn: first })
  queue.enqueue({ callId: "first-sibling", turn: first })
  queue.enqueue({ callId: "next", turn: next })
  expect(published).toEqual(["first", "next"])
  queue.release(first)
  expect(cancelled).toEqual(["first", "first-sibling"])
  expect(published).toEqual(["first", "next"])
  expect(queue.has("first")).toBe(false)
  expect(queue.has("next")).toBe(true)
  queue.release(first)
  expect(published).toEqual(["first", "next"])
})

test("a tool continuation retains the same mutable turn and publishes each call exactly once", () => {
  const published: Array<{ callId: string; requestId: string }> = []
  type Turn = { requestId: string }
  const queue = new AntigravityToolQueue<Turn, { callId: string; turn: Turn }>(
    (call) => published.push({ callId: call.callId, requestId: call.turn.requestId }),
    () => {
      throw new Error("Unexpected cancellation")
    }
  )
  const turn = { requestId: "request-1" }
  queue.enqueue({ callId: "call-1", turn })
  queue.enqueue({ callId: "call-2", turn })
  const current = queue.take("call-1")
  expect(current?.turn).toBe(turn)
  expect(queue.take("call-1")).toBeUndefined()
  turn.requestId = "request-2"
  queue.pump()
  queue.pump()
  expect(published).toEqual([
    { callId: "call-1", requestId: "request-1" },
    { callId: "call-2", requestId: "request-2" }
  ])
})

test("releasing an unrelated turn does not cancel another session's pending tool", () => {
  const cancelled: string[] = []
  const queue = new AntigravityToolQueue<object, ToolCall>(
    () => {},
    (call) => cancelled.push(call.callId)
  )
  queue.enqueue({ callId: "active", turn: {} })
  queue.release({})
  expect(cancelled).toEqual([])
  expect(queue.has("active")).toBe(true)
})
