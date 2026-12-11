import { expect, test } from "vitest"

import {
  buildContextPacket,
  DEFAULT_CONTEXT_BUDGET_TOKENS,
  estimateTokens,
  formatContextPacket,
  isCrossProviderSwitch
} from "../context-packet"
import type { Session } from "@alwith/api"

function session(items: Session["items"]): Pick<Session, "id" | "cwd" | "items"> {
  return { id: "s1", cwd: "/tmp/project", items }
}

test("context packets contain visible turns and tool summaries, never reasoning or ids", () => {
  const packet = buildContextPacket(
    session([
      { id: "u1", at: 1, replayed: false, _meta: null, kind: "user", echo: "adopted", content: [{ type: "text", text: "build the report" }] },
      { id: "t1", at: 2, replayed: false, _meta: { signature: "secret" }, kind: "thought", echo: null, content: [{ type: "text", text: "private chain" }] },
      {
        id: "a1",
        at: 3,
        replayed: false,
        _meta: null,
        kind: "assistant",
        echo: null,
        content: [{ type: "text", text: "done" }]
      },
      {
        id: "tool1",
        at: 4,
        replayed: false,
        _meta: { provider: "x" },
        kind: "tool",
        name: "shell",
        title: "Run tests",
        toolKind: "execute",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "12 passed" } }],
        locations: [],
        rawInput: { token: "secret" },
        rawOutput: { signature: "secret" },
        endedAt: 5
      }
    ]),
    { model: "gateway:deepseek:deepseek-flash" }
  )
  const rendered = formatContextPacket(packet)
  expect(packet.provider).toBe("deepseek")
  expect(packet.providerNeutral).toBe(true)
  expect(rendered).toContain("build the report")
  expect(rendered).toContain("Run tests")
  expect(rendered).toContain("12 passed")
  expect(rendered).not.toContain("private chain")
  expect(rendered).not.toContain("secret")
  expect(rendered).not.toContain("signature")
})

test("the token budget keeps the newest turns and records omissions", () => {
  const items: Session["items"] = Array.from({ length: 8 }, (_, index) => ({
    id: `m${index}`,
    at: index,
    replayed: false,
    _meta: null,
    kind: index % 2 === 0 ? "user" : "assistant",
    echo: index % 2 === 0 ? "adopted" : null,
    content: [{ type: "text", text: `message-${index} ${"x".repeat(400)}` }]
  }))
  const packet = buildContextPacket(session(items), { budgetTokens: 300 })
  expect(packet.truncated).toBe(true)
  expect(packet.messages.at(-1)?.text).toContain("message-7")
  expect(packet.omissions.join(" ")).toContain("token 预算")
  expect(packet.estimatedTokens).toBeLessThanOrEqual(300)
})

test("a single oversized message is clipped to the budget", () => {
  const packet = buildContextPacket(
    session([
      {
        id: "u1",
        at: 1,
        replayed: false,
        _meta: null,
        kind: "user",
        echo: "adopted",
        content: [{ type: "text", text: "x".repeat(10_000) }]
      }
    ]),
    { budgetTokens: 100 }
  )
  expect(packet.truncated).toBe(true)
  expect(packet.messages[0]?.text.length).toBeLessThan(500)
  expect(packet.omissions.join(" ")).toContain("已截断")
})

test("token estimates separate CJK from latin text", () => {
  expect(estimateTokens("你好世界")).toBe(4)
  expect(estimateTokens("abcdefgh")).toBe(2)
  expect(DEFAULT_CONTEXT_BUDGET_TOKENS).toBeGreaterThan(0)
})

test("provider boundary detection uses the shared model identity", () => {
  expect(isCrossProviderSwitch("gpt-6.1-sol", "gateway:deepseek:deepseek-flash")).toBe(true)
  expect(isCrossProviderSwitch("gateway:deepseek:a", "gateway:deepseek:b")).toBe(false)
  expect(isCrossProviderSwitch("gpt-6.1-sol", "gpt-6.1-luna")).toBe(false)
  expect(isCrossProviderSwitch(null, "gpt-6.1-sol")).toBe(false)
})
