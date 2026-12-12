import type { Session } from "@alwith/api"
import { act, cleanup, render } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"

import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"

import { TurnProgressBar } from "../turn-progress"

const overload = vi.hoisted(() => ({
  notice: null as null | {
    sessionId: string
    model: string
    modelName: string
    minutes: number | null
    retryAfter: number | null
    reason: "overloaded"
    at: number
  }
}))
// `model-overload-alert` (pulled in by the strip) imports sonner; keep it inert in tests.
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))
// The real matcher is covered in model-overload-alert.test.ts; here we only need to control the
// module-level notice and prove the row binds it to the model this turn is running on.
vi.mock("../model-overload-alert", () => ({
  matchesReportedModel: (selected: string | null, reported: string) => selected === reported,
  overloadNotice: () => overload.notice,
  dismissOverload: vi.fn(),
  subscribeOverload: (_listener: () => void) => () => {}
}))

await initI18n("zh-CN")

afterEach(() => {
  cleanup()
})

function session(overrides: Partial<Session>): Session {
  return {
    id: "turn-progress",
    cwd: "/tmp/project",
    title: null,
    state: "running",
    attached: true,
    restoring: false,
    readOnly: false,
    error: null,
    items: [],
    configOptions: [],
    usage: null,
    lastTurnUsage: null,
    turnUsage: {},
    turnEndedAt: {},
    clock: Date.now(),
    lastStopReason: null,
    commands: [],
    terminals: {},
    updatedAt: null,
    _meta: null,
    appliedThrough: 0,
    configRevision: null,
    ...overrides
  }
}

function tool(id: string, status: "completed" | "in_progress", at = Date.now()) {
  return {
    id,
    at,
    replayed: false,
    _meta: null,
    kind: "tool" as const,
    name: "shell",
    title: status === "completed" ? "python3 check.py" : "python3 daily_update.py",
    toolKind: "execute",
    status,
    content: [],
    locations: [],
    rawInput: null,
    rawOutput: null,
    endedAt: status === "completed" ? at : null
  }
}

const user = (at = Date.now()) => ({
  id: "u1",
  at,
  replayed: false,
  _meta: null,
  kind: "user" as const,
  content: [],
  echo: null
})

test("an idle session shows no progress strip", () => {
  const view = render(<TurnProgressBar session={session({ id: "turn-idle", state: "idle" })} />)
  expect(view.container.querySelector("[data-turn-progress]")).toBeNull()
})

test("a turn that just started keeps the progress row informational", () => {
  // Send and stop are one mutually exclusive control in the composer toolbar. The progress row
  // must not introduce a second stop entry above the input.
  const view = render(<TurnProgressBar session={session({ id: "turn-fresh" })} />)
  expect(view.queryByRole("button", { name: "停止" })).toBeNull()
  expect(view.queryByRole("button", { name: "切换默认模型" })).toBeNull()
})

test("the progress row never owns cancellation", () => {
  const view = render(<TurnProgressBar session={session({ id: "turn-stop" })} />)
  expect(view.container.querySelector("[data-turn-stop]")).toBeNull()
})

test("a quiet turn keeps cancellation out of the progress row", () => {
  const view = render(<TurnProgressBar session={session({ id: "turn-stop-quiet", clock: Date.now() - 190_000 })} />)
  act(() => {})
  expect(view.container.querySelector("[data-turn-stop]")).toBeNull()
})

test("a turn with no model events shows a neutral wait and the elapsed clock", () => {
  const view = render(<TurnProgressBar session={session({ id: "turn-wait" })} />)
  expect(view.getByText(/等待.+输出/)).toBeTruthy()
  expect(view.getByText("00:00")).toBeTruthy()
  // No effort badge, no tool counts, no long stage sentence on the row.
  expect(view.queryByText(/medium|本轮已完成|等待模型响应/)).toBeNull()
})

test("completed tools return to waiting for output; the count is hover-only", () => {
  const view = render(
    <TurnProgressBar
      session={session({
        id: "turn-steps",
        items: [user(), tool("t1", "completed"), tool("t2", "completed"), tool("t3", "completed")]
      })}
    />
  )
  expect(view.getByText(/等待.+输出/)).toBeTruthy()
  expect(view.getByTitle("等待模型续写（本轮已完成 3 个工具）")).toBeTruthy()
  expect(view.queryByText(/本轮已完成 3 个工具/)).toBeNull()
})

test("a tool in flight gets its own short state, with the command only on hover", () => {
  const view = render(
    <TurnProgressBar session={session({ id: "turn-tool", items: [user(), tool("t1", "in_progress")] })} />
  )
  expect(view.getByText(/调用工具中/)).toBeTruthy()
  expect(view.getByTitle("正在执行 python3 daily_update.py")).toBeTruthy()
  expect(view.queryByText(/正在执行 python3/)).toBeNull()
})

test("a waiting-for-confirmation turn has its own short state", () => {
  const view = render(<TurnProgressBar session={session({ id: "turn-confirm", state: "requires_action" })} />)
  expect(view.getByText(/等待确认/)).toBeTruthy()
})


test("a long tool run is this machine working, never a stalled model", () => {
  // The tool call ended the upstream response, so there is no request in flight while the command
  // runs. Offering "switch model" here used to cancel a data pull that was three minutes in.
  const started = Date.now() - 190_000
  const view = render(
    <TurnProgressBar
      session={session({
        id: "turn-tool-long",
        clock: started,
        items: [user(started), tool("t1", "in_progress", started)]
      })}
    />
  )
  act(() => {})
  expect(view.getByText(/调用工具中/)).toBeTruthy()
  // Nudging a command that is already running would just stack another instruction on top of it.
  expect(view.queryByRole("button", { name: "催一下" })).toBeNull()
  // "quiet" and "reconnecting" are upstream judgements; a running tool is neither.
  expect(view.queryByText(/本步已/)).toBeNull()
  expect(view.queryByText(/重连中/)).toBeNull()
})

test("a turn parked on a prompt never offers a model switch", () => {
  const started = Date.now() - 190_000
  const view = render(
    <TurnProgressBar
      session={session({ id: "turn-parked", state: "requires_action", clock: started, items: [user(started)] })}
    />
  )
  act(() => {})
  expect(view.getByText(/等待确认/)).toBeTruthy()
  expect(view.queryByRole("button", { name: "催一下" })).toBeNull()
})


test("a turn state that cannot fit marquees instead of truncating", async () => {
  const offsetWidth = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240)
  const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100)
  try {
    const view = render(<TurnProgressBar session={session({ id: "turn-marquee" })} />)
    await act(() => Promise.resolve())
    expect(view.container.querySelector("[data-turn-state-marquee]")).not.toBeNull()
    expect(view.container.querySelector(".alwith-marquee")).not.toBeNull()
  } finally {
    offsetWidth.mockRestore()
    clientWidth.mockRestore()
  }
})


function noticeFor(model: string, sessionId: string, at: number) {
  return {
    sessionId,
    model,
    modelName: model,
    minutes: 5,
    retryAfter: 300,
    reason: "overloaded" as const,
    at
  }
}

function modelOption(currentValue: string) {
  return [
    {
      configId: "model",
      category: "model",
      type: "select",
      currentValue,
      options: [{ value: currentValue, name: currentValue }]
    }
  ] as never
}

test("a capacity notice for another model never paints this turn amber", () => {
  const at = Date.now() - 45_000
  overload.notice = noticeFor("gpt-6.1-sol", "turn-model-mismatch", at)
  try {
    // Everything else says "show the overload": same session, long silence, retry-after live.
    // Only the model id differs — the notice belongs to a turn that is no longer this one.
    const view = render(
      <TurnProgressBar
        session={session({ id: "turn-model-mismatch", clock: at, configOptions: modelOption("gpt-6.1-terra") })}
      />
    )
    expect(view.container.textContent).not.toContain("过载")
    expect(view.getByText(/等待.+输出/)).toBeTruthy()
  } finally {
    overload.notice = null
  }
})

test("a capacity notice for this model still paints the row amber", () => {
  const at = Date.now() - 45_000
  overload.notice = noticeFor("gpt-6.1-sol", "turn-model-match", at)
  try {
    const view = render(
      <TurnProgressBar
        session={session({ id: "turn-model-match", clock: at, configOptions: modelOption("gpt-6.1-sol") })}
      />
    )
    expect(view.container.textContent).toContain("过载")
  } finally {
    overload.notice = null
  }
})

test("picking another model mid-turn stops the stalled model's amber row", async () => {
  // A mid-turn pick is parked until the turn settles, so `configOptions` keep naming the old
  // model. Reading only those kept the amber "at capacity" row on screen after the reader had
  // already chosen DeepSeek — the row must follow the picker (the pending choice), not the config.
  const at = Date.now() - 45_000
  overload.notice = noticeFor("gpt-6.1-sol", "turn-model-pending", at)
  const { client } = await import("@/lib/client")
  client.store.setState({ pendingModels: { "turn-model-pending": "deepseek-v4-pro" } })
  try {
    const view = render(
      <TurnProgressBar
        session={session({ id: "turn-model-pending", clock: at, configOptions: modelOption("gpt-6.1-sol") })}
      />
    )
    expect(view.container.textContent).not.toContain("过载")
    expect(view.container.textContent).not.toContain("下一轮")
    expect(view.container.querySelector("[data-turn-state]")?.getAttribute("title")).not.toContain("下一轮")
  } finally {
    act(() => client.store.setState({ pendingModels: {} }))
    overload.notice = null
  }
})

test("the elapsed clock stays in the state row without a conversation round counter", () => {
  const at = Date.now()
  const view = render(
    <TurnProgressBar
      session={session({
        id: "turn-rounds",
        items: [
          { ...user(at), id: "u1", _meta: { codex: { turnId: "turn-1" } } },
          { ...user(at), id: "steer", _meta: { codex: { turnId: "turn-1" } } },
          { ...user(at), id: "u2", _meta: { codex: { turnId: "turn-2" } } }
        ]
      })}
    />
  )
  const clock = view.container.querySelector("[data-turn-clock]")
  // The clock belongs to the state sentence, not a separate flex column pinned to the far edge.
  // A wide composer must not open a dead gap between "正在思考" and the elapsed time.
  expect(clock?.closest("[data-turn-state]")).not.toBeNull()
  expect(view.container.querySelector("[data-turn-round]")).toBeNull()
  expect(clock?.parentElement?.getAttribute("title")).toBeNull()
})

test("a turn ending mid-flight keeps the hook order stable", () => {
  // The strip bails out to null once the turn ends, and the two store subscriptions used to sit
  // below that bail-out — so finishing a turn changed the hook count and React tore the whole app
  // down with "rendered fewer/more hooks than expected" (#300 / #310), i.e. the error page.
  const running = session({ id: "turn-hook-order", items: [user()] })
  const view = render(<TurnProgressBar session={running} />)
  expect(view.container.querySelector("[data-turn-progress]")).not.toBeNull()

  expect(() => view.rerender(<TurnProgressBar session={{ ...running, state: "idle" }} />)).not.toThrow()
  expect(view.container.querySelector("[data-turn-progress]")).toBeNull()

  expect(() => view.rerender(<TurnProgressBar session={running} />)).not.toThrow()
  expect(view.container.querySelector("[data-turn-progress]")).not.toBeNull()
})

test("elapsed time alone never shows a warning or sends a nudge", () => {
  vi.useFakeTimers()
  try {
    const started = Date.now() - 200_000
    const view = render(<TurnProgressBar session={session({ id: "turn-unreported-wait", clock: started, items: [user(started)] })} />)
    act(() => vi.advanceTimersByTime(360_000))
    expect(view.getByText(/等待.+输出/)).toBeTruthy()
    expect(view.container.querySelector("[data-turn-clock]")).toBeTruthy()
    expect(view.container.querySelector("[data-turn-nudge]")).toBeNull()
    expect(view.queryByText(/无输出|本步已|上游/)).toBeNull()
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

test("a scoped retry is inline and never replaces active tools or user confirmation", () => {
  const running = session({ id: "retry-observed", items: [user()] })
  const previous = client.state.modelReconnects
  client.store.setState({ modelReconnects: { [running.id]: "observed-turn" } })
  try {
    const view = render(<TurnProgressBar session={running} />)
    expect(view.getByText(/重连中/)).toBeTruthy()
    expect(view.queryByRole("button", { name: "催一下" })).toBeNull()
    view.rerender(<TurnProgressBar session={{ ...running, state: "requires_action" }} />)
    expect(view.getByText(/等待确认/)).toBeTruthy()
    view.rerender(<TurnProgressBar session={{ ...running, items: [user(), tool("t", "in_progress")] }} />)
    expect(view.getByText(/调用工具中/)).toBeTruthy()
    view.rerender(<TurnProgressBar session={{ ...running, id: "other-session" }} />)
    expect(view.queryByText(/重连中/)).toBeNull()
  } finally {
    cleanup()
    client.store.setState({ modelReconnects: previous })
  }
})
