import type * as acp from "@agentclientprotocol/sdk/experimental/v2/unstable"
import { createSession } from "@alwith/api"
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { afterEach, beforeAll, expect, test, vi } from "vitest"

import { removeGroup, setGroup } from "@/lib/groups"
import { initI18n } from "@/lib/i18n"
import { nativeModelOverrides, type ProviderSnapshot } from "@/lib/providers"
import { orchestrationFor, setOrchestration } from "@/lib/session-orchestration"

import { OrchestrationControl } from "../orchestration-control"

const controls = vi.hoisted(() => ({
  error: vi.fn(),
  executePlan: vi.fn()
}))

vi.mock("@/lib/client", () => ({ client: { executePlan: controls.executePlan } }))
vi.mock("@/lib/chat-window-client", () => ({ RemoteChatClient: class RemoteChatClient {} }))
vi.mock("sonner", () => ({ toast: { error: controls.error } }))
// 设置 → 可用模型 only nominates the integrated ChatGPT group. Default it to "not configured" so the
// other cases see the untouched catalog; the shortlist case opts in per test.
vi.mock("@/lib/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers")>()
  return { ...actual, nativeModelOverrides: vi.fn(() => null) }
})
// The chat menu and the split both read the provider snapshot. Keep the fixture in one place so
// every surface in this suite sees the same gateway group the settings page would.
const providerSnapshot = {
  revision: 1,
  appliedRevision: 1,
  status: "applied",
  error: null,
  providers: {},
  builtInModels: {},
  managedProviders: [],
  customProviders: [
    {
      id: "hakimi",
      name: "Hakimi",
      baseUrl: "https://hakimi.example/v1",
      models: [
        { label: "Opus 5.5", api_id: "claude-opus-5-5" },
        { label: "Plain 7", api_id: "plain-7" }
      ]
    }
  ]
} as unknown as ProviderSnapshot
vi.mock("@/lib/use-providers", () => ({ useProviders: () => providerSnapshot }))

const NATIVE_A = "gpt-6-astra"
const NATIVE_B = "gpt-6-sol"
const GATEWAY = "gateway:hakimi:claude-opus-5-5"
const GATEWAY_PLAIN = "gateway:hakimi:plain-7"

function modelOption(value: string, name: string, efforts: string[], defaultEffort: string) {
  return {
    value,
    name,
    _meta: { alwith: { supportedReasoningEfforts: efforts, defaultReasoningEffort: defaultEffort } }
  }
}

function options(currentValue: string): acp.SessionConfigOption[] {
  return [
    {
      configId: "model",
      category: "model",
      name: "Model",
      type: "select",
      currentValue,
      options: [
        {
          groupId: "chatgpt",
          name: "ChatGPT",
          options: [
            modelOption(NATIVE_A, "6 Astra", ["low", "high"], "high"),
            modelOption(NATIVE_B, "6 Sol", ["low", "medium"], "low")
          ]
        },
        {
          groupId: "hakimi",
          name: "Hakimi",
          options: [
            modelOption(GATEWAY, "Opus 5.5", ["low", "high"], "low"),
            modelOption(GATEWAY_PLAIN, "Plain 7", [], "")
          ]
        }
      ]
    }
  ]
}

function session(currentValue: string, cwd = "/tmp") {
  return { ...createSession("orchestration-ui", cwd), attached: true, configOptions: options(currentValue) }
}

beforeAll(() => initI18n("en"))

afterEach(() => {
  cleanup()
  // Base UI portals live on document.body; a stale popup from one case must not swallow the next
  // case's trigger clicks in jsdom.
  document.body.innerHTML = ""
  localStorage.clear()
  setOrchestration("orchestration-ui", null)
  vi.mocked(nativeModelOverrides).mockReturnValue(null)
  controls.error.mockReset()
  controls.executePlan.mockReset()
})

test("a chat whose model left the catalog disables the split and clears a stored split with an explicit reason", async () => {
  setOrchestration("orchestration-ui", {
    planner: { model: NATIVE_A, effort: "high" },
    worker: { model: NATIVE_B, effort: "medium" }
  })
  const view = render(<OrchestrationControl session={session("ghost-model")} />)

  await waitFor(() => expect(orchestrationFor("orchestration-ui")).toBeNull())
  expect(controls.error).toHaveBeenCalledWith(expect.stringContaining("not in the model list"))

  fireEvent.click(view.getByRole("button"))
  expect(view.getByRole("switch")).toHaveAttribute("aria-disabled", "true")
  expect(
    view.getByText("The current chat's model is not in the model list, so the split cannot be enabled.")
  ).toBeVisible()
})

test("the split panel renders the shared grouped pickers", () => {
  const view = render(<OrchestrationControl session={session(NATIVE_A)} />)
  fireEvent.click(view.getByRole("button"))
  // The split panel is a custom portal, not a shared popover. It must opt into the same appearance
  // surface so menus and dialogs follow one transparency contract instead of a fixed card color.
  expect(document.querySelector('[data-appearance-surface="overlay"]')).not.toBeNull()
  fireEvent.click(view.getByRole("switch"))
  // Both role models and both effort ladders use the same combobox control as settings and the
  // chat model menu; no native <select> is left in the split panel.
  expect(view.getAllByRole("combobox").map((element) => element.getAttribute("aria-label"))).toEqual([
    "Planner (expensive)",
    "Planner effort",
    "Worker (cheaper)",
    "Worker effort"
  ])
  expect(document.querySelector("select")).toBeNull()
})

test("a group conversation renders no split control: the roster owns that session's models", () => {
  // 分工 × 拉会 are mutually exclusive. The composer already hides the control here and the client's
  // runtime gate ignores a stored split, so the component must not render a button either — one
  // that would only produce a plan with no approval path of its own.
  const directory = "/tmp/ALWith/groups/周会"
  setGroup({
    id: "group-ui-guard",
    name: "周会",
    roles: [],
    rounds: 1,
    directory,
    document: `${directory}/group.md`,
    topic: "",
    focus: "",
    materialFolders: [],
    sessionId: null,
    autoDiscuss: true
  })
  try {
    const view = render(<OrchestrationControl session={session(NATIVE_A, directory)} />)
    expect(view.container).toBeEmptyDOMElement()
  } finally {
    removeGroup("group-ui-guard")
  }
})

test("a quick-chat conversation renders no split control: a plan there could never be approved", () => {
  // The chat folder shape is the production one: each temporary chat owns `<quick-chat>/Chat/<stamp>`.
  const view = render(
    <OrchestrationControl session={session(NATIVE_A, "/Users/tester/Documents/Codex/Chat/2026-01-05 09-00-00")} />
  )
  expect(view.container).toBeEmptyDOMElement()
})

test("a stored split keeps both roles visible with their saved pair", () => {
  setOrchestration("orchestration-ui", {
    planner: { model: NATIVE_A, effort: "high" },
    worker: { model: NATIVE_B, effort: "medium" }
  })
  const view = render(<OrchestrationControl session={session(NATIVE_A)} />)
  if (controls.error.mock.calls.length > 0) throw new Error(JSON.stringify(controls.error.mock.calls))
  fireEvent.click(view.getByRole("button"))
  // Both roles are rendered through the shared grouped picker; the stored pair remains intact
  // until a role is actually changed.
  expect(view.getAllByRole("combobox").map((element) => element.getAttribute("aria-label"))).toEqual([
    "Planner (expensive)",
    "Planner effort",
    "Worker (cheaper)",
    "Worker effort"
  ])
  expect(view.getByText("6 Astra → 6 Sol")).toBeVisible()
  expect(orchestrationFor("orchestration-ui")).toEqual({
    planner: { model: NATIVE_A, effort: "high" },
    worker: { model: NATIVE_B, effort: "medium" }
  })
})
