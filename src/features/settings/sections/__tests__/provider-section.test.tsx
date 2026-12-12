import { act, fireEvent, render, waitFor, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"

import { commands } from "@/bindings"
import { settingsFixture } from "@/lib/__tests__/settings-fixture"
import { initI18n } from "@/lib/i18n"
import { fetchOpenRouterCatalog } from "@/lib/openrouter-catalog"
import { ALL_PROVIDERS, type CustomModel, type ProviderSnapshot, pickerProviderGroups } from "@/lib/providers"
import type { SettingsAccount } from "@/lib/settings-bridge"

import { CodexAccountSummary } from "../codex-provider-section"
import { ProviderReliabilitySettings } from "../provider-reliability"
import { CustomProviderEditor, ProviderRow, ProviderTabs, retryOnRevisionConflict } from "../provider-section"

beforeAll(async () => {
  await initI18n("en")
})

beforeEach(() => {
  // The native panel now remembers the model-list token; each test starts without one.
  localStorage.clear()
})
afterEach(() => vi.restoreAllMocks())
const provider = ALL_PROVIDERS.find((item) => item.id === "qwen")
if (!provider) throw new Error("Qwen provider fixture missing")
const openrouter = ALL_PROVIDERS.find((item) => item.id === "openrouter") ?? (() => {
  throw new Error("OpenRouter provider fixture missing")
})()
const openai = ALL_PROVIDERS.find((item) => item.id === "openai")
if (!openai) throw new Error("OpenAI provider fixture missing")
function snapshot(revision: number, region = "intl"): ProviderSnapshot {
  return {
    revision,
    appliedRevision: revision,
    status: "applied",
    error: null,
    customProviders: [],
    builtInModels: {},
    managedProviders: [],
    providers: { qwen: { configured: true, disabled: false, region, base_url: null, protocol: "responses" } }
  }
}

const saveModels = vi.fn(() => Promise.try(() => []))

test("enabling an unconfigured provider opens its connection editor and focuses the key", async () => {
  const view = render(
    <ProviderRow
      provider={provider}
      saved={null}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
      connectionDefaultOpen={false}
    />
  )
  expect(view.queryByLabelText("API key")).toBeNull()
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("switch", { name: "Enable this provider" }))))
  await waitFor(() => expect(view.getByLabelText("API key")).toHaveFocus())
  expect(view.getByRole("button", { name: "Save configuration" })).toBeInTheDocument()
})

test("connection configuration starts collapsed and expands on request", async () => {
  const view = render(
    <ProviderRow
      provider={provider}
      saved={null}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
      connectionDefaultOpen={false}
    />
  )
  expect(view.queryByLabelText("API key")).toBeNull()
  const trigger = view.getByRole("button", { name: "Connection settings" })
  expect(trigger).toHaveAttribute("aria-expanded", "false")
  await act(() => Promise.try(() => fireEvent.click(trigger)))
  expect(trigger).toHaveAttribute("aria-expanded", "true")
  expect(view.getByLabelText("API key")).toBeInTheDocument()
  expect(view.getByRole("button", { name: "Save configuration" })).toBeInTheDocument()
})

test("syncing with the live catalog marks configured models it no longer lists", async () => {
  const { markUnavailableModels } = await import("@/lib/provider-availability")
  const discover = vi.fn(async () => [{ label: "Live", api_id: "live-model" }])
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "cn", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[
        { label: "Old", api_id: "old-model" },
        { label: "Live", api_id: "live-model" }
      ]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
      onDiscover={discover}
    />
  )
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Update model list" }))))
  await waitFor(() => expect(view.getByText("Remove 1 withdrawn")).toBeTruthy())
  expect(view.getAllByText("Withdrawn")).toHaveLength(1)
  markUnavailableModels(provider.id, [])
})

test("the advanced switches live in the shared reliability card and stay live", async () => {
  const { setOverload429ReminderDisabled } = await import("@/lib/overload-429-settings")
  const { setGatewayRetryEnabled } = await import("@/lib/gateway-retry-settings")
  setOverload429ReminderDisabled(false)
  setGatewayRetryEnabled(true)
  const view = render(<ProviderReliabilitySettings />)

  expect(view.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Global", "GPT", "OpenRouter"])
  expect(view.getAllByRole("list").map((list) => within(list).getAllByRole("listitem").length)).toEqual([1, 1, 2])
  expect(view.container.textContent).not.toContain("provider.scope.")
  const gateway = within(view.getByRole("region", { name: "Global" })).getByRole("switch", { name: "Retry gateway connections" })
  expect(gateway).toBeChecked()
  fireEvent.click(gateway)
  expect(gateway).not.toBeChecked()
  expect(localStorage.getItem("chat.gateway-retry-enabled")).toBe("false")

  const overloadRetry = view.getByRole("switch", { name: "Automatic retry for GPT model overload" })
  expect(overloadRetry).not.toBeChecked()
  await act(() => Promise.try(() => fireEvent.click(overloadRetry)))
  expect(overloadRetry).toBeChecked()
  expect(localStorage.getItem("chat.overload-notice-enabled")).toBe("false")

  const alerts = within(view.getByRole("region", { name: "OpenRouter" })).getByRole("switch", { name: "Retry temporary rate limits" })
  expect(alerts).not.toBeChecked()
  await act(() => Promise.try(() => fireEvent.click(alerts)))
  expect(alerts).toBeChecked()
  expect(localStorage.getItem("chat.overload-429-reminder-enabled")).toBe("false")

  expect(view.getByRole("switch", { name: "New free model alerts" })).toBeInTheDocument()
  expect(view.queryByRole("switch", { name: "Nudge a silent turn" })).toBeNull()
})

test("an untouched row follows loaded regions and submits the revision it displayed", async () => {
  const save = vi.fn(() => Promise.try(() => snapshot(3)))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "cn", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  view.rerender(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={2}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  await act(() => {
    return Promise.try(() => {
      view.getByLabelText("API key").focus()
      fireEvent.input(view.getByLabelText("API key"), { target: { value: "new-key" } })
      fireEvent.keyUp(view.getByLabelText("API key"), { key: "a" })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  expect(save.mock.calls[0]).toEqual([2, { apiKey: "new-key", region: "intl" }])
  expect((view.getByLabelText("API key") as HTMLInputElement).value).toBe("")
  await act(() => {
    return Promise.try(() => {
      view.getByLabelText("API key").focus()
      fireEvent.input(view.getByLabelText("API key"), { target: { value: "after-ack" } })
      fireEvent.keyUp(view.getByLabelText("API key"), { key: "a" })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  expect(save.mock.calls[1]).toEqual([3, { apiKey: "after-ack", region: "intl" }])
})

test("a dirty row keeps its loaded revision across another window's save and retains a rejected draft", async () => {
  const save = vi.fn(() => Promise.resolve(null))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "cn", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  await act(() => {
    return Promise.try(() => {
      view.getByLabelText("API key").focus()
      fireEvent.input(view.getByLabelText("API key"), { target: { value: "draft-key" } })
      fireEvent.keyUp(view.getByLabelText("API key"), { key: "a" })
    })
  })
  view.rerender(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={2}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  expect(save.mock.calls[0]).toEqual([1, { apiKey: "draft-key", region: "cn" }])
  expect((view.getByLabelText("API key") as HTMLInputElement).value).toBe("draft-key")
  await act(() => {
    return Promise.try(() => {
      // A built-in provider is closed via the enable switch, not a one-way Close button: the
      // card stays put with nothing calling it.
      fireEvent.click(view.getByRole("switch", { name: "Enable this provider" }))
    })
  })
  // Closing only flags the credential as disabled so the key survives for a later re-enable.
  expect(save.mock.calls[1]).toEqual([1, { disabled: true }])
})

test("a successful save advances the base without erasing text typed while it was in flight", async () => {
  let finish!: (value: ProviderSnapshot) => void
  const save = vi.fn(
    () =>
      new Promise<ProviderSnapshot>((resolve) => {
        finish = resolve
      })
  )
  const view = render(
    <ProviderRow
      provider={provider}
      saved={null}
      revision={1}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  await act(() => {
    return Promise.try(() => {
      view.getByLabelText("API key").focus()
      fireEvent.input(view.getByLabelText("API key"), { target: { value: "submitted-key" } })
      fireEvent.keyUp(view.getByLabelText("API key"), { key: "a" })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  await act(() => {
    return Promise.try(() => {
      view.getByLabelText("API key").focus()
      fireEvent.input(view.getByLabelText("API key"), { target: { value: "next-draft" } })
      fireEvent.keyUp(view.getByLabelText("API key"), { key: "a" })
    })
  })
  await act(() => {
    return Promise.try(() => {
      finish(snapshot(2, "cn"))
    })
  })
  expect((view.getByLabelText("API key") as HTMLInputElement).value).toBe("next-draft")
  view.rerender(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "cn", base_url: null, protocol: "responses" }}
      revision={2}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  expect(save.mock.calls[1]).toEqual([2, { apiKey: "next-draft", region: "cn" }])
  await act(() => {
    return Promise.try(() => {
      finish(snapshot(3, "cn"))
    })
  })
})

test("a built-in provider saves a page-configured API base URL", async () => {
  const save = vi.fn(() => Promise.try(() => snapshot(2)))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  const toggle = view.getByRole("button", { name: "API base URL" })
  expect(toggle).toHaveAttribute("aria-expanded", "false")
  expect(view.queryByRole("textbox", { name: "API base URL" })).toBeNull()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute("aria-expanded", "true")
  await act(() => {
    return Promise.try(() => {
      const input = view.getByLabelText("API base URL")
      input.focus()
      fireEvent.input(input, {
        target: { value: "https://gateway.example.test/v1" }
      })
      fireEvent.keyUp(input, { key: "a" })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Save configuration" }))
    })
  })
  expect(save.mock.calls[0]).toEqual([1, { region: "intl", baseUrl: "https://gateway.example.test/v1" }])
})

test("provider tabs show configuration state and switch the single active panel", async () => {
  const custom = {
    id: "custom_private",
    name: "Private gateway",
    baseUrl: "https://gateway.example.test/v1",
    models: [{ label: "Model A", api_id: "model-a" }]
  }
  function Harness() {
    const [active, setActive] = useState("hakimi")
    return (
      <>
        <ProviderTabs
          activeId={active}
          keys={{ hakimi: { configured: true, disabled: false, region: null, base_url: null, protocol: "responses" } }}
          customProviders={[custom]}
          managedProviders={[]}
          onSelect={setActive}
          onAdd={() => setActive("new")}
        />
        <output>{active}</output>
      </>
    )
  }
  const view = render(<Harness />)
  expect(view.getByRole("button", { name: "哈基米" }).getAttribute("aria-pressed")).toBe("true")
  expect(view.getByTestId("hakimi-status").getAttribute("data-configured")).toBe("true")
  // Every catalog provider is offered; only a saved key marks its tab configured.
  expect(view.getByTestId("qwen-status").getAttribute("data-configured")).toBe("false")

  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Private gateway" }))
    })
  })
  expect(view.getByText("custom_private")).toBeTruthy()
})

const customProvider = {
  id: "custom_private",
  name: "Private gateway",
  baseUrl: "https://gateway.example.test/v1",
  models: [{ label: "Model A", api_id: "model-a" }]
}

async function enterText(input: HTMLElement, value: string): Promise<void> {
  await act(() => {
    return Promise.try(() => {
      input.focus()
      fireEvent.input(input, { target: { value } })
      fireEvent.keyUp(input, { key: "a" })
    })
  })
}

test("custom model previews reflect edits and keep the JSON draft when reopened", async () => {
  const save = vi.fn(() => Promise.resolve(true))
  const saved = vi.fn(() => {})
  const view = render(
    <CustomProviderEditor provider={customProvider} revision={7} busy={false} onSave={save} onSaved={saved} />
  )
  expect(view.getByText("Model A")).toBeTruthy()
  expect(view.queryByLabelText("Models (JSON)")).toBeNull()
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  const draft = '[{"label":"Model B","api_id":"model-b","contextWindow":32000}]'
  await enterText(view.getByLabelText("Models (JSON)"), draft)
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Preview models" }))))
  expect(view.getByText("Model B")).toBeTruthy()
  expect(view.getAllByText("model-b").length).toBeGreaterThan(0)
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  expect((view.getByLabelText("Models (JSON)") as HTMLTextAreaElement).value).toBe(draft)
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Save configuration" }))))
  expect(save.mock.calls).toEqual([[7, { ...customProvider, fastModels: [], models: JSON.parse(draft) as unknown }]])
  expect(saved.mock.calls).toEqual([[customProvider.id]])
})

test("custom gateways collapse disabled models and retain their status when saved", async () => {
  const save = vi.fn(async () => true)
  const view = render(<CustomProviderEditor
    provider={{ ...customProvider, models: [...customProvider.models, { label: "Saved disabled", api_id: "model-off", enabled: false }] }}
    revision={1}
    busy={false}
    active={false}
    onSave={save}
    onSaved={vi.fn()}
  />)
  const disclosure = view.getByRole("button", { name: /Not enabled/ })
  expect(disclosure).toHaveAttribute("aria-expanded", "false")
  expect(view.queryByText("Saved disabled")).toBeNull()
  fireEvent.click(disclosure)
  expect(view.getByText("Saved disabled")).toBeVisible()
  const enabledModel = view.getByText("Model A").closest<HTMLElement>("[data-custom-model]")!
  fireEvent.click(within(enabledModel).getByRole("switch", { name: "Offer this model in the picker" }))
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Save configuration" })) })
  expect(save).toHaveBeenCalledWith(1, expect.objectContaining({ models: [
    { label: "Model A", api_id: "model-a", enabled: false },
    { label: "Saved disabled", api_id: "model-off", enabled: false }
  ] }))
})

test("a built-in vendor searches disabled rows without leaving them open after clearing the query", () => {
  const view = render(<ProviderRow
    provider={provider}
    saved={null}
    revision={1}
    busy={false}
    active={false}
    models={[{ label: "Enabled Qwen", api_id: "qwen-on" }, { label: "Disabled Qwen", api_id: "qwen-off", enabled: false }]}
    onSave={vi.fn()}
    onSaveModels={vi.fn()}
  />)
  expect(view.getByRole("button", { name: /Not enabled/ })).toHaveAttribute("aria-expanded", "false")
  expect(view.queryByText("Disabled Qwen")).toBeNull()
  const search = view.getByPlaceholderText("Filter by name or id")
  fireEvent.change(search, { target: { value: "Disabled Qwen" } })
  expect(view.getByText("Disabled Qwen")).toBeVisible()
  fireEvent.change(search, { target: { value: "" } })
  expect(view.queryByText("Disabled Qwen")).toBeNull()
  fireEvent.click(view.getByRole("button", { name: "Bulk select" }))
  fireEvent.click(view.getByRole("button", { name: "Select all shown" }))
  expect(view.getByText("1 selected")).toBeVisible()
})

test("invalid model JSON stays editable and cannot be saved or hidden by preview", async () => {
  const save = vi.fn(() => Promise.resolve(true))
  const view = render(
    <CustomProviderEditor provider={customProvider} revision={1} busy={false} onSave={save} onSaved={() => {}} />
  )
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  await enterText(view.getByLabelText("Models (JSON)"), "[]")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Preview models" }))))
  expect(view.getByLabelText("Models (JSON)").getAttribute("aria-invalid")).toBe("true")
  expect(view.getByRole("alert").textContent).toBe("Add at least one model")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Save configuration" }))))
  expect(save).not.toHaveBeenCalled()
  expect((view.getByLabelText("Models (JSON)") as HTMLTextAreaElement).value).toBe("[]")
})

test("a new custom provider starts with the model editor open and masks its API key", async () => {
  const view = render(
    <CustomProviderEditor
      provider={null}
      revision={1}
      busy={false}
      onSave={() => Promise.resolve(true)}
      onSaved={() => {}}
    />
  )
  expect(view.getByLabelText("Models (JSON)")).toBeTruthy()
  expect(view.getByRole("button", { name: "Save configuration" }).hasAttribute("disabled")).toBe(true)
  await enterText(view.getByLabelText("API key"), "draft-key")
  expect(view.getByLabelText("API key").getAttribute("type")).toBe("password")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Show key" }))))
  expect(view.getByLabelText("API key").getAttribute("type")).toBe("text")
  expect((view.getByLabelText("API key") as HTMLInputElement).value).toBe("draft-key")
})

test("syncing models offers them one at a time; + adds a model to the list and - removes it", async () => {
  const discover = vi.fn(() =>
    Promise.resolve([
      {
        label: "Claude Opus 5.5",
        api_id: "claude-opus-5-5",
        contextWindow: 1_000_000,
        reasoningLevels: ["low", "medium", "high", "max"],
        defaultReasoningLevel: "medium"
      },
      { label: "GLM 4.7", api_id: "glm-4.7" }
    ])
  )
  const view = render(
    <CustomProviderEditor
      provider={null}
      revision={1}
      busy={false}
      onSave={() => Promise.resolve(true)}
      onSaved={() => {}}
      onDiscover={discover}
    />
  )
  await enterText(view.getByLabelText("API base URL"), "https://gateway.example.test/v1")
  await enterText(view.getByLabelText("API key"), "draft-key")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Update model list" }))))

  expect(discover).toHaveBeenCalledWith({
    baseUrl: "https://gateway.example.test/v1",
    apiKey: "draft-key"
  })
  // The fetch only reports what the endpoint offers; nothing was merged into the list yet.
  expect(view.getByRole("status").textContent).toBe("Found 2 models on the endpoint.")
  // Discovered models group by family, collapsed; open both to reach their rows.
  await act(() => Promise.try(() => fireEvent.click(view.getByText("Claude"))))
  await act(() => Promise.try(() => fireEvent.click(view.getByText("Zhipu"))))
  expect(view.getByText("Claude Opus 5.5")).toBeTruthy()
  expect(view.getByText("GLM 4.7")).toBeTruthy()
  expect(view.getAllByRole("button", { name: "Add to model list" })).toHaveLength(2)
  expect(view.queryByRole("button", { name: "Remove from model list" })).toBeNull()

  // + adds exactly the picked model, with the endpoint's metadata.
  await act(() => Promise.try(() => fireEvent.click(view.getAllByRole("button", { name: "Add to model list" })[0])))
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  expect(JSON.parse((view.getByLabelText("Models (JSON)") as HTMLTextAreaElement).value)).toEqual([
    {
      label: "My Model",
      api_id: "model-id",
      contextWindow: 200000,
      reasoningLevels: ["low", "medium", "high"],
      defaultReasoningLevel: "medium"
    },
    {
      label: "Claude Opus 5.5",
      api_id: "claude-opus-5-5",
      contextWindow: 1_000_000,
      reasoningLevels: ["low", "medium", "high", "max"],
      defaultReasoningLevel: "medium"
    }
  ])
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Preview models" }))))
  // The added Claude row offers - in the preview and in the fetched list (My Model offers -
  // there as well); the other fetched model still offers +.
  expect(view.getAllByRole("button", { name: "Remove from model list" })).toHaveLength(3)
  expect(view.getAllByRole("button", { name: "Add to model list" })).toHaveLength(1)

  // - removes it again, leaving the list as it was.
  await act(() =>
    Promise.try(() => fireEvent.click(view.getAllByRole("button", { name: "Remove from model list" })[1]))
  )
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  expect(JSON.parse((view.getByLabelText("Models (JSON)") as HTMLTextAreaElement).value)).toEqual([
    {
      label: "My Model",
      api_id: "model-id",
      contextWindow: 200000,
      reasoningLevels: ["low", "medium", "high"],
      defaultReasoningLevel: "medium"
    }
  ])
})

test("syncing an existing provider reuses its saved key and surfaces failures", async () => {
  const discover = vi.fn(() => Promise.reject(new Error("HTTP 401")))
  const view = render(
    <CustomProviderEditor
      provider={customProvider}
      revision={1}
      busy={false}
      onSave={() => Promise.resolve(true)}
      onSaved={() => {}}
      onDiscover={discover}
    />
  )
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Edit JSON" }))))
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Update model list" }))))
  expect(discover).toHaveBeenCalledWith({
    baseUrl: customProvider.baseUrl,
    providerId: customProvider.id
  })
  expect(view.getByRole("alert").textContent).toBe("Could not update the model list: HTTP 401")
  expect(JSON.parse((view.getByLabelText("Models (JSON)") as HTMLTextAreaElement).value)).toEqual(customProvider.models)
})

test("Codex loading resolves to real usage without presenting a signed-out action", async () => {
  const signOut = vi.fn(() => {})
  const view = render(<CodexAccountSummary account={undefined} disabled={false} onSignOut={signOut} />)
  expect(view.getByLabelText("ChatGPT").getAttribute("aria-busy")).toBe("true")
  expect(view.queryByRole("button")).toBeNull()
  const account: SettingsAccount = {
    account: { account: { type: "chatgpt", email: "test@example.test", planType: "pro" }, requiresOpenaiAuth: true },
    rateLimits: {
      limitId: null,
      limitName: null,
      credits: null,
      spendControlReached: null,
      planType: "pro",
      primary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: null },
      secondary: null
    }
  }
  view.rerender(<CodexAccountSummary account={account} disabled={false} onSignOut={signOut} />)
  expect(view.getByLabelText("ChatGPT").getAttribute("aria-busy")).toBe("false")
  expect(view.getByText("test@example.test · Pro")).toBeTruthy()
  expect(view.getAllByRole("progressbar")).toHaveLength(1)
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("73")
  expect(view.getByText("73% remaining")).toBeTruthy()
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button"))))
  expect(signOut).toHaveBeenCalledTimes(1)
  view.rerender(<CodexAccountSummary account={null} disabled={false} onSignOut={signOut} />)
  expect(view.getByText("Unable to read account status")).toBeTruthy()
  expect(view.queryByText("Not signed in")).toBeNull()
  expect(view.queryByRole("progressbar")).toBeNull()
  expect(view.queryByRole("button")).toBeNull()
  view.rerender(
    <CodexAccountSummary
      account={{ account: { account: null, requiresOpenaiAuth: true }, rateLimits: null }}
      disabled={false}
      onSignOut={signOut}
    />
  )
  expect(view.getByText("Not signed in")).toBeTruthy()
  expect(view.queryByText("Unable to read account status")).toBeNull()
})

const catalogModels = [
  {
    label: "Qwen Max",
    api_id: "qwen-max",
    contextWindow: 32768,
    reasoningLevels: ["low", "high"],
    defaultReasoningLevel: "low"
  },
  { label: "Qwen Plus", api_id: "qwen-plus" }
]

test("built-in models render as editable rows and save the edited catalog", async () => {
  const save = vi.fn((_revision: number, _models: unknown[]) => Promise.try(() => catalogModels))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={catalogModels}
      onSave={vi.fn()}
      onSaveModels={save}
    />
  )
  // Rows render collapsed (name + switch + actions); the editable fields open on demand.
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByText("Qwen Max"))
      fireEvent.click(view.getByText("Qwen Plus"))
    })
  })
  expect(view.getAllByLabelText(/^Display name/).length).toBe(2)
  expect((view.getByLabelText("Display name 1") as HTMLInputElement).value).toBe("Qwen Max")
  expect((view.getByLabelText("Model ID 2") as HTMLInputElement).value).toBe("qwen-plus")
  expect((view.getByLabelText("Context window 1") as HTMLInputElement).value).toBe("32768")

  await act(() => {
    return Promise.try(() => {
      fireEvent.input(view.getByLabelText("Display name 1"), { target: { value: "Qwen Max Turbo" } })
      fireEvent.input(view.getByLabelText("Model ID 2"), { target: { value: "qwen-plus-v2" } })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getAllByRole("button", { name: "Save models" })[0])
    })
  })
  expect(save).toHaveBeenCalledTimes(1)
  const submitted = save.mock.calls[0]?.[1] as { label: string; api_id: string }[]
  expect(submitted[0]?.label).toBe("Qwen Max Turbo")
  expect(submitted[1]?.api_id).toBe("qwen-plus-v2")
})

test("duplicate model ids are rejected before anything is saved", async () => {
  const save = vi.fn(() => Promise.try(() => catalogModels))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={catalogModels}
      onSave={vi.fn()}
      onSaveModels={save}
    />
  )
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByText("Qwen Plus"))
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.input(view.getByLabelText("Model ID 2"), { target: { value: "qwen-max" } })
    })
  })
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getAllByRole("button", { name: "Save models" })[0])
    })
  })
  expect(save).not.toHaveBeenCalled()
  expect(view.getByRole("alert").textContent).toContain("Duplicate model ID")
})

test("a model can be added and removed from the table", async () => {
  const save = vi.fn(() => Promise.try(() => catalogModels))
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={catalogModels}
      onSave={vi.fn()}
      onSaveModels={save}
    />
  )
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getByRole("button", { name: "Add model" }))
    })
  })
  // Collapsed rows still expose one remove button each; the added row starts empty and closed.
  const removeButtons = () => view.getAllByRole("button", { name: "Remove model" }).length
  expect(removeButtons()).toBe(3)
  await act(() => {
    return Promise.try(() => {
      fireEvent.click(view.getAllByRole("button", { name: "Remove model" })[2])
    })
  })
  expect(removeButtons()).toBe(2)
})

test("the OpenAI panel lists models with a pasted key", async () => {
  const openai = ALL_PROVIDERS.find((item) => item.native === true)
  if (!openai) throw new Error("native provider fixture missing")
  const discover = vi.fn(() => Promise.resolve([{ label: "GPT-6 Luna", api_id: "gpt-6-luna" }]))
  const saveModels = vi.fn(() => Promise.resolve([]))
  const view = render(
    <ProviderRow
      provider={openai}
      native
      saved={null}
      revision={1}
      busy={false}
      models={[{ label: "GPT-6.1 Sol", api_id: "gpt-6.1-sol" }]}
      onSave={vi.fn(() => Promise.resolve(null))}
      onSaveModels={saveModels}
      onDiscover={discover}
    />
  )

  // The separate API import opens a prompt instead of using a ChatGPT login as an API key.
  const connection = view.getByRole("button", { name: "Connection settings" })
  expect(connection).toHaveAttribute("aria-expanded", "false")
  expect(view.queryByLabelText("API key")).toBeNull()
  fireEvent.click(connection)
  expect(connection).toHaveAttribute("aria-expanded", "true")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Import models from API" }))))
  expect(discover).not.toHaveBeenCalled()
  const dialog = view.getByRole("dialog")
  const field = within(dialog).getByLabelText("API key") as HTMLInputElement
  expect(field.getAttribute("type")).toBe("password")
  // Nothing to send until a key is typed.
  expect((within(dialog).getByRole("button", { name: "Fetch models" }) as HTMLButtonElement).disabled).toBe(true)

  await enterText(field, "sk-test")
  await act(() => Promise.try(() => fireEvent.click(within(dialog).getByRole("button", { name: "Fetch models" }))))

  // Exactly the call `curl https://api.openai.com/v1/models -H "Authorization: Bearer …"` makes.
  expect(discover).toHaveBeenCalledWith({ baseUrl: "https://api.openai.com/v1", apiKey: "sk-test" })
  // Discovered models join the table; saving them stays a separate, explicit step.
  expect(view.getByText("GPT-6 Luna")).toBeTruthy()
  expect(saveModels).not.toHaveBeenCalled()
})

test("Codex account refresh uses no API key and rebases unsaved native edits", async () => {
  if (!openai) throw new Error("native provider fixture missing")
  const provider = openai
  const refresh = vi.spyOn(commands, "providersRefreshNativeModels").mockResolvedValue(3)
  const api = vi.fn(async () => [])
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const initial = [{ label: "Second", api_id: "gpt-6-sol" }, { label: "First", api_id: "gpt-6-astra" }]
  const renderRow = (models: CustomModel[], revision: number) => (
    <ProviderRow provider={provider} native saved={null} revision={revision} busy={false} models={models}
      onSave={vi.fn()} onSaveModels={save} onDiscover={api} />
  )
  const view = render(renderRow(initial, 1))
  fireEvent.click(view.getByText("First"))
  fireEvent.input(view.getByLabelText("Display name 2"), { target: { value: "My Astra" } })
  fireEvent.click(within(view.getByText("Second").closest<HTMLElement>("[data-model-row]")!)
    .getByRole("switch", { name: "Offer this model in the picker" }))
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Update model list" })) })
  expect(refresh).toHaveBeenCalledWith({ force: true })
  expect(api).not.toHaveBeenCalled()
  expect(view.queryByRole("dialog")).toBeNull()
  view.rerender(renderRow([
    ...initial,
    { label: "New model", api_id: "gpt-new", reasoningLevels: ["low", "high"], defaultReasoningLevel: "high" }
  ], 2))
  expect(view.getByText("My Astra")).toBeTruthy()
  expect(view.getByText("New model")).toBeTruthy()
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Save models" })) })
  const [revision, models] = save.mock.calls[0]!
  expect(revision).toBe(2)
  expect(models.map((model) => model.api_id)).toEqual(["gpt-6-sol", "gpt-6-astra", "gpt-new"])
  expect(models[0]?.enabled).toBe(false)
  expect(models[1]?.label).toBe("My Astra")
  expect(models[2]?.defaultReasoningLevel).toBe("high")
})

test("a rejected key reports inside the dialog, not as a toast", async () => {
  const openai = ALL_PROVIDERS.find((item) => item.native === true)
  if (!openai) throw new Error("native provider fixture missing")
  const discover = vi.fn(() =>
    Promise.reject(new Error("The provider returned HTTP 401: Incorrect API key provided: sk-wrong"))
  )
  const view = render(
    <ProviderRow
      provider={openai}
      native
      saved={null}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn(() => Promise.resolve(null))}
      onSaveModels={vi.fn(() => Promise.resolve([]))}
      onDiscover={discover}
    />
  )
  fireEvent.click(view.getByRole("button", { name: "Connection settings" }))
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Import models from API" }))))
  const dialog = view.getByRole("dialog")
  await enterText(within(dialog).getByLabelText("API key"), "sk-wrong")
  await act(() => Promise.try(() => fireEvent.click(within(dialog).getByRole("button", { name: "Fetch models" }))))

  // The vendor's sentence is replaced by something the reader can act on.
  const alert = within(dialog).getByRole("alert")
  expect(alert.textContent).toContain("That API key was rejected (HTTP 401)")
  expect(alert.textContent).not.toContain("Incorrect API key provided")
  // The dialog stays open with the key, so a typo can be fixed instead of retyped.
  expect((within(dialog).getByLabelText("API key") as HTMLInputElement).value).toBe("sk-wrong")
})

test("a key with non-ASCII characters never reaches the endpoint", async () => {
  const openai = ALL_PROVIDERS.find((item) => item.native === true)
  if (!openai) throw new Error("native provider fixture missing")
  const discover = vi.fn(() => Promise.resolve([]))
  const view = render(
    <ProviderRow
      provider={openai}
      native
      saved={null}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn(() => Promise.resolve(null))}
      onSaveModels={vi.fn(() => Promise.resolve([]))}
      onDiscover={discover}
    />
  )
  fireEvent.click(view.getByRole("button", { name: "Connection settings" }))
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Import models from API" }))))
  const dialog = view.getByRole("dialog")
  await enterText(within(dialog).getByLabelText("API key"), "sk-abc，def")

  expect(within(dialog).getByRole("alert").textContent).toContain("non-ASCII characters")
  const submit = within(dialog).getByRole("button", { name: "Fetch models" }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  await act(() => Promise.try(() => fireEvent.click(submit)))
  expect(discover).not.toHaveBeenCalled()
})

test("a failed usage read is worded differently from a plan that has no windows", () => {
  const signOut = vi.fn(() => {})
  const view = render(
    <CodexAccountSummary
      account={{
        account: {
          account: { type: "chatgpt", email: "test@example.test", planType: "pro" },
          requiresOpenaiAuth: true
        },
        rateLimits: null,
        rateLimitsError: true
      }}
      disabled={false}
      onSignOut={signOut}
    />
  )
  expect(view.getByText("Usage is not readable right now; retrying automatically")).toBeTruthy()
  expect(view.queryByText("No usage data")).toBeNull()
})

test("a stale snapshot keeps its numbers and says how old they are", () => {
  const signOut = vi.fn(() => {})
  const capturedAt = new Date("2026-11-03T09:30:00").getTime()
  const view = render(
    <CodexAccountSummary
      account={{
        account: {
          account: { type: "chatgpt", email: "test@example.test", planType: "pro" },
          requiresOpenaiAuth: true
        },
        rateLimits: {
          limitId: null,
          limitName: null,
          credits: null,
          spendControlReached: null,
          planType: "pro",
          primary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: null },
          secondary: null
        },
        rateLimitsCapturedAt: capturedAt,
        rateLimitsStale: true
      }}
      disabled={false}
      onSignOut={signOut}
    />
  )
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("73")
  expect(view.getByRole("status").textContent).toContain("2026/11/03 09:30")
  expect(view.queryByText("Usage is not readable right now; retrying automatically")).toBeNull()
})

test("a fresh read still says when the numbers were captured", () => {
  const capturedAt = new Date("2026-11-05T21:30:00").getTime()
  const view = render(
    <CodexAccountSummary
      account={{
        account: {
          account: { type: "chatgpt", email: "test@example.test", planType: "pro" },
          requiresOpenaiAuth: true
        },
        rateLimits: {
          limitId: null,
          limitName: null,
          credits: null,
          spendControlReached: null,
          planType: "pro",
          primary: { usedPercent: 27, windowDurationMins: 10080, resetsAt: null },
          secondary: null
        },
        rateLimitsCapturedAt: capturedAt,
        rateLimitsStale: false
      }}
      disabled={false}
      onSignOut={vi.fn(() => {})}
    />
  )
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("73")
  expect(view.getByRole("status").textContent).toContain("Data updated 2026/11/05 21:30")
  expect(view.queryByText("No usage data")).toBeNull()
})

const openRouterKey = { configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" } as const
const openRouterReply = JSON.stringify({
  total_count: 3,
  links: { next: null },
  data: [
    { id: "vendor/old:free", name: "Old Free", created: 100, pricing: { prompt: "0", completion: "0" } },
    { id: "vendor/paid:free", name: "Paid Gamma", created: 300, pricing: { prompt: "1", completion: "0" } },
    { id: "vendor/new", name: "New Free", created: 200, pricing: { prompt: "0", completion: "0" } }
  ]
})

function openRouterRow(
  models: CustomModel[],
  save: (revision: number, rows: CustomModel[]) => Promise<CustomModel[] | null>,
  revision = 1,
  metadata?: Pick<Parameters<typeof ProviderRow>[0], "newModelIds" | "freeProfiles">
) {
  return (
    <ProviderRow
      provider={openrouter}
      saved={openRouterKey}
      revision={revision}
      busy={false}
      active={false}
      models={models}
      onSave={vi.fn()}
      onSaveModels={save}
      {...metadata}
    />
  )
}

function modelNames(host: HTMLElement): string[] {
  return [...host.querySelectorAll("[data-model-name]")].map((name) => name.textContent ?? "")
}

test("OpenRouter puts enabled models first and shows launch metadata below the name", async () => {
  vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  await fetchOpenRouterCatalog()
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([
    { label: "Old Free", api_id: "vendor/old:free", enabled: false },
    { label: "Paid Gamma", api_id: "vendor/paid:free", enabled: false },
    { label: "New Free", api_id: "vendor/new" }
  ], save, 1, {
    newModelIds: ["vendor/new"],
    freeProfiles: new Map([["vendor/new", { id: "vendor/new", score: 75, recommended: true, multimodal: true }]])
  }))
  expect(modelNames(view.container)).toEqual(["New Free"])
  fireEvent.click(view.getByRole("button", { name: /Not enabled/ }))
  expect(modelNames(view.container)).toEqual(["New Free", "Paid Gamma", "Old Free"])
  const row = view.getByText("New Free").closest<HTMLElement>("[data-model-row]")!
  const metadata = row.querySelector("[data-model-metadata]")!
  expect(metadata.querySelector("time")).toHaveAttribute("datetime", new Date(200_000).toISOString())
  expect(metadata).toHaveTextContent("NewRecommendedMultimodal")
  expect(view.getByText("New Free").closest("[data-model-metadata]")).toBeNull()
  expect(view.queryByText(/Measured in tokens/)).toBeNull()
  fireEvent.click(within(row).getByRole("button", { name: /New Free/ }))
  expect(within(row).getByRole("spinbutton", { name: "Context window 1" })).toHaveAccessibleDescription(/Measured in tokens/)

  const disabled = view.getByText("Old Free").closest<HTMLElement>("[data-model-row]")!
  expect(within(disabled).getByRole("button", { name: "Drag to reorder" })).toHaveAttribute("aria-disabled", "false")
  fireEvent.click(within(disabled).getByRole("switch", { name: "Offer this model in the picker" }))
  expect(modelNames(view.container)).toEqual(["New Free", "Old Free", "Paid Gamma"])
})

test("OpenRouter drag stays within its availability group and saves the picker order", async () => {
  settingsFixture({ "providers.openrouterFreeOnly": false })
  const fetcher = vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  await fetchOpenRouterCatalog()
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([
    { label: "New Free", api_id: "vendor/new" },
    { label: "Old Free", api_id: "vendor/old:free" },
    { label: "Paid Gamma", api_id: "vendor/paid:free", enabled: false }
  ], save))
  fireEvent.click(view.getByRole("button", { name: /Not enabled/ }))
  const rows = [...view.container.querySelectorAll<HTMLElement>("[data-model-row]")]
  rows.forEach((row, index) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 50, 400, 40)))
  const grip = within(rows[0]!).getByRole("button", { name: "Drag to reorder" })
  Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() })
  const pointer = { pointerId: 7, button: 0, isPrimary: true, clientY: 20 }
  fireEvent.pointerDown(grip, pointer)
  fireEvent.pointerMove(grip, { ...pointer, clientY: 70 })
  fireEvent.pointerCancel(grip, { ...pointer, clientY: 70 })
  expect(save).not.toHaveBeenCalled()
  fireEvent.pointerDown(grip, pointer)
  fireEvent.pointerUp(grip, { ...pointer, clientY: 120 })
  expect(save).not.toHaveBeenCalled()
  fireEvent.pointerDown(grip, pointer)
  fireEvent.pointerMove(grip, { ...pointer, clientY: 70 })
  await act(async () => { fireEvent.pointerUp(grip, { ...pointer, clientY: 70 }) })
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0]?.[1].map((model) => model.api_id)).toEqual(["vendor/old:free", "vendor/new", "vendor/paid:free"])
  expect(modelNames(view.container)).toEqual(["Old Free", "New Free", "Paid Gamma"])

  const response = JSON.parse(openRouterReply)
  response.data.push({ id: "vendor/added", name: "Latest Free", created: 400, pricing: { prompt: "0", completion: "0" } })
  response.total_count += 1
  fetcher.mockResolvedValue(JSON.stringify(response))
  fireEvent.click(view.getByRole("button", { name: "Update model list" }))
  await view.findByText("Latest Free")
  const persisted = save.mock.calls[1]![1]
  expect(modelNames(view.container)).toEqual(["Old Free", "New Free", "Latest Free", "Paid Gamma"])
  const picker = pickerProviderGroups({ ...snapshot(2), providers: { openrouter: openRouterKey }, builtInModels: { openrouter: persisted } })
  expect(picker[0]?.models.map((model) => model.id)).toEqual(["vendor/old:free", "vendor/new", "vendor/added"])
  view.unmount()
  expect(modelNames(render(openRouterRow(persisted, save, 2)).container)).toEqual(["Old Free", "New Free", "Latest Free"])
})

test("OpenRouter keeps manually reordered disabled models ahead of the date fallback after refreshing and reopening", async () => {
  settingsFixture({ "providers.openrouterFreeOnly": false })
  const fetcher = vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  await fetchOpenRouterCatalog()
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([
    { label: "New Free", api_id: "vendor/new" },
    { label: "Old Free", api_id: "vendor/old:free", enabled: false },
    { label: "Paid Gamma", api_id: "vendor/paid:free", enabled: false }
  ], save))
  fireEvent.click(view.getByRole("button", { name: /Not enabled/ }))
  expect(modelNames(view.container)).toEqual(["New Free", "Paid Gamma", "Old Free"])
  const rows = [...view.container.querySelectorAll<HTMLElement>("[data-model-row]")]
  rows.forEach((row, index) => vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 50, 400, 40)))
  const grip = within(rows[2]!).getByRole("button", { name: "Drag to reorder" })
  Object.defineProperty(grip, "setPointerCapture", { value: vi.fn() })
  const pointer = { pointerId: 7, button: 0, isPrimary: true, clientY: 120 }
  fireEvent.pointerDown(grip, pointer)
  fireEvent.pointerMove(grip, { ...pointer, clientY: 70 })
  await act(async () => { fireEvent.pointerUp(grip, { ...pointer, clientY: 70 }) })
  expect(modelNames(view.container)).toEqual(["New Free", "Old Free", "Paid Gamma"])
  expect(save.mock.calls[0]![1].filter((model) => model.enabled === false).map((model) => model.api_id)).toEqual([
    "vendor/old:free", "vendor/paid:free"
  ])
  fireEvent.click(view.getByRole("button", { name: "Update model list" }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  const persisted = save.mock.calls[1]![1]
  const refreshed = JSON.parse(openRouterReply)
  refreshed.data.find((model: { id: string }) => model.id === "vendor/paid:free").created = 450
  fetcher.mockResolvedValue(JSON.stringify(refreshed))
  await act(async () => { await fetchOpenRouterCatalog() })
  expect(modelNames(view.container)).toEqual(["New Free", "Old Free", "Paid Gamma"])
  view.unmount()
  const reopened = render(openRouterRow(persisted, save, 2))
  fireEvent.click(reopened.getByRole("button", { name: /Not enabled/ }))
  expect(modelNames(reopened.container)).toEqual(["New Free", "Old Free", "Paid Gamma"])
})

test("OpenRouter update saves only officially free live models, ordered newest first", async () => {
  settingsFixture({ "providers.openrouterFreeOnly": true })
  vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([
    { label: "My name", api_id: "vendor/old:free", enabled: false },
    { label: "Withdrawn", api_id: "vendor/gone:free" },
    { label: "Paid Gamma", api_id: "vendor/paid:free" }
  ], save))
  expect(view.getByRole("switch", { name: "Free only" })).toBeChecked()
  expect(view.getByText("Paid Gamma")).toBeTruthy() // Policy, not an instant table filter.
  fireEvent.click(view.getByRole("button", { name: "Update model list" }))
  await waitFor(() => expect(view.getByText("New Free")).toBeTruthy())
  expect(save.mock.calls[0]?.[1]).toEqual([
    { label: "New Free", api_id: "vendor/new" },
    { label: "My name", api_id: "vendor/old:free", enabled: false }
  ])
  expect(view.queryByText("Withdrawn")).toBeNull()
  expect(view.queryByText("Paid Gamma")).toBeNull()
})

test("OpenRouter update policy survives reopening, and off saves paid models too", async () => {
  const fixture = settingsFixture({ "providers.openrouterFreeOnly": true })
  vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const initial = render(openRouterRow([], save))
  await act(async () => { fireEvent.click(initial.getByRole("switch", { name: "Free only" })) })
  expect(fixture.values.get("providers.openrouterFreeOnly")).toBe(false)
  expect(save).not.toHaveBeenCalled()
  initial.unmount()
  const view = render(openRouterRow([], save))
  expect(view.getByRole("switch", { name: "Free only" })).not.toBeChecked()
  fireEvent.click(view.getByRole("button", { name: "Update model list" }))
  await waitFor(() => expect(view.getByText("Paid Gamma")).toBeTruthy())
  expect(save.mock.calls[0]?.[1].map((model) => model.api_id)).toEqual(["vendor/paid:free", "vendor/new", "vendor/old:free"])
})

test("deleting the last OpenRouter model persists empty and background discovery never restores it", async () => {
  settingsFixture({ "providers.openrouterFreeOnly": true })
  vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply)
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([{ label: "Old Free", api_id: "vendor/old:free" }], save))
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Remove model" })) })
  expect(save.mock.calls[0]?.[1]).toEqual([])
  const persisted = save.mock.calls[0]?.[1] ?? []
  await act(async () => { await fetchOpenRouterCatalog() })
  expect(view.queryByText("Old Free")).toBeNull()
  view.unmount()
  const reopened = render(openRouterRow(persisted, save, 2))
  expect(reopened.queryByText("Old Free")).toBeNull()
  expect(pickerProviderGroups({ ...snapshot(2), providers: { openrouter: openRouterKey }, builtInModels: { openrouter: persisted } })[0]?.models).toEqual([])
  expect(save).toHaveBeenCalledTimes(1)
  fireEvent.click(reopened.getByRole("button", { name: "Update model list" }))
  await waitFor(() => expect(reopened.getByText("Old Free")).toBeTruthy())
})

test("OpenRouter rejects a partial catalog without saving or hiding existing rows", async () => {
  vi.spyOn(commands, "fetchText").mockResolvedValue(openRouterReply.replace('"total_count":3', '"total_count":9'))
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const view = render(openRouterRow([{ label: "Previous", api_id: "vendor/previous:free" }], save))
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "Update model list" })) })
  expect(save).not.toHaveBeenCalled()
  expect(view.getByText("Previous")).toBeTruthy()
})

test("an OpenRouter update cannot undo a deletion committed during the fetch", async () => {
  const response = Promise.withResolvers<string>()
  vi.spyOn(commands, "fetchText").mockReturnValue(response.promise)
  let savedRevision = 1
  const save = vi.fn(async (revision: number, models: CustomModel[]) => revision === savedRevision ? models : null)
  const view = render(openRouterRow([{ label: "Old Free", api_id: "vendor/old:free" }], save))
  fireEvent.click(view.getByRole("button", { name: "Update model list" }))
  expect(view.getByRole("button", { name: "Remove model" })).toBeDisabled()
  savedRevision = 2
  view.rerender(openRouterRow([], save, savedRevision))
  await act(async () => { response.resolve(openRouterReply) })
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0]?.[0]).toBe(1)
  expect(view.queryByText("Old Free")).toBeNull()
  expect(view.queryByText("New Free")).toBeNull()
})

test("the free-model toggle only appears on OpenRouter", () => {
  const view = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
    />
  )
  expect(view.queryByRole("switch", { name: "Free only" })).toBeNull()
  expect(view.getByRole("button", { name: "Bulk select" })).toBeTruthy()
})

test("OpenRouter inverted delete saves only the models selected by search", async () => {
  const save = vi.fn(async (_revision: number, models: CustomModel[]) => models)
  const models = [
    { label: "Free Alpha", api_id: "vendor/alpha:free" },
    { label: "Free Beta", api_id: "vendor/beta:free" },
    { label: "Paid Gamma", api_id: "vendor/gamma" }
  ]
  const view = render(
    <ProviderRow
      provider={openrouter}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={models}
      onSave={vi.fn()}
      onSaveModels={save}
    />
  )
  fireEvent.change(view.getByRole("textbox", { name: "Filter by name or id" }), { target: { value: "Free" } })
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Bulk select" }))))
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Select all shown" }))))
  expect(view.getByText("2 selected")).toBeTruthy()

  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Delete others" }))))
  // The filter is cleared so the survivors are visible rather than a blank "no matches" panel.
  expect(view.getByText("Free Alpha")).toBeTruthy()
  expect(view.getByText("Free Beta")).toBeTruthy()
  expect(view.queryByText("Paid Gamma")).toBeNull()

  const submitted = save.mock.calls[0]?.[1] as { api_id: string }[]
  expect(submitted.map((row) => row.api_id)).toEqual(["vendor/alpha:free", "vendor/beta:free"])
})

test("a connection save retries once when a model toggle moved the revision", async () => {
  // One card writes twice: toggling a model saves the catalog (revision 7 → 8), then 保存配置
  // sends the revision the card loaded with. The second write must not be reported as another
  // window's edit when a refresh + retry can land it.
  const conflict = new Error("Provider settings changed in another window; reload and retry")
  const attempt = vi
    .fn<(revision: number) => Promise<{ revision: number }>>()
    .mockRejectedValueOnce(conflict)
    .mockResolvedValueOnce({ revision: 8 })
  const refresh = vi.fn(async () => ({ revision: 8 }))

  await expect(retryOnRevisionConflict(attempt, 7, refresh)).resolves.toEqual({ revision: 8 })
  expect(attempt.mock.calls).toEqual([[7], [8]])
  expect(refresh).toHaveBeenCalledTimes(1)
})

test("free model watch in the shared card writes the persisted setting", async () => {
  const fixture = settingsFixture()
  const view = render(<ProviderReliabilitySettings />)
  const toggle = view.getByRole("switch", { name: "New free model alerts" })
  expect(toggle).not.toBeChecked()
  await act(() => Promise.try(() => fireEvent.click(toggle)))
  expect(fixture.values.get("providers.freeModelWatch")).toBe(true)
  expect(toggle).toBeChecked()
  vi.restoreAllMocks()
})

test("a conflict that leaves the revision unchanged still surfaces", async () => {
  const conflict = new Error("Provider settings changed in another window; reload and retry")
  const attempt = vi.fn().mockRejectedValue(conflict)

  await expect(retryOnRevisionConflict(attempt, 7, async () => ({ revision: 7 }))).rejects.toThrow(/another window/)
  expect(attempt).toHaveBeenCalledTimes(1)
})

test("the protocol selector only appears on OpenRouter and defaults to Responses", () => {
  const other = render(
    <ProviderRow
      provider={provider}
      saved={{ configured: true, disabled: false, region: "intl", base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
    />
  )
  expect(other.queryByLabelText("Upstream protocol")).toBeNull()
  other.unmount()
  const view = render(
    <ProviderRow
      provider={openrouter}
      saved={{ configured: true, disabled: false, region: null, base_url: null, protocol: "responses" }}
      revision={1}
      busy={false}
      models={[]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
    />
  )
  expect(view.getByLabelText("Upstream protocol")).toHaveTextContent("Responses API (default)")
})

test("choosing Chat Completions marks the row dirty and submits the protocol on save", async () => {
  const saved = { configured: true, disabled: false, region: null, base_url: null, protocol: "responses" as const }
  const save = vi.fn(() =>
    Promise.try(() => ({
      ...snapshot(2),
      providers: { openrouter: { ...saved, protocol: "chatCompletions" as const } }
    }))
  )
  const view = render(
    <ProviderRow
      provider={openrouter}
      saved={saved}
      revision={1}
      busy={false}
      models={[]}
      onSave={save}
      onSaveModels={saveModels}
    />
  )
  const trigger = view.getByLabelText("Upstream protocol")
  fireEvent.click(trigger)
  await act(() =>
    Promise.try(() => {
      const option = view.getByRole("option", { name: "Chat Completions" })
      fireEvent.pointerDown(option, { pointerType: "mouse" })
      fireEvent.click(option)
    })
  )
  expect(trigger).toHaveTextContent("Chat Completions")
  await act(() => Promise.try(() => fireEvent.click(view.getByRole("button", { name: "Save configuration" }))))
  expect(save.mock.calls[0]).toEqual([1, { protocol: "chatCompletions" }])
  // The accepted value comes back from the snapshot; the row is clean again.
  expect(view.getByLabelText("Upstream protocol")).toHaveTextContent("Chat Completions")
})

test("Antigravity renders as a read-only membership provider tab", () => {
  const view = render(
    <ProviderTabs
      activeId="hakimi"
      keys={{}}
      customProviders={[customProvider]}
      readOnlyMembershipProviders={[
        {
          id: "google-antigravity",
          name: "Antigravity",
          baseUrl: "local://google-antigravity-acp",
          models: [{ label: "Gemini 3 Pro", api_id: "gemini-3-pro" }]
        }
      ]}
      managedProviders={[]}
      onSelect={() => {}}
      onAdd={() => {}}
    />
  )

  expect(view.getByRole("button", { name: "Antigravity" })).toBeVisible()
  expect(view.getByTestId("google-antigravity-status")).toHaveAttribute("data-configured", "true")
  expect(view.getByRole("button", { name: "Private gateway" })).toBeVisible()
})

test("Antigravity catalog reuses the provider table, locked to local overrides", () => {
  const view = render(
    <ProviderRow
      provider={{ ...openai, id: "google-antigravity", name: "Antigravity" }}
      hideConnection
      readOnlyCatalog
      headerHint="2 models are available from this account."
      headerBadge={<span>Official ACP connected</span>}
      saved={null}
      revision={1}
      busy={false}
      models={[
        {
          label: "Gemini 4 Neon",
          api_id: "gemini-4-neon",
          reasoningLevels: ["high"],
          defaultReasoningLevel: "high"
        },
        { label: "Gemini 4 Carbon", api_id: "gemini-4-carbon" }
      ]}
      onSave={vi.fn()}
      onSaveModels={saveModels}
    />
  )

  expect(view.getByText("2 models are available from this account.")).toBeInTheDocument()
  expect(view.getByText("Official ACP connected")).toBeInTheDocument()
  expect(view.getByPlaceholderText("Filter by name or id")).toBeInTheDocument()
  expect(view.getAllByRole("button", { name: "Drag to reorder" })).toHaveLength(2)
  expect(view.queryByRole("button", { name: "Connection settings" })).toBeNull()
  expect(view.queryByRole("button", { name: "Update model list" })).toBeNull()
  expect(view.queryByRole("button", { name: "Add model" })).toBeNull()
  const removeButtons = view.getAllByRole("button", {
    name: "Account-issued models cannot be removed. Rename, reorder or disable them instead."
  })
  expect(removeButtons).toHaveLength(2)
  for (const button of removeButtons) expect(button).toBeDisabled()
})
