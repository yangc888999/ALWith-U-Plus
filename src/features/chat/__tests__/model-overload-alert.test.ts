import type { Session } from "@alwith/api"
import { beforeEach, expect, test, vi } from "vitest"

import { initI18n } from "@/lib/i18n"

const host = vi.hoisted(() => ({
  listeners: [] as ((event: {
    payload: { model: string; reason?: string; sessionId?: string; retryAfter: number | null; attempt?: number; requestId?: string }
  }) => void)[],
  warning: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  sessions: {} as Record<string, Session | undefined>,
  runStates: {} as Record<string, { state: string } | undefined>,
  noticeEnabled: true
}))

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, callback: (event: { payload: unknown }) => void) => {
    host.listeners.push(callback as never)
    return () => {}
  })
}))
vi.mock("@tauri-apps/plugin-log", () => ({ info: vi.fn(async () => {}) }))
vi.mock("sonner", () => ({
  toast: { warning: host.warning, info: host.info, success: host.success, error: host.error }
}))
// The module reads the store and nothing else now: switching models moved to the composer picker.
vi.mock("@/lib/client", () => ({
  client: {
    state: {
      get sessions() {
        return host.sessions
      },
      get runStates() {
        return host.runStates
      }
    }
  }
}))
// The mute switch is read by the handler; a getter keeps the test in control of it.
vi.mock("@/lib/overload-retry-settings", () => ({
  overloadNoticeEnabled: () => host.noticeEnabled,
  setOverloadNoticeEnabled: () => {},
  subscribeOverloadNoticeEnabled: () => () => {}
}))

/** `clock` is the last applied update: old for a stalled turn, fresh while tokens are flowing. */
function session(current: string, clock: number = Date.now() - 60_000): Session {
  return {
    id: "chat-1",
    cwd: "/tmp/project",
    title: null,
    state: "running",
    attached: true,
    restoring: false,
    readOnly: false,
    error: null,
    items: [{ id: "user-1", at: clock, replayed: false, _meta: null, kind: "user", content: [], echo: null }] as never,
    configOptions: [
      {
        configId: "model",
        category: "model",
        type: "select",
        currentValue: current,
        options: [
          { value: current, name: "6.1 Sol" },
          { value: "gpt-6.1-terra", name: "6.1 Terra" },
          { value: "deepseek-v4-pro", name: "V4 Pro" }
        ]
      }
    ] as never,
    usage: null,
    lastTurnUsage: null,
    turnUsage: {},
    turnEndedAt: {},
    clock,
    lastStopReason: null,
    commands: [],
    terminals: {},
    updatedAt: null,
    _meta: null,
    appliedThrough: 0,
    configRevision: null
  }
}

async function subscribe() {
  // A fresh module per test also resets the module-level "one notice per minute" dedupe.
  vi.resetModules()
  const mod = await import("../model-overload-alert")
  await mod.startModelOverloadAlerts()
  return mod
}

function emit(
  model: string,
  retryAfter: number | null = 324,
  reason: string = "overloaded",
  extra: { attempt?: number; requestId?: string; sessionId?: string } = {}
) {
  for (const listener of host.listeners) listener({ payload: { model, retryAfter, reason, sessionId: "chat-1", ...extra } })
}

/** A tool still running locally: the upstream request is over, so a stall must not be claimed. */
function runningTool() {
  const at = Date.now()
  return [
    { id: "u1", at, replayed: false, _meta: null, kind: "user", content: [], echo: null },
    {
      id: "t1",
      at,
      replayed: false,
      _meta: null,
      kind: "tool",
      name: "shell",
      title: "python3 daily_update.py",
      toolKind: "execute",
      status: "in_progress",
      content: [],
      locations: [],
      rawInput: null,
      rawOutput: null,
      endedAt: null
    }
  ] as never
}

beforeEach(async () => {
  await initI18n("zh-CN")
  host.listeners.length = 0
  host.warning.mockClear()
  host.info.mockClear()
  host.success.mockClear()
  host.error.mockClear()
  host.sessions = {}
  host.runStates = {}
  host.noticeEnabled = true
})

test("an overload event publishes a notice for the running session, not a floating toast", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  emit("gpt-6.1-sol", 324)
  const notice = mod.overloadNotice("chat-1")
  expect(notice?.sessionId).toBe("chat-1")
  expect(notice?.modelName).toBe("6.1 Sol")
  expect(notice?.minutes).toBe(5)
  expect(host.warning).not.toHaveBeenCalled()
})

test("a gateway route id resolves to the picker display name", async () => {
  const routed = session("gateway:deepseek:deepseek-flash")
  routed.configOptions = [
    {
      configId: "model",
      category: "model",
      type: "select",
      currentValue: "gateway:deepseek:deepseek-flash",
      options: [{ value: "gateway:deepseek:deepseek-flash", name: "DeepSeek V4 Flash" }]
    }
  ] as never
  host.sessions["chat-1"] = routed
  const mod = await subscribe()
  emit("deepseek/deepseek-flash", 324)
  expect(mod.overloadNotice("chat-1")?.modelName).toBe("DeepSeek V4 Flash")
})

test("the notice fades after the per-request throttle window", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  emit("gpt-6.1-sol", 324, "overloaded", { requestId: "req-1" })
  expect(mod.overloadNotice("chat-1")?.sessionId).toBe("chat-1")
  mod.dismissOverload("chat-1")
  // A different upstream request within the same turn is a fresh stall, not a republish.
  emit("gpt-6.1-sol", 324, "overloaded", { requestId: "req-2" })
  expect(mod.overloadNotice("chat-1")?.sessionId).toBe("chat-1")
})

test("repeated events from the same upstream request do not republish the notice", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  let published = 0
  mod.subscribeOverload(() => published++)
  emit("gpt-6.1-sol", 324, "overloaded", { requestId: "req-1" })
  emit("gpt-6.1-sol", 324, "overloaded", { requestId: "req-1" })
  expect(published).toBe(1)
})

test("no running session on that model means no notice", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-terra")
  const mod = await subscribe()
  emit("gpt-6.1-sol")
  expect(mod.overloadNotice("chat-1")).toBeNull()
})
test("the close button only dismisses its own session's notice", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  emit("gpt-6.1-sol")
  mod.dismissOverload("another-chat")
  expect(mod.overloadNotice("chat-1")).not.toBeNull()
  mod.dismissOverload("chat-1")
  expect(mod.overloadNotice("chat-1")).toBeNull()
})

test("elapsed silence, unknown reasons and unidentified events never become capacity notices", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  emit("gpt-6.1-sol", null, "no_ack")
  emit("gpt-6.1-sol", 324, "unknown")
  emit("gpt-6.1-sol", 324, "overloaded", { sessionId: "another-chat" })
  emit("gpt-6.1-sol", 324, "overloaded", { sessionId: undefined })
  expect(mod.overloadNotice("chat-1")).toBeNull()
})

test("a capacity event can't interrupt a running tool or a request for confirmation", async () => {
  host.sessions["chat-1"] = { ...session("gpt-6.1-sol"), items: runningTool() }
  const mod = await subscribe()
  emit("gpt-6.1-sol")
  expect(mod.overloadNotice("chat-1")).toBeNull()
  host.sessions["chat-1"] = { ...session("gpt-6.1-sol"), state: "requires_action" }
  emit("gpt-6.1-sol")
  expect(mod.overloadNotice("chat-1")).toBeNull()
})

test("two conversations using the same model keep independent capacity notices", async () => {
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  host.sessions["chat-2"] = { ...session("gpt-6.1-sol"), id: "chat-2" }
  const mod = await subscribe()
  emit("gpt-6.1-sol", 324, "overloaded", { sessionId: "chat-2", requestId: "r2" })
  expect(mod.overloadNotice("chat-1")).toBeNull()
  expect(mod.overloadNotice("chat-2")?.sessionId).toBe("chat-2")
  emit("gpt-6.1-sol", 180, "overloaded", { requestId: "r1" })
  expect(mod.overloadNotice("chat-1")?.retryAfter).toBe(180)
  expect(mod.overloadNotice("chat-2")?.retryAfter).toBe(324)
})

test("the mute switch still silences an explicit overload", async () => {
  host.noticeEnabled = false
  host.sessions["chat-1"] = session("gpt-6.1-sol")
  const mod = await subscribe()
  emit("gpt-6.1-sol")
  expect(mod.overloadNotice("chat-1")).toBeNull()
})
