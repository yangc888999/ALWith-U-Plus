import { beforeEach, expect, test, vi } from "vitest"

import { recordEnterpriseGatewayRejection } from "@/lib/retired-models"

const state = vi.hoisted(() => ({
  snapshot: null as unknown,
  groups: [] as Array<{ id: string; name: string; models: Array<{ id: string; label: string }> }>
}))

beforeEach(() => {
  localStorage.clear()
  state.snapshot = null
  state.groups = []
})

vi.mock("@/lib/providers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/providers")>()),
  getProviderSnapshot: () => state.snapshot,
  providerGroups: () => state.groups,
  // The picker path filters the legacy litellm alias; the fixture drives the same groups through it.
  pickerProviderGroups: () => state.groups.filter((group) => group.id !== "litellm"),
  displayModelLabel: () => null
}))

const { presentModelCatalog } = await import("../model-catalog")
const { gatewayModelId } = await import("@/lib/providers")

const enterpriseId = "custom_alwith_enterprise_8e1b3c7a"
// The adapter's custom-hex(public ID) runtime identity, used inside gateway model ids.
const runtimeId = "custom-637573746f6d5f616c776974685f656e74657270726973655f3865316233633761"
const firstApiId = `gateway:${runtimeId}:DeepSeek-Flash`
const secondApiId = `gateway:${runtimeId}:DeepSeek-Pro`

/** With a provider snapshot present, the snapshot's enabled groups are the whole candidate list. */
test("a provider snapshot is the only candidate source; session-only groups are ignored", () => {
  state.snapshot = {}
  state.groups = [{
    id: "finture-enterprise",
    name: "Enterprise",
    models: [{ id: "internal", label: "Internal" }]
  }]

  const result = presentModelCatalog([
    { id: "litellm", name: "Account", models: [{ api_id: "gateway:litellm:old", label: "Old account" }] },
    { id: "legacy", name: "Old session", models: [{ api_id: "gateway:legacy:only", label: "Session only" }] }
  ])

  expect(result.map((group) => group.id)).toEqual(["finture-enterprise"])
  expect(result.flatMap((group) => group.models).map((model) => model.api_id)).toEqual([
    gatewayModelId("finture-enterprise", "internal")
  ])
})

test("enterprise snapshot keeps its public group id and runtime model ids", () => {
  state.snapshot = {}
  state.groups = [{
    id: enterpriseId,
    name: "Enterprise",
    models: [
      { id: "DeepSeek-Flash", label: "Flash renamed" },
      { id: "DeepSeek-Pro", label: "Pro renamed" }
    ]
  }]

  const result = presentModelCatalog([])
  expect(result.map((group) => group.id)).toEqual([enterpriseId])
  expect(result[0]?.models.map(({ api_id, label }) => ({ api_id, label }))).toEqual([
    { api_id: firstApiId, label: "Flash renamed" },
    { api_id: secondApiId, label: "Pro renamed" }
  ])
})

test("the enterprise picker ignores old refusals and disables only the model rejected by the gateway", () => {
  state.snapshot = {}
  state.groups = [{
    id: enterpriseId,
    name: "Enterprise",
    models: [{ id: "DeepSeek-Flash", label: "Flash" }, { id: "DeepSeek-Pro", label: "Pro" }]
  }]
  localStorage.setItem("alwith:retired-models", JSON.stringify({ [firstApiId]: Date.now() }))
  expect(presentModelCatalog([])[0]?.models.map((model) => model.disabled)).toEqual([false, false])
  recordEnterpriseGatewayRejection(firstApiId, "Unknown company model [alwith_enterprise_model_rejected]")
  expect(presentModelCatalog([])[0]?.models.map((model) => model.disabled)).toEqual([true, false])
})

test("openrouter snapshot is authoritative; session rows it no longer offers do not return", () => {
  state.snapshot = {}
  state.groups = [{ id: "openrouter", name: "OpenRouter", models: [{ id: "vendor/kept:free", label: "Kept" }] }]
  const kept = gatewayModelId("openrouter", "vendor/kept:free")
  const disabled = gatewayModelId("openrouter", "vendor/disabled:free")

  const result = presentModelCatalog([{
    id: "openrouter",
    name: "OpenRouter",
    models: [
      { api_id: kept, label: "Stale label", shortLabel: "Compact" },
      { api_id: disabled, label: "Disabled model" }
    ]
  }])

  expect(result.map((group) => group.id)).toEqual(["openrouter"])
  expect(result[0]?.models.map(({ api_id, label }) => ({ api_id, label }))).toEqual([
    { api_id: kept, label: "Kept" }
  ])
})

test("an old OpenRouter session cannot offer deleted models while the saved list loads", () => {
  const groups = [{
    id: "openrouter",
    name: "OpenRouter",
    models: [{ api_id: gatewayModelId("openrouter", "vendor/deleted:free"), label: "Deleted" }]
  }]
  expect(presentModelCatalog(groups, null)).toEqual([])
})

test("without a snapshot and no shortlist, session groups remain the first-run fallback", () => {
  const input = [{
    id: "other",
    name: "Other",
    models: [
      { api_id: "gateway:litellm:renamed", label: "Anything" },
      { api_id: "gateway:other:DS4.1", label: "Internal" }
    ]
  }]
  const result = presentModelCatalog(input)
  expect(result[0]?.models.map((model) => model.api_id)).toEqual(["gateway:other:DS4.1"])
  expect(input[0]?.models).toHaveLength(2)
})
