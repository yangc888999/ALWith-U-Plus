/**
 * One entry, three pickers: which one a surface gets is decided here and nowhere else.
 *
 * The two surfaces used to carry their own ternaries (and the composer a third fallback), which is
 * how the same screen ended up rendering two model controls (2026-11-17). The pure functions below
 * are the whole decision, so they are tested exhaustively; the component tests only prove the
 * mapping reaches the right leaf.
 */
import { createSession } from "@alwith/api"
import { act, fireEvent, render, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import { expect, test, vi } from "vitest"

import { client } from "@/lib/client"
import { initI18n } from "@/lib/i18n"

import {
  ModelEntry,
  compactModelChoiceNames,
  modelEntryKind,
  modelGateOf,
  pickerOptionsWithPendingEffort
} from "../model-entry"

vi.mock("../draft-model-select", () => ({
  DraftModelSelect: () => <div data-testid="draft-picker" />
}))
vi.mock("../recovery-model-select", () => ({
  RecoveryModelSelect: () => <div data-testid="recovery-picker" />
}))
vi.mock("@/lib/model-options", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/model-options")>()
  return {
    ...actual,
    resolveModelOptions: (() => ({
      byId: (id: string) =>
        id === "gpt-6.2-sol"
          ? { id, groupId: "chatgpt", label: "GPT 6.2 Sol", efforts: ["low", "high"], defaultEffort: "low" }
          : null
    })) as unknown as typeof actual.resolveModelOptions
  }
})
// The package menu needs a conversation host; this file tests the slot U renders around it.
vi.mock("@alwith/module-chat/conversation", () => ({
  ModelMenu: ({ onModelChange }: { onModelChange: (model: string) => void }) => (
    <div data-testid="model-menu">
      <button onClick={() => onModelChange("gateway:deepseek:deepseek-flash")}>DeepSeek</button>
      <button onClick={() => onModelChange("gpt-6.2-sol")}>GPT</button>
    </div>
  )
}))

await initI18n("en")

const modelOption = { type: "select" as const, configId: "model", name: "Model", category: "model" }
const effortOption = { type: "select" as const, configId: "reasoning_effort", name: "Effort", category: "thought_level" }

function sessionWith(configOptions: readonly unknown[], extra: Record<string, unknown> = {}) {
  return { ...createSession("chat", "/tmp/model-entry"), configOptions: configOptions as never, ...extra }
}

test("a draft gets the menu once its session exists, the picker only after a failed preparation", () => {
  const session = sessionWith([modelOption])
  expect(modelEntryKind(session, "draft")).toBe("menu")
  // No session and nothing failed yet: the slot stays empty. Offering a picker mid-preparation made
  // the control blink in and out of every new chat as it opened.
  expect(modelEntryKind(null, "draft", { failure: null, preparing: true })).toBe("none")
  expect(modelEntryKind(null, "draft", { failure: null, preparing: false })).toBe("none")
  expect(modelEntryKind(null, "draft", { failure: new Error("boom"), preparing: false })).toBe("draft")
  // Picking a model clears the card and re-enters preparation: the control must not vanish first.
  expect(modelEntryKind(null, "draft", { failure: new Error("boom"), preparing: true })).toBe("none")
})

test("a conversation gets the menu while its options load, and the recovery picker when the model option is gone", () => {
  expect(modelEntryKind(sessionWith([effortOption, modelOption]), "session")).toBe("menu")
  // Empty options are how every chat starts; the replay fills them in.
  expect(modelEntryKind(sessionWith([], { restoring: true }), "session")).toBe("menu")
  // …but a replay that already settled with no options is the revoked-model case, not a loading one.
  expect(modelEntryKind(sessionWith([], { restoring: false }), "session")).toBe("recovery")
  expect(modelEntryKind(sessionWith([effortOption]), "session")).toBe("recovery")
  expect(modelEntryKind(null, "session")).toBe("none")
})

test("the package menu fallback gets compact provider names without changing values", () => {
  const option = {
    ...modelOption,
    currentValue: "gateway:qwen:deepseek-v4.1-flash-1017",
    options: [{
      groupId: "qwen",
      name: "Qwen",
      options: [
        { value: "gateway:qwen:deepseek-v4.1-flash-1017", name: "Deepseek v4.1 Flash" },
        { value: "gateway:qwen:deepseek-v4.1-flash-1102", name: "自定义稳定版" }
      ]
    }]
  }
  const compacted = compactModelChoiceNames([option])[0] as unknown as {
    currentValue: string
    options: Array<{ options: Array<{ value: string; name: string }> }>
  }
  expect(compacted.currentValue).toBe(option.currentValue)
  expect(compacted.options[0].options).toEqual([
    { value: "gateway:qwen:deepseek-v4.1-flash-1017", name: "4.1 Flash" },
    { value: "gateway:qwen:deepseek-v4.1-flash-1102", name: "自定义稳定版" }
  ])
  expect(option.options[0].options[0].name).toBe("Deepseek v4.1 Flash")
})

test("the gate names one reason, and only ready enables the control", () => {
  const ready = sessionWith([modelOption], { attached: true })
  expect(modelGateOf(ready)).toBe("ready")
  expect(modelGateOf(ready, { preparing: true })).toBe("preparing")
  expect(modelGateOf(ready, { failure: new Error("boom") })).toBe("failed")
  expect(modelGateOf(ready, { connected: false })).toBe("offline")
  expect(modelGateOf(null)).toBe("detached")
  expect(modelGateOf(sessionWith([modelOption], { attached: false }))).toBe("detached")
  expect(modelGateOf(sessionWith([modelOption], { attached: true, restoring: true }))).toBe("restoring")
  expect(modelGateOf(sessionWith([modelOption], { attached: true, readOnly: true }))).toBe("read-only")
})

test("a pending native model absent from the session catalog hides effort until it lands", () => {
  const model = {
    ...modelOption,
    currentValue: "gpt-6.2-sol",
    options: [{ value: "gpt-6.2-sol", name: "GPT 6.2 Sol" }]
  }
  const effort = {
    ...effortOption,
    currentValue: "medium",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" }
    ]
  }
  const pending = pickerOptionsWithPendingEffort([model, effort], "gpt-6.2-sol", {
    model: "gpt-6.2-sol",
    effort: "high"
  })
  const selected = pending.find((option) => option.category === "thought_level") as unknown as {
    currentValue: string
    options: Array<{ value: string }>
  } | undefined
  // The thread's picker does not list the pending model, so its saved ladder cannot be trusted:
  // `gpt-6.2-sol` stored `xhigh` while this thread only accepts low/high/max. Wait for the switch
  // to publish the real ladder instead of parking a value the engine rejects.
  expect(selected).toBeUndefined()
})

test("a pending model already in the session catalog keeps its own effort ladder", () => {
  const model = {
    ...modelOption,
    currentValue: "gpt-6.1-sol",
    options: [{
      value: "gpt-6.1-sol",
      name: "GPT 6.1 Sol",
      _meta: { alwith: { supportedReasoningEfforts: ["low", "medium"], defaultReasoningEffort: "low" } }
    }]
  }
  const effort = {
    ...effortOption,
    currentValue: "low",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" }
    ]
  }
  const pending = pickerOptionsWithPendingEffort([model, effort], "gpt-6.1-sol", {
    model: "gpt-6.1-sol",
    effort: "medium"
  })
  const selected = pending.find((option) => option.category === "thought_level") as unknown as {
    currentValue: string
    options: Array<{ value: string }>
  }
  expect(selected.currentValue).toBe("medium")
  expect(selected.options.map((option) => option.value)).toEqual(["low", "medium"])
})

test("a failed draft preparation renders the draft picker", () => {
  const view = render(
    <ModelEntry
      surface="draft"
      session={null}
      snapshot={null}
      model={null}
      preparing={false}
      failure={new Error("acpRequest: boom")}
      connected={false}
      onChange={() => {}}
    />
  )
  try {
    expect(view.getByTestId("draft-picker")).toBeInTheDocument()
    expect(view.queryByTestId("recovery-picker")).not.toBeInTheDocument()
  } finally {
    view.unmount()
  }
})

test("a conversation without a model option renders the recovery picker", () => {
  const view = render(<ModelEntry surface="session" session={sessionWith([effortOption])} />)
  try {
    expect(view.getByTestId("recovery-picker")).toBeInTheDocument()
  } finally {
    view.unmount()
  }
})

// The trigger ellipsises in a narrow composer (index.css), so the full name must stay readable on
// hover. The slot carries it as a native title; `display: contents` keeps the toolbar layout intact.
test("the session menu slot carries the full model name as a hover title", () => {
  const option = {
    ...modelOption,
    currentValue: "gpt-6.2-sol",
    options: [{ value: "gpt-6.2-sol", name: "GPT 6.2 Sol (Long Catalogue Name)" }]
  }
  const view = render(<ModelEntry surface="session" session={sessionWith([option], { attached: true })} />)
  try {
    const slot = view.container.querySelector("div.contents")
    expect(slot).not.toBeNull()
    expect(slot?.getAttribute("title")).toBe("GPT 6.2 Sol (Long Catalogue Name)")
  } finally {
    view.unmount()
  }
})

test("Gateway and native picks use the same model setter and conversation id", () => {
  const model = { ...modelOption, currentValue: "gpt-6.2-sol", options: [] }
  const session = sessionWith([model], { attached: true })
  const setConfig = vi.spyOn(client, "setConfig").mockResolvedValue()
  const view = render(<ModelEntry surface="session" session={session} />)
  try {
    fireEvent.click(view.getByText("DeepSeek"))
    fireEvent.click(view.getByText("GPT"))
    expect(setConfig.mock.calls).toEqual([
      [session.id, "model", "gateway:deepseek:deepseek-flash"],
      [session.id, "model", "gpt-6.2-sol"]
    ])
  } finally {
    view.unmount()
    setConfig.mockRestore()
  }
})

test("the picker reports a parked choice while the running session keeps its confirmed model", async () => {
  const option = { ...modelOption, currentValue: "gpt-6.2-sol", options: [] }
  const session = sessionWith([option], { attached: true, state: "running" })
  const pendingToast = vi.spyOn(toast, "info")
  const success = vi.spyOn(toast, "success")
  const failure = vi.spyOn(toast, "error")
  const write = vi.spyOn(client, "setConfig").mockImplementation(async (id, _config, value) => {
    client.store.setState({ pendingModels: { [id]: String(value) } })
  })
  const view = render(<ModelEntry surface="session" session={session} />)
  try {
    fireEvent.click(view.getByText("DeepSeek"))
    await waitFor(() => expect(pendingToast).toHaveBeenCalledWith(expect.stringContaining("wrapping up"), expect.anything()))
    expect(success).not.toHaveBeenCalled()
    expect(view.container.querySelector("[title]")?.getAttribute("title")).toMatch(/deepseek/i)
    expect(option.currentValue).toBe("gpt-6.2-sol")
    expect(view.queryByRole("status")).toBeNull()
    act(() => client.store.setState({ pendingModels: { other: "deepseek-flash" } }))
    expect(view.container.querySelector("[title]")?.getAttribute("title")).toMatch(/sol/i)
    write.mockRejectedValueOnce(new Error("Refused"))
    fireEvent.click(view.getByText("DeepSeek"))
    await waitFor(() => expect(failure).toHaveBeenCalled())
    expect(success).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    write.mockRestore()
    pendingToast.mockRestore()
    success.mockRestore()
    failure.mockRestore()
    client.store.setState({ pendingModels: {} })
  }
})
