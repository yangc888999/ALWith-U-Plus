import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { patchVendorAdapter } from "../adapter-patch-vendor"

const source = readFileSync(join(import.meta.dir, "../../../vendor/codex-acp-v2-0.7.98.mjs"), "utf8")
const patched = patchVendorAdapter(source)

function method(start: string, end: string, dependencies: Record<string, unknown> = {}) {
  const from = patched.indexOf(start)
  const to = patched.indexOf(end, from + start.length)
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return new Function(...Object.keys(dependencies), `return ({${patched.slice(from, to)}})`)(
    ...Object.values(dependencies)
  )
}

const sessionRoute = method("  async sessionRoute(request) {", "  getCollaborationMode(", {
  MODEL_CONFIG_ID: "model"
}).sessionRoute as (this: object, request: Record<string, unknown>) => Promise<Record<string, unknown>>

test("the vendor adapter keeps local retract, plugin compaction and bounded replay", () => {
  expect(patched).toContain('"_codex/session_retract"')
  expect(patched).toContain("async retractSession(params)")
  expect(patched).toContain("ONLINE_MARKETPLACE_UNLOADED")
  expect(patched).toContain("var REPLAY_MAX_ITEMS = 600;")
  expect(patched).toContain("maxItems: REPLAY_MAX_ITEMS")
  expect(patched).toContain(
    "async* threadItemEntryPages(threadId, options = {}) {\n    const maxItems = options.maxItems;"
  )
  expect(patched).toContain("const modelProviders = [];")
  expect(patched).toContain('"exec",\n      "appServer"')
  expect(patched).toContain("async function readNativeProviderSnapshot()")
  expect(patched).toContain("async function withNativeAccountFallback(method, read)")
  expect(patched).toContain("nativeAccountSnapshot = undefined;")
  expect(patched).toContain("function encodeGatewayConfigValue(value)")
  expect(patched).toContain('return `gateway:~${Buffer.from(gateway, "utf8").toString("base64url")}~${model}`;')
  expect(patched).toContain("function decodeGatewayConfigValue(value)")
  expect(patched).toContain("const value = decodeGatewayConfigValue(encoded);")
  expect(patched).toContain("params = { ...params, value };")
  expect(patched).toContain("await this.codexAcpClient.appServerClient.threadSettingsUpdate")
  expect(patched).toContain("const hinted = request._meta?.alwith?.model;")
  expect(patched).toContain(
    'const requested = request.configOptions?.find((entry) => entry.configId === MODEL_CONFIG_ID)?.value ?? (typeof hinted === "string" ? hinted : undefined);'
  )
  expect(patched).toContain('const modelProvider = typeof selection === "string"')
  expect(patched).toContain("runtimeIdForGateway(gatewayId)")
  expect(patched).toContain("A routed selection can outlive the gateway's current model catalog")
})

test("the vendor patch fails closed when its anchors move", () => {
  expect(() => patchVendorAdapter("unexpected bundle")).toThrow("anchor")
})

test("a routed model missing from the current catalog keeps the shared runtime provider", () => {
  const from = patched.indexOf("  runtimeIdFor(modelId) {")
  const to = patched.indexOf("  hasRuntime(id) {", from)
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  const runtimeIdFor = new Function(`return function ${patched.slice(from, to).trim()}`)() as (
    this: { gatewayFor: (value: string) => null; gateways: Map<string, { runtimeId: string }> },
    value: string
  ) => string | null
  const owner = {
    gatewayFor: () => null,
    gateways: new Map([["qwen", { runtimeId: "alwith" }]])
  }

  expect(runtimeIdFor.call(owner, "gateway:qwen:retired-model")).toBe("alwith")
  expect(runtimeIdFor.call(owner, "qwen/retired-model")).toBe("alwith")
  expect(runtimeIdFor.call(owner, "gpt-6-astra")).toBeNull()
})

test("a fresh draft routes its _meta model hint through the selected gateway", async () => {
  const selected = "gateway:gemini:gemini-3.5-flash"
  const routed: string[] = []
  const owner = {
    providerCatalog: {
      offers: (value: string) => value === selected,
      hasGateways: true,
      upstreamModel: (value: string) => {
        routed.push(value)
        return "gemini-3.5-flash"
      },
      selectionProvider: (value: string) => (value === selected ? "gemini" : null),
      runtimeIdForGateway: () => "alwith",
      nativeModel: (value: string) => value
    },
    getResumeModelProvider: async () => "openai"
  }

  await expect(sessionRoute.call(owner, { _meta: { alwith: { model: selected } } })).resolves.toEqual({
    catalog: true,
    model: "gemini-3.5-flash",
    gatewayId: "gemini",
    modelProvider: "alwith"
  })
  expect(routed).toEqual([selected, selected])
})

test("an explicit Gemini switch overrides a legacy ChatGPT thread provider", async () => {
  const selected = "gateway:gemini:gemini-3.5-flash"
  const owner = {
    providerCatalog: {
      offers: (value: string) => value === selected,
      hasGateways: true,
      upstreamModel: () => "gemini-3.5-flash",
      selectionProvider: (value: string) => (value === selected ? "gemini" : null),
      runtimeIdForGateway: () => "alwith",
      nativeModel: (value: string) => value
    },
    codexClient: {
      threadRead: async () => ({ thread: { model: "gpt-6.1-sol", modelProvider: "openai" } })
    },
    getResumeModelProvider: async () => "openai"
  }

  await expect(
    sessionRoute.call(owner, {
      sessionId: "legacy-chatgpt-thread",
      configOptions: [{ configId: "model", value: selected }]
    })
  ).resolves.toEqual({
    catalog: true,
    model: "gemini-3.5-flash",
    gatewayId: "gemini",
    modelProvider: "alwith"
  })
})
