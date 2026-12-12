import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { patchRuntimeRouting } from "../adapter-patch-runtime"
import { patchVendorAdapter } from "../adapter-patch-vendor"

const source = readFileSync(join(import.meta.dir, "../../../vendor/codex-acp-v2-0.7.105.mjs"), "utf8")
const patched = patchVendorAdapter(patchRuntimeRouting(source))

test("archiving folds ACP message chunks into the complete messages the export client reads", () => {
  const start = patched.indexOf("function archiveHistoryUpdates(")
  const end = patched.indexOf("async function readSessionHistoryItems(", start)
  const archive = new Function(`${patched.slice(start, end)}\nreturn archiveHistoryUpdates`)()
  const text = { type: "text", text: "hello" }
  const link = { type: "resource_link", uri: "file:///tmp/fixture.md" }
  const reply = { type: "text", text: "world" }
  const tool = { sessionUpdate: "tool_call_update", toolCallId: "tool" }
  expect(archive([
    { sessionUpdate: "user_message", messageId: "1", content: [] },
    { sessionUpdate: "user_message_chunk", messageId: "1", content: text },
    { sessionUpdate: "user_message_chunk", messageId: "1", content: link },
    tool,
    { sessionUpdate: "agent_message_chunk", messageId: "1", content: reply }
  ])).toEqual([
    { sessionUpdate: "user_message", messageId: "1", content: [text, link] },
    tool,
    { sessionUpdate: "agent_message", messageId: "1", content: [reply] }
  ])
})

test("async questions keep transcript metadata without duplicating it as an ACP form", () => {
  const start = patched.indexOf("class AsyncQuestionElicitations {")
  const end = patched.indexOf("function asyncQuestionAnswerText(", start)
  const Questions = new Function(`${patched.slice(start, end)}\nreturn AsyncQuestionElicitations`)()
  let asked = false
  const questions = new Questions("session", {}, {})
  questions.ask = () => { asked = true }
  questions.handleNotification({ method: "item/completed", params: {
    threadId: "session", item: { type: "agentMessage", delivery: "async", questions: [{ title: "Which one?" }] }
  } })
  expect(asked).toBe(false)
  expect(patched).toContain("questions: event.item.questions")
  expect(patched).toContain("this.requestUserInputElicitation(params)")
})

test("replayed inline question answers retain the card's correlation ID", () => {
  const replies = [{ questionItemId: "question-1", question: "Which one?", answer: "Beta" }]
  const { replayedUserMessageUpdates } = method("  replayedUserMessageUpdates(item, capabilities) {", "  createUserMessageUpdates(item)", {
    asyncQuestionReplyHistory: () => ({ opaqueResult: replies }),
    displayReplies: () => "Which one?\nBeta",
    createUserMessageChunk: (content: unknown, messageId: string) => ({ content, messageId })
  })
  expect(replayedUserMessageUpdates.call({ protocolVersion: 2 }, { id: "reply-1" }, {})).toEqual([{
    messageId: "reply-1",
    content: { type: "text", text: "Which one?\nBeta", _meta: { codex: {
      questionReplyParts: [{ questionItemId: "question-1", question: "Which one?", text: "Beta" }]
    } } }
  }])
})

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
const alwithRequest = method("  async alwithRequest(method, params, signal, requestId) {", "  async nativeRequest", {
  RequestError: {
    invalidParams: (_data: unknown, message: string) => new Error(message),
    invalidRequest: (_data: unknown, message: string) => new Error(message)
  }
}).alwithRequest as (
  this: object,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
  requestId: string
) => Promise<Record<string, unknown>>

test("the vendor adapter renames through its adapter client", async () => {
  const calls: Array<[string, string]> = []
  const owner = {
    codexAcpClient: {
      initialized: true,
      renameSession: async (id: string, name: string) => {
        calls.push([id, name])
      }
    },
    providerUpdate: null,
    ensureAppServer: () => null
  }

  await expect(
    alwithRequest.call(
      owner,
      "_codex/session_rename",
      { sessionId: "thread", name: " Renamed " },
      new AbortController().signal,
      "request"
    )
  ).resolves.toEqual({ title: "Renamed" })
  expect(calls).toEqual([["thread", "Renamed"]])
})

test("the vendor adapter keeps local retract, plugin compaction and bounded replay", () => {
  expect(patched).toContain("rename: true,")
  expect(patched).toContain('"_codex/session_retract"')
  expect(patched).toContain("async retractSession(params)")
  expect(patched).toContain("ONLINE_MARKETPLACE_UNLOADED")
  expect(patched).toContain("var REPLAY_MAX_ITEMS = 2000;")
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
  expect(patched).toContain("await this.codexAcpClient.appServerClient.threadSettingsUpdate")
  expect(patched).toContain("const hinted = request._meta?.alwith?.model;")
  expect(patched).toContain(
    'const requested = request.configOptions?.find((entry) => entry.configId === MODEL_CONFIG_ID)?.value ?? (typeof hinted === "string" ? hinted : undefined);'
  )
  expect(patched).toContain("runtimeIdForGateway(gatewayId)")
  expect(patched).toContain("A routed selection can outlive the gateway's current catalog")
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
      nativeModel: (value: string) => value,
      normalizeRoutedModel: (value: string) => value
    },
    getResumeModelProvider: async () => "openai"
  }

  await expect(sessionRoute.call(owner, { _meta: { alwith: { model: selected } } })).resolves.toEqual({
    catalog: true,
    model: selected,
    gatewayId: "gemini",
    modelProvider: "alwith"
  })
  expect(routed).toEqual([selected])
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
      nativeModel: (value: string) => value,
      normalizeRoutedModel: (value: string) => value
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
    model: selected,
    gatewayId: "gemini",
    modelProvider: "alwith"
  })
})
