import { createSession, SessionStore } from "@alwith/api"
import { expect, test } from "vitest"

test("replay storage keeps a bounded tail instead of growing with a huge rollout", () => {
  const store = new SessionStore()
  store.set(createSession("huge", "/tmp"))
  store.beginReplay("huge")
  for (let index = 0; index < 1_800; index += 1) {
    const turnId = `turn-${index}`
    store.accept("huge", {
      sessionUpdate: "user_message",
      messageId: `u${index}`,
      content: [{ type: "text", text: "x" }],
      _meta: { codex: { turnId } }
    } as never)
    store.accept("huge", {
      sessionUpdate: "agent_message",
      messageId: `a${index}`,
      content: [{ type: "text", text: "y" }],
      _meta: { codex: { turnId } }
    } as never)
  }
  const session = store.get("huge")
  expect(session.items.length).toBeLessThanOrEqual(1_500)
  expect(session.items.at(-1)?.id).toBe("a1799")
  expect(session.items[0]?.kind).toBe("user")
  // The per-turn maps must not retain ids whose items were trimmed away.
  expect(Object.keys(session.turnEndedAt).length).toBeLessThanOrEqual(1_500)
  expect(Object.keys(session.turnUsage).length).toBeLessThanOrEqual(1_500)
})
