import { applyUpdate, createSession } from "@alwith/api"
import { expect, test } from "vitest"

import { messageRecallAnchor, messageRecallStatus, messageRecallTarget } from "../message-recall"

function user(session = createSession("recall", "/tmp"), id = "message", turnId = "turn") {
  return applyUpdate(session, {
    sessionUpdate: "user_message",
    messageId: id,
    content: [{ type: "text", text: id }],
    _meta: { codex: { turnId } }
  })
}

test("recalls the last single-message turn, including during generation", () => {
  const session = user(user(undefined, "old", "old-turn"))
  expect(messageRecallTarget(session)?.message.id).toBe("message")
  expect(messageRecallTarget({ ...session, state: "running" })?.turnId).toBe("turn")
})

test("allows each unresponded user message, including earlier messages in a pending turn", () => {
  const session = user(user(undefined, "selected", "turn"), "later", "turn")
  expect(messageRecallTarget(session, "selected")?.message.id).toBe("selected")
  expect(messageRecallTarget(session, "later")?.message.id).toBe("later")
})

test("refuses to recall once the model has started its reply", () => {
  const session = applyUpdate(user(), {
    sessionUpdate: "agent_message",
    messageId: "reply",
    content: [{ type: "text", text: "Working on it" }],
    _meta: { codex: { turnId: "turn" } }
  })
  expect(messageRecallStatus(session)).toEqual({ kind: "responded" })
  expect(messageRecallTarget(session)).toBeNull()
})

test("a model-switch notice does not count as the model replying", () => {
  const session = applyUpdate(user(), {
    sessionUpdate: "agent_message",
    messageId: "notice",
    content: [{ type: "text", text: "Model changed" }],
    _meta: { codex: { turnId: "turn", notice: true } }
  })
  expect(messageRecallStatus(session).kind).toBe("ready")
})

test("an empty thinking placeholder does not count as the model replying", () => {
  const session = applyUpdate(user(), {
    sessionUpdate: "agent_thought",
    messageId: "thinking",
    content: []
  })
  expect(messageRecallStatus({ ...session, state: "running" }).kind).toBe("ready")
  const withEmptyText = applyUpdate(user(), {
    sessionUpdate: "agent_thought_chunk",
    messageId: "thinking-text",
    content: { type: "text", text: "   " }
  })
  expect(messageRecallStatus(withEmptyText).kind).toBe("ready")
})

test("visible thought content blocks recall", () => {
  const session = applyUpdate(user(), {
    sessionUpdate: "agent_thought_chunk",
    messageId: "thinking-text",
    content: { type: "text", text: "先读取项目结构。" }
  })
  expect(messageRecallStatus(session).kind).toBe("responded")
})

test("targets the selected user message when it has no model response", () => {
  const session = user(user(undefined, "old", "old-turn"), "selected", "selected-turn")
  expect(messageRecallStatus(session, "selected").kind).toBe("ready")
  expect(messageRecallStatus(session, "old").kind).toBe("ready")
})

test("only a model response blocks recall; sync and identity states wait", () => {
  const session = user()
  expect(messageRecallStatus({ ...session, readOnly: true }).kind).toBe("unavailable")
  expect(messageRecallStatus({ ...session, restoring: true }).kind).toBe("waiting")
  expect(messageRecallStatus({ ...session, items: [{ ...session.items[0]!, _meta: null }] }).kind).toBe("waiting")
  expect(messageRecallStatus({ ...session, items: [{ ...session.items[0]!, echo: "pending" } as never] }).kind).toBe(
    "waiting"
  )
})

test("an anchor follows a local pending id to the acknowledged server id", () => {
  const pending = user()
  const local = { ...pending.items[0]!, id: "local-id", echo: "pending" } as never
  const before = { ...pending, items: [local] }
  const anchor = messageRecallAnchor(before, "local-id")
  expect(anchor).not.toBeNull()
  const acknowledged = user()
  const status = messageRecallStatus(acknowledged, "local-id", anchor ?? undefined)
  expect(status.kind).toBe("ready")
  if (status.kind === "ready") expect(status.message.id).toBe("message")
})
