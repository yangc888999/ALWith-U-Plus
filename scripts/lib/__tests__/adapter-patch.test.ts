import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { patchAdapter } from "../adapter-patch"

const original = readFileSync(new URL("../../../node_modules/@nyssance/codex-acp-v2/dist/index.js", import.meta.url), "utf8")
const source = patchAdapter(original)
const retractSession = method("  async retractSession(params) {", "  async alwithRequest(", {
  RequestError: {
    invalidParams: (_data: unknown, message: string) => new Error(message),
    invalidRequest: (_data: unknown, message: string) => new Error(message)
  }
}).retractSession

function retractFixture() {
  const session = { modelUpdate: null }
  const calls: unknown[] = []
  const server = {
    threadTurnsList: async () => ({ data: [{ id: "latest" }] }),
    threadItemsList: async () => ({ data: [{ item: { type: "userMessage" } }], nextCursor: null as string | null }),
    sendRequest: async (request: unknown) => { calls.push(request); return {} }
  }
  const owner = {
    sessions: new Map([["thread", session]]), activePrompts: new Set<string>(),
    assertSessionWritable() {}, getSessionState: () => session, sessionIsClosing: () => false,
    isSessionBusy: () => false, codexAcpClient: { appServerClient: server },
    alwith: { predictions: { cancel() {} } }
  }
  return { owner, server, calls }
}

test("recall uses the native durable revert operation with a stable turn boundary", async () => {
  expect(source).toContain('createUserMessageChunk(block, messageId, startedTurn ? { codex: { turnId: startedTurn.turnId } } : undefined)')
  const { owner, calls } = retractFixture()
  expect(await retractSession.call(owner, { sessionId: "thread", turnId: "latest" })).toEqual({ retracted: true, turnId: "latest" })
  expect(calls).toEqual([{ method: "thread/revert", params: { threadId: "thread", beforeTurnId: "latest" } }])
})

test("recall rejects stale, busy and readonly turns without a write", async () => {
  for (const condition of ["stale", "busy", "readonly", "changed"]) {
    const { owner, server, calls } = retractFixture()
    if (condition === "busy") owner.activePrompts.add("thread")
    if (condition === "readonly") owner.assertSessionWritable = () => { throw new Error("readonly") }
    if (condition === "stale") server.threadTurnsList = async () => ({ data: [{ id: "newer" }] })
    if (condition === "changed") server.threadItemsList = async () => {
      server.threadTurnsList = async () => ({ data: [{ id: "newer" }] })
      return { data: [{ item: { type: "userMessage" } }], nextCursor: null }
    }
    await expect(retractSession.call(owner, { sessionId: "thread", turnId: "latest" })).rejects.toThrow()
    expect(calls).toEqual([])
  }
})

test("recall permits multiple user messages because the client restores later unanswered turns", async () => {
  const { owner, server, calls } = retractFixture()
  server.threadItemsList = async () => ({
    data: [{ item: { type: "userMessage" } }, { item: { type: "userMessage" } }],
    nextCursor: null
  })
  expect(await retractSession.call(owner, { sessionId: "thread", turnId: "latest" })).toEqual({
    retracted: true,
    turnId: "latest"
  })
  expect(calls).toEqual([{ method: "thread/revert", params: { threadId: "thread", beforeTurnId: "latest" } }])
})

test("recall scans later history pages and never retries a failed native write", async () => {
  const { owner, server, calls } = retractFixture()
  let page = 0
  server.threadItemsList = async () => ({ data: [{ item: { type: "userMessage" } }], nextCursor: page++ === 0 ? "next" : null })
  expect(await retractSession.call(owner, { sessionId: "thread", turnId: "latest" })).toEqual({
    retracted: true,
    turnId: "latest"
  })
  expect(calls).toHaveLength(1)
  calls.length = 0
  server.threadItemsList = async () => ({ data: [{ item: { type: "userMessage" } }], nextCursor: null })
  let attempts = 0
  server.sendRequest = async () => { attempts += 1; throw new Error("lost response") }
  await expect(retractSession.call(owner, { sessionId: "thread", turnId: "latest" })).rejects.toThrow("lost response")
  expect(attempts).toBe(1)
})
function method(start: string, end: string, dependencies: Record<string, unknown> = {}) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return new Function(...Object.keys(dependencies), `return ({${source.slice(from, to)}})`)(...Object.values(dependencies))
}
const routingStart = source.indexOf("class ProviderRouting {")
const routingEnd = source.indexOf("function readHints", routingStart)
const ProviderRouting = new Function("isRecord3", "gatewayModelId", "RequestError", `${source.slice(routingStart, routingEnd)}; return ProviderRouting`)(
  (value: unknown) => value !== null && typeof value === "object", (gateway: string, model: string) => `gateway:${gateway}:${model}`,
  { invalidParams: () => new Error("unavailable") }
)
function catalog() {
  const routing = new ProviderRouting({}, null)
  routing.gateways.set("custom-enterprise", {
    id: "custom-enterprise", runtimeId: "alwith", baseUrl: "http://127.0.0.1:12345/alwith",
    name: "Enterprise", headers: {}, bearerToken: "in-memory-only", config: {}, mode: "catalog",
    models: [{ id: "DS4.1", name: "Internal" }], catalogEntries: new Map()
  })
  return routing
}
function addGemini(routing: any) {
  routing.gateways.set("google-antigravity", {
    ...routing.gateway("custom-enterprise"), id: "google-antigravity", name: "Gemini", runtimeId: "alwith",
    baseUrl: "http://127.0.0.1:12345/alwith", models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }]
  })
}
const requestErrors = {
  invalidParams: (_data: unknown, message: string) => new Error(message),
  invalidRequest: (_data: unknown, message: string) => new Error(message),
  internalError: (_data: unknown, message: string) => new Error(message)
}
const sessionRoute = method("  async sessionRoute(request) {", "  getCollaborationMode(", {
  isRecord3: (value: unknown) => !!value && typeof value === "object", appendFileSync() {}, RequestError: requestErrors
}).sessionRoute
const resumeSession = method("  async resumeSession(request, onSubscribed", "  async forkSession(", {
  readAdditionalDirectories: (_cwd: string, directories: string[]) => directories,
  hostThreadOptions: () => ({}), readSessionLineage: async () => null
}).resumeSession
const threadItemEntryPages = method("  async* threadItemEntryPages(threadId, options = {}) {", "  async* threadReplayTurnPages(", {
  HISTORY_PAGE_ITEMS: 100,
  REPLAY_MAX_BYTES: 8 * 1024 * 1024,
  replayEntrySize: (value: unknown): number =>
    typeof value === "string"
      ? value.length
      : Array.isArray(value)
        ? value.reduce((total, entry) => total + (typeof entry === "string" ? entry.length : 0), 0)
        : 0,
  withHistoryTimeout: (page: Promise<unknown>) => page,
  historyPages: async function* (
    _threadId: string,
    _method: string,
    requestPage: (cursor: string | null) => Promise<{ data: unknown[]; nextCursor: string | null }>,
    endsHistory?: (page: unknown[]) => boolean
  ) {
    let cursor: string | null = null
    for (;;) {
      const page = await requestPage(cursor)
      yield page.data
      if (page.nextCursor === null || endsHistory?.(page.data) === true) return
      cursor = page.nextCursor
    }
  }
}).threadItemEntryPages
const rebind = method("  async rebindSessionProvider(session, model, force", "  async enqueueProviderUpdate(", {
  ModelId: { fromString: (model: string) => ({ model }) }, RequestError: requestErrors,
  isMissingRolloutError: () => false, isThreadNotMaterializedError: () => false,
  // Exercise bounded retries without spending 1.5 seconds on each failure case.
  setTimeout: (callback: () => void) => callback()
}).rebindSessionProvider

function rebindFixture(currentModel = "gateway:custom-enterprise:DS4.1", authProvider = "alwith") {
  const routing = catalog()
  routing.gateways.set("other-enterprise", {
    ...routing.gateway("custom-enterprise"), id: "other-enterprise", name: "Other enterprise",
    baseUrl: "http://127.0.0.1:12345/other", config: { enterprise_policy: "other" }
  })
  const session = {
    sessionId: "same-thread", currentModelId: currentModel, authProvider,
    cwd: "/workspace", additionalDirectories: ["/extra"], mcpServers: [{ name: "tools" }],
    instructions: { text: "keep instructions" }, account: { id: "previous" }, authConfigured: false
  }
  const calls = { resumes: [] as any[], configs: [] as (string | null)[], unsubscribes: [] as any[],
    settings: [] as any[], releases: 0, reservations: 0, authReads: [] as any[], restarts: 0, closed: 0 }
  const client: any = {
    providerCatalog: routing, sessionRoute, resumeSession,
    getModelProvider: () => null,
    codexClient: { threadRead: async () => ({ thread: { model: routing.upstreamModel(currentModel), modelProvider: authProvider } }) },
    resolveSessionInstructions: async (_request: any, previous: any) => previous,
    refreshSkills: async () => {},
    createSessionConfig: async (_cwd: string, _directories: string[], _servers: any[], gatewayId: string | null) => {
      calls.configs.push(gatewayId)
      return { config: client.providerCatalog.threadConfig(gatewayId), skippedMcpServers: [] }
    },
    resumeThreadWithInstructions: async (params: any) => {
      calls.resumes.push(params)
      return fixture.respond(params, calls.resumes.length)
    },
    fetchAvailableModels: async () => [],
    createModelId: (_models: any[], model: string) => model,
    getCollaborationMode: () => null,
    appServerClient: {
      threadTurnsList: async () => ({}),
      threadUnsubscribe: async (params: any) => { calls.unsubscribes.push(params) },
      threadSettingsUpdate: async (params: any) => { calls.settings.push(params) }
    }
  }
  const agent: any = {
    codexAcpClient: client, alwith: { predictions: { cancel() {} } }, activePrompts: new Map(),
    assertSessionWritable() {}, isSessionBusy: () => false,
    acquireTurnStartReservation: () => {
      calls.reservations++
      return { wait: Promise.resolve(), release() { calls.releases++ } }
    },
    getSessionGeneration: () => 1, sessionPublishIsCurrent: () => true,
    getAuthStateForProvider: async (provider: string) => {
      calls.authReads.push(provider)
      return { account: { id: "next" }, authConfigured: true }
    },
    restartCodexClient: async () => { calls.restarts++; throw new Error("Unexpected process restart") },
    closeSession: async () => { calls.closed++ }
  }
  const fixture = {
    routing, session, calls, client, agent,
    respond: (params: any, _attempt: number): any => ({
      thread: { id: params.threadId, status: "idle" }, model: params.model, modelProvider: params.modelProvider
    }),
    switch: (model: string, force = false, rollbackRouting = routing) => rebind.call(agent, session, model, force, rollbackRouting)
  }
  return fixture
}

const logger = { log() {} }
const restart = method("  async restartEngineForProvider(provider) {", "  async waitForProviderUpdate()", {
  appendFileSync() {}, logger,
  toToml: (entry: Record<string, string>) => `{${Object.entries(entry).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(",")}}`
}).restartEngineForProvider
const resume = method("  async resumeThread(params, allowReadOnly", "  async resumeSession(", {
  appendFileSync() {}, logger, AgentMode: { fromThread: () => "default" },
  providerResolutionOf: (error: any) => error.provider ? { provider: error.provider, missing: false } : null,
  errorText: String, isThreadActiveWriterError: () => false, isMissingRolloutError: () => false
}).resumeThread

async function isolatedConfig(run: () => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), "adapter-restart-"))
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = directory
  writeFileSync(join(directory, "config.toml"), "# No provider declarations\n")
  try { await run() } finally {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
    rmSync(directory, { recursive: true, force: true })
  }
}

test("staging applies all pinned fixes and refuses mismatched adapter sources", () => {
  expect(source).not.toContain("!this.providerCatalog?.hasGateway?.(provider)")
  expect(() => patchAdapter("unexpected bundle")).toThrow("anchor")
  for (const anchor of [
    "    const gatewayOf = (id) => {",
    "    if (!force && target === current && target !== null)",
    "        const authProvider = metadata.modelProvider ?? null;"
  ]) {
    expect(() => patchAdapter(original.replace(anchor, "changed anchor"))).toThrow("anchor")
  }
  expect(() => patchAdapter(`${original}\n${original}`)).toThrow("anchor")
})

test("a queued prompt waits for an in-flight model change", () => {
  expect(source).toContain("sessionState.modelUpdate = pending")
  expect(source).toContain("await sessionState.modelUpdate;")
  expect(source).not.toContain("await sessionState.modelUpdate.catch(() => {});")
  expect(source).toContain("async applyModelChangeInPlace(sessionState, value) {")
  expect(source).toContain("[route-invariant]")
  expect(source).toContain("sessionState.lastAppliedModel")
  expect(source).toContain('Model selection has not completed; retry after it is applied')
})

test("the model-change wrapper publishes and clears its in-flight barrier", async () => {
  const { applyModelChange } = method("  async applyModelChange(sessionState, value) {", "  async applyModelChangeInPlace(")
  const sessionState: any = {}
  let release = () => {}
  const agent = { applyModelChangeInPlace: () => new Promise<void>((resolve) => { release = resolve }) }
  const applying = applyModelChange.call(agent, sessionState, "gateway:qwen:deepseek-v4.1-flash-1017")
  expect(sessionState.modelUpdate).toBeInstanceOf(Promise)
  await Promise.resolve()
  release()
  await applying
  expect(sessionState.modelUpdate).toBeNull()
})

test("back-to-back model changes are rebound in picker order", async () => {
  const { applyModelChange } = method("  async applyModelChange(sessionState, value) {", "  async applyModelChangeInPlace(")
  const sessionState: any = {}
  const calls: string[] = []
  let releaseFirst = () => {}
  const agent = {
    applyModelChangeInPlace: (_session: unknown, value: string) => {
      calls.push(value)
      if (value === "first") return new Promise<void>((resolve) => { releaseFirst = resolve })
      return Promise.resolve()
    }
  }
  const first = applyModelChange.call(agent, sessionState, "first")
  const second = applyModelChange.call(agent, sessionState, "second")
  await Promise.resolve()
  expect(calls).toEqual(["first"])
  releaseFirst()
  await Promise.all([first, second])
  expect(calls).toEqual(["first", "second"])
  expect(sessionState.modelUpdate).toBeNull()
})

/** Extracts top-level declarations from the patched bundle so they can be executed for real. */
function declarations(start: string, end: string): string {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return source.slice(from, to)
}

const toolNames = new Function(
  `${declarations("function functionToolName(name, namespace) {", "function commandToolName(source) {")}; return { functionToolName, normalizeCommandToolName }`
)() as {
  functionToolName: (name: string, namespace?: string) => string
  normalizeCommandToolName: (raw: string) => string
}
const normalizeResponsesFrame = new Function(
  `${declarations("function normalizeResponsesFrame(raw) {", "function normalizeWsFrame(data) {")}; return normalizeResponsesFrame`
)() as (raw: unknown) => unknown

test("legacy exec tool calls are normalized without touching the exec literals that are metadata", () => {
  expect(source).toContain("normalizeCommandToolName")
  expect(toolNames.normalizeCommandToolName("exec")).toBe("exec_command")
  for (const untouched of ["exec_command", "write_stdin", "request_permissions", "foo", "nsexec", ""]) {
    expect(toolNames.normalizeCommandToolName(untouched)).toBe(untouched)
  }
  // A bare legacy name becomes the registry name; a namespaced one is left alone.
  expect(toolNames.functionToolName("exec")).toBe("exec_command")
  expect(toolNames.functionToolName("exec", "mcp__server__")).toBe("mcp__server__exec")
  expect(toolNames.functionToolName("exec_command")).toBe("exec_command")
  // `"exec"` is also session metadata and a human-readable guardian label. Those strings are not
  // tool names, so they must survive the patch byte-for-byte.
  for (const metadata of [
    'var SOURCES = new Set(["cli", "vscode", "exec", "appServer", "unknown"]);',
    '    sourceKinds: ["cli", "vscode", "exec", "appServer", "unknown"],',
    '    case "unifiedExec":\n      return "exec";'
  ]) {
    expect(source).toContain(metadata)
    expect(original).toContain(metadata)
  }
})

test("large paginated replays request only a bounded newest history window", () => {
  expect(source).toContain("var REPLAY_MAX_ITEMS = 2000;")
  expect(source).toContain("var REPLAY_MAX_BYTES = 16 * 1024 * 1024;")
  expect(source).toContain("function replayEntrySize(value)")
  expect(source).toContain("maxItems: REPLAY_MAX_ITEMS")
  expect(source).toContain("const pageSize = Math.min(HISTORY_PAGE_ITEMS, 25);")
  expect(source).toContain('sortDirection: "desc"')
  expect(source).toContain("entry.item.type === \"userMessage\"")
})

test("bounded replay keeps the oldest item at a complete user-turn boundary", async () => {
  const pages = [
    [
      { item: { type: "agentMessage", id: "latest-answer", text: "answer" } },
      { item: { type: "userMessage", id: "latest-question", content: [{ text: "question" }] } },
      { item: { type: "agentMessage", id: "older-answer", text: "answer" } },
      { item: { type: "userMessage", id: "older-question", content: [{ text: "question" }] } }
    ]
  ]
  let listCall = 0
  const result: unknown[][] = []
  for await (const page of threadItemEntryPages.call({
    threadItemsList: async () => {
      listCall += 1
      return listCall === 1 ? { data: [{ item: { id: "latest-answer" } }], nextCursor: null } : { data: pages[0], nextCursor: null }
    }
  }, "session", { maxItems: 3 })) {
    result.push(page)
  }
  expect(result).toHaveLength(1)
  expect((result[0] as Array<{ item: { id: string } }>).map((entry) => entry.item.id)).toEqual([
    "older-question",
    "older-answer",
    "latest-question",
    "latest-answer"
  ])
})

test("streamed Responses frames only rename tool-call items named exec", () => {
  const frame = (item: Record<string, unknown>) => JSON.stringify({ type: "response.output_item.added", item })
  const rename = (item: Record<string, unknown>) => JSON.parse(normalizeResponsesFrame(frame(item)) as string).item.name
  expect(rename({ type: "function_call", name: "exec", arguments: "{}", call_id: "c1" })).toBe("exec_command")
  expect(rename({ type: "custom_tool_call", name: "exec", input: "", call_id: "c2" })).toBe("exec_command")
  // Only the name changes; every other field is preserved for the engine.
  const rewritten = JSON.parse(normalizeResponsesFrame(frame({ type: "function_call", name: "exec", call_id: "c1" })) as string)
  expect(rewritten.item).toEqual({ type: "function_call", name: "exec_command", call_id: "c1" })
  expect(rewritten.type).toBe("response.output_item.added")
  // Non tool-call items and non-exact names pass through untouched.
  expect(rename({ type: "function_call_output", name: "exec", output: "ok" })).toBe("exec")
  expect(rename({ type: "message", name: "exec" })).toBe("exec")
  expect(rename({ type: "function_call", name: "exec_command" })).toBe("exec_command")
  expect(rename({ type: "function_call", name: "nsexec" })).toBe("nsexec")
  // Fast path and malformed input return the original value, never a re-serialized frame.
  for (const passthrough of ['{"type":"response.created"}', "not json at all", "", 42, null, undefined, ['"exec"']]) {
    expect(normalizeResponsesFrame(passthrough) as unknown).toBe(passthrough)
  }
  expect(normalizeResponsesFrame('{"item":"exec"') as string).toBe('{"item":"exec"')
  // The relay actually uses the helper for upstream -> downstream frames.
  expect(source).toContain("downstream.send(binary ? data : normalizeWsFrame(data), { binary }, (error) => {")
})

test("different logical gateways on alwith resume the same thread with the target config, without restarting", async () => {
  const fixture = rebindFixture()
  await fixture.switch("gateway:other-enterprise:DS4.1")
  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.calls.resumes[0]).toMatchObject({
    threadId: "same-thread", cwd: "/workspace", model: "other-enterprise/DS4.1", modelProvider: "alwith",
    developerInstructions: undefined,
    config: { enterprise_policy: "other", model_providers: { alwith: { base_url: "http://127.0.0.1:12345/other" } } }
  })
  expect(fixture.calls.configs).toEqual(["other-enterprise"])
  expect(fixture.calls.unsubscribes).toEqual([{ threadId: "same-thread" }])
  expect(fixture.calls.authReads).toEqual(["alwith"])
  expect(fixture.session.account).toEqual({ id: "next" })
  expect(fixture.calls.releases).toBe(1)
  expect(fixture.calls.restarts).toBe(0)
})

test("a shared-runtime gateway with identical routing changes model in place on an active thread", async () => {
  const fixture = rebindFixture()
  fixture.routing.gateways.set("same-config-enterprise", {
    ...fixture.routing.gateway("custom-enterprise"), id: "same-config-enterprise", name: "Same config enterprise",
    bearerToken: "different-token", config: { model_catalog_json: "/tmp/other-catalog.json" }
  })
  await fixture.switch("gateway:same-config-enterprise:DS4.1")
  expect(fixture.calls.resumes).toHaveLength(0)
  expect(fixture.calls.unsubscribes).toHaveLength(0)
  expect(fixture.calls.settings).toEqual([{ threadId: "same-thread", model: "same-config-enterprise/DS4.1" }])
})

test("a shared-runtime gateway changes model in place while the session is busy", async () => {
  const fixture = rebindFixture()
  fixture.routing.gateways.set("same-config-enterprise", {
    ...fixture.routing.gateway("custom-enterprise"), id: "same-config-enterprise", name: "Same config enterprise",
    bearerToken: "different-token", config: { model_catalog_json: "/tmp/other-catalog.json" }
  })
  fixture.agent.isSessionBusy = () => true
  fixture.agent.activePrompts.set(fixture.session.sessionId, { completion: new Promise(() => {}) })

  await fixture.switch("gateway:same-config-enterprise:DS4.1")

  expect(fixture.calls.settings).toEqual([{ threadId: "same-thread", model: "same-config-enterprise/DS4.1" }])
  expect(fixture.calls.resumes).toHaveLength(0)
  expect(fixture.calls.unsubscribes).toHaveLength(0)
  expect(fixture.calls.reservations).toBe(0)
})

test("same logical gateway is a no-op unless forced", async () => {
  const fixture = rebindFixture()
  await fixture.switch(fixture.session.currentModelId)
  expect(fixture.calls.resumes).toHaveLength(0)
  expect(fixture.calls.reservations).toBe(0)
  await fixture.switch(fixture.session.currentModelId, true)
  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.calls.releases).toBe(1)
  expect(fixture.calls.restarts).toBe(0)
})

test("native alwith to enterprise applies enterprise overrides to the same session", async () => {
  const fixture = rebindFixture("gpt-native")
  await fixture.switch("gateway:other-enterprise:DS4.1")
  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.calls.resumes[0]).toMatchObject({
    threadId: "same-thread", modelProvider: "alwith", model: "other-enterprise/DS4.1",
    config: { enterprise_policy: "other" }
  })
  expect(fixture.calls.restarts).toBe(0)
})

test("an existing native chat switches to Gemini through the shared router", async () => {
  const fixture = rebindFixture("gpt-6.1", "openai")
  addGemini(fixture.routing)

  await fixture.switch("gateway:google-antigravity:gemini-4-neon")

  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.calls.resumes[0]).toMatchObject({
    threadId: "same-thread",
    modelProvider: "alwith",
    model: "google-antigravity/gemini-4-neon"
  })
  expect(fixture.calls.configs).toEqual(["google-antigravity"])
  expect(fixture.calls.restarts).toBe(0)
  expect(fixture.calls.closed).toBe(0)
})

test("an existing Gemini chat switches back to a native model on the same thread", async () => {
  const fixture = rebindFixture("gateway:google-antigravity:gemini-4-neon")
  addGemini(fixture.routing)

  await fixture.switch("gpt-6.1")

  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.calls.resumes[0]).toMatchObject({
    threadId: "same-thread",
    modelProvider: "alwith",
    model: "gpt-6.1"
  })
  expect(fixture.calls.configs).toEqual([null])
  expect(fixture.calls.restarts).toBe(0)
  expect(fixture.calls.closed).toBe(0)
})

test("an idle native thread switches even before its first turn without resuming or closing it", async () => {
  for (const provider of ["alwith", "openai"]) {
    const fixture = rebindFixture("native-first", provider)
    fixture.respond = () => { throw new Error("thread not materialized") }
    await fixture.switch("native-first")
    await fixture.switch("DS4.1")
    expect(fixture.calls.unsubscribes).toHaveLength(0)
    expect(fixture.calls.closed).toBe(0)
    fixture.agent.activePrompts.set(fixture.session.sessionId, {})
    await expect(fixture.switch("native-second")).rejects.toThrow("Wait for the current turn")
  }
})

test("explicit native and qualified picks sharing a slug resolve to distinct routes", async () => {
  const fixture = rebindFixture()
  const route = (model: string, sessionId?: string) => fixture.client.sessionRoute({ sessionId, _meta: { alwith: { model } } })
  expect(await route("DS4.1")).toEqual({ gatewayId: null, model: "DS4.1", modelProvider: null })
  expect(await route("DS4.1", "same-thread")).toEqual({ gatewayId: null, model: "DS4.1", modelProvider: "alwith" })
  expect(await route("gateway:other-enterprise:DS4.1")).toEqual({ gatewayId: "other-enterprise", model: "other-enterprise/DS4.1", modelProvider: "alwith" })
  await expect(route("gateway:removed:DS4.1")).rejects.toThrow("unavailable")
  await fixture.switch("DS4.1")
  expect(fixture.calls.configs).toEqual([null])
  expect(fixture.calls.resumes[0]).toMatchObject({ threadId: "same-thread", model: "DS4.1", modelProvider: "alwith", config: {} })
  const pinned = rebindFixture(undefined, "custom-enterprise")
  await pinned.switch("DS4.1")
  expect(pinned.calls.resumes[0]).toMatchObject({ model: "DS4.1", modelProvider: "openai" })
})

test("reopening a shared thread restores only its recorded logical route", async () => {
  for (const [model, gatewayId] of [["gateway:other-enterprise:DS4.1", "other-enterprise"], ["DS4.1", null]] as const) {
    const fixture = rebindFixture(model)
    expect(await fixture.client.sessionRoute({ sessionId: "same-thread" })).toMatchObject({ gatewayId, modelProvider: "alwith" })
  }
})

test("an existing Gemini thread restores its routed model instead of falling back to the default", async () => {
  const routing = catalog()
  addGemini(routing)
  const client: any = {
    providerCatalog: routing,
    codexClient: {
      threadRead: async () => ({ thread: { model: "google-antigravity/gemini-4-neon", modelProvider: "alwith" } })
    }
  }
  expect(await sessionRoute.call(client, { sessionId: "existing-gemini" })).toEqual({
    gatewayId: "google-antigravity",
    model: "google-antigravity/gemini-4-neon",
    modelProvider: "alwith"
  })
})

test("a legacy Gemini provider alias carries the router bearer for tool continuations", () => {
  const routing = catalog()
  addGemini(routing)
  const config = routing.threadConfig("google-antigravity")
  expect(config.model_providers.alwith.experimental_bearer_token).toBe("in-memory-only")
  expect(config.model_providers["google-antigravity"]).toMatchObject({
    base_url: "http://127.0.0.1:12345/alwith",
    experimental_bearer_token: "in-memory-only"
  })
})

test("the shared router entry recovers its bearer from the runtime environment", () => {
  const routing = catalog()
  routing.gateways.set("google-antigravity", {
    ...routing.gateway("custom-enterprise"), bearerToken: null, id: "google-antigravity", name: "Gemini",
    runtimeId: "alwith", models: [{ id: "gemini-4-neon", name: "Gemini 4 Neon" }]
  })
  const previous = process.env.ALWITH_U_ROUTER_TOKEN
  process.env.ALWITH_U_ROUTER_TOKEN = "alwith-router"
  try {
    const config = routing.threadConfig("google-antigravity")
    expect(config.model_providers.alwith.experimental_bearer_token).toBe("alwith-router")
    expect(config.model_providers["google-antigravity"].experimental_bearer_token).toBe("alwith-router")
  } finally {
    if (previous === undefined) delete process.env.ALWITH_U_ROUTER_TOKEN
    else process.env.ALWITH_U_ROUTER_TOKEN = previous
  }
})

test("a removed recorded provider is never replaced by a different seller of the same model", async () => {
  const fixture = rebindFixture("DS4.1", "removed-service")
  expect(await fixture.client.sessionRoute({ sessionId: "same-thread" })).toEqual({ gatewayId: null, modelProvider: "removed-service" })
})

test("resume failure restores the previous selection and routing without publishing auth", async () => {
  const fixture = rebindFixture()
  const previousRouting = catalog()
  const observedRouting: unknown[] = []
  fixture.respond = (params, attempt) => {
    observedRouting.push(fixture.client.providerCatalog)
    if (attempt === 1) throw new Error("target resume failed")
    return { thread: { id: params.threadId }, model: params.model, modelProvider: params.modelProvider }
  }
  await expect(fixture.switch("gateway:other-enterprise:DS4.1", false, previousRouting)).rejects.toThrow("target resume failed")
  expect(fixture.calls.resumes.map((params) => params.model)).toEqual(["other-enterprise/DS4.1", "custom-enterprise/DS4.1"])
  expect(observedRouting).toEqual([fixture.routing, previousRouting])
  expect(fixture.client.providerCatalog).toBe(fixture.routing)
  expect(fixture.calls.authReads).toEqual([])
  expect(fixture.session.account).toEqual({ id: "previous" })
  expect(fixture.session.authConfigured).toBe(false)
  expect(fixture.calls.closed).toBe(0)
  expect(fixture.calls.releases).toBe(1)
})

test("failed rollback closes the session and still releases the reservation", async () => {
  const fixture = rebindFixture()
  fixture.respond = () => { throw new Error("resume failed") }
  await expect(fixture.switch("gateway:other-enterprise:DS4.1")).rejects.toThrow("Provider selection and rollback failed; session closed")
  expect(fixture.calls.resumes).toHaveLength(2)
  expect(fixture.calls.closed).toBe(1)
  expect(fixture.calls.releases).toBe(1)
  expect(fixture.client.providerCatalog).toBe(fixture.routing)
  expect(fixture.calls.authReads).toEqual([])
})

test("busy sessions stage a shared-runtime cross-gateway switch through thread settings", async () => {
  for (const busy of [true, false]) {
    const fixture = rebindFixture()
    fixture.agent.isSessionBusy = () => busy
    if (!busy) fixture.agent.activePrompts.set(fixture.session.sessionId, {})
    await fixture.switch("gateway:other-enterprise:DS4.1")
    expect(fixture.calls.settings).toEqual([{ threadId: "same-thread", model: "other-enterprise/DS4.1" }])
    expect(fixture.calls.resumes).toHaveLength(0)
    expect(fixture.calls.reservations).toBe(0)
    expect(fixture.calls.restarts).toBe(0)
  }
})

test("legacy provider metadata no longer blocks an explicit vendor change", async () => {
  const fixture = rebindFixture(undefined, "custom-enterprise")
  await fixture.switch("gateway:other-enterprise:DS4.1")
  expect(fixture.calls.resumes).toHaveLength(1)
  expect(fixture.session.authProvider).toBe("alwith")
})

test("persistent mismatched or missing provider metadata exhausts bounded retries and rolls back without false success", async () => {
  for (const modelProvider of ["wrong-provider", undefined]) {
    const fixture = rebindFixture()
    fixture.respond = (params) => ({ thread: { id: params.threadId }, model: params.model,
      modelProvider: params.model === "custom-enterprise/DS4.1" ? "alwith" : modelProvider })
    await expect(fixture.switch("gateway:other-enterprise:DS4.1")).rejects.toThrow("did not match the selected runtime after resume retries")
    expect(fixture.calls.resumes.map((params) => params.model)).toEqual([
      ...Array(9).fill("other-enterprise/DS4.1"), "custom-enterprise/DS4.1"
    ])
    expect(fixture.calls.authReads).toEqual([])
    expect(fixture.session.authProvider).toBe("alwith")
    expect(fixture.session.account).toEqual({ id: "previous" })
    expect(fixture.session.authConfigured).toBe(false)
    expect(fixture.calls.releases).toBe(1)
    expect(fixture.calls.restarts).toBe(0)
  }
})

test("a provider that settles within the retry bound publishes auth only after matching", async () => {
  const fixture = rebindFixture()
  fixture.respond = (params, attempt) => {
    expect(fixture.calls.authReads).toEqual([])
    return { thread: { id: params.threadId }, model: params.model, modelProvider: attempt < 3 ? "old-runtime" : "alwith" }
  }
  await fixture.switch("gateway:other-enterprise:DS4.1")
  expect(fixture.calls.resumes).toHaveLength(3)
  expect(fixture.calls.authReads).toEqual(["alwith"])
  expect(fixture.calls.releases).toBe(1)
})

test("a loaded thread is detached before retrying so the new model can land", async () => {
  const fixture = rebindFixture()
  fixture.respond = (params, attempt) => {
    // The initial detach already happened before the first resume. A loaded thread keeps
    // answering with its old gateway model until a retry detaches it again. This is the
    // Fable 5.1 -> native Sol shape: the target is a plain model, not another gateway.
    const detachedForRetry = fixture.calls.unsubscribes.length > 1
    return {
      thread: { id: params.threadId },
      model: attempt === 1 || !detachedForRetry ? "custom-enterprise/DS4.1" : params.model,
      modelProvider: params.modelProvider
    }
  }
  await fixture.switch("DS4.1")
  expect(fixture.calls.settings).toEqual([{ threadId: "same-thread", model: "DS4.1" }])
  expect(fixture.calls.resumes.map((params) => params.model)).toEqual(["DS4.1"])
  expect(fixture.calls.unsubscribes).toHaveLength(1)
  expect(fixture.calls.authReads).toEqual(["alwith"])
})

test("a shared runtime accepts a stale resume echo after thread settings updated the routed model", async () => {
  const fixture = rebindFixture()
  fixture.respond = (params) => ({ thread: { id: params.threadId }, model: "custom-enterprise/DS4.1", modelProvider: "alwith" })
  fixture.agent.activePrompts.set("unrelated-thread", { completion: new Promise(() => {}) })
  await fixture.switch("gateway:other-enterprise:DS4.1")
  expect(fixture.calls.settings).toEqual([{ threadId: "same-thread", model: "other-enterprise/DS4.1" }])
  expect(fixture.calls.resumes.map((call) => call.model)).toEqual(["other-enterprise/DS4.1"])
  expect(fixture.calls.authReads).toEqual(["alwith"])
  expect(fixture.calls.closed).toBe(0)
})

test("a stale shared-runtime resume stays rejected when thread settings cannot stage the model", async () => {
  const fixture = rebindFixture()
  fixture.client.appServerClient.threadSettingsUpdate = async () => {
    throw new Error("unsupported")
  }
  fixture.respond = (params) => ({ thread: { id: params.threadId }, model: "custom-enterprise/DS4.1", modelProvider: "alwith" })
  await expect(fixture.switch("gateway:other-enterprise:DS4.1")).rejects.toThrow("did not match")
  expect(fixture.calls.authReads).toEqual([])
})

test("an unconfirmed rollback closes the session rather than accepting a prompt on an unknown route", async () => {
  const fixture = rebindFixture()
  fixture.respond = (params, attempt) => {
    if (attempt === 1) throw new Error("target rejected")
    return { thread: { id: params.threadId }, model: "other-enterprise/DS4.1", modelProvider: "alwith" }
  }
  await expect(fixture.switch("gateway:other-enterprise:DS4.1")).rejects.toThrow("rollback failed")
  expect(fixture.calls.closed).toBe(1)
  expect(fixture.calls.authReads).toEqual([])
})

test("registered restart hook resumes legacy enterprise using a process-only alias and qualified model", async () => {
  await isolatedConfig(async () => {
    const routing = catalog()
    let resumed: any
    let starts = 0
    const replacement: any = {
      providerCatalog: routing,
      codexClient: {
        threadRead: async () => ({ thread: { model: "DS4.1" } }),
        threadResume: async (params: any) => {
          resumed = params
          return { thread: {}, model: params.model, modelProvider: params.modelProvider }
        }
      },
      resumeThread: resume, initialize: async () => {}
    }
    const agent: any = {
      codexAcpClient: { providerCatalog: routing }, initializeRequest: {},
      codexProcessState: { appServerStartupArgs: ["app-server", "-c", 'model_provider="alwith"'], modelProvider: "alwith" },
      recovery: { completeReplacement() {} },
      restartCodexClient: async () => { starts++; return replacement },
      installCodexClient(client: any) { this.codexAcpClient = client }, restartEngineForProvider: restart
    }
    // Execute the bundle's actual hook registration, rather than a test-only restart callback.
    const registration = source.match(/this\.codexAcpClient\.restartForProvider = \(provider\) => this\.restartEngineForProvider\(provider\);/)![0]
    new Function(registration).call(agent)
    const client = agent.codexAcpClient
    client.codexClient = { threadResume: async () => { throw Object.assign(new Error("provider unavailable"), { provider: "custom-enterprise" }) } }
    const result = await resume.call(client, { threadId: "legacy", config: {} })
    expect(starts).toBe(1)
    expect(result.modelProvider).toBe("custom-enterprise")
    expect(resumed.model).toBe("custom-enterprise/DS4.1")
    expect(resumed.config.model_providers["custom-enterprise"].base_url).toBe("http://127.0.0.1:12345/alwith")
    expect(resumed.config.model_providers["custom-enterprise"].experimental_bearer_token).toBe("in-memory-only")
    const args = agent.codexProcessState.appServerStartupArgs.join(" ")
    expect(args).toContain("model_providers.custom-enterprise=")
    expect(args).toContain('model_provider="custom-enterprise"')
    expect(args).not.toContain("in-memory-only")
    expect(readFileSync(join(process.env.CODEX_HOME!, "config.toml"), "utf8")).toBe("# No provider declarations\n")
  })
})

test("missing gateways do not spawn a provider and missing hooks preserve the original error", async () => {
  await isolatedConfig(async () => {
    let starts = 0
    const agent: any = {
      codexAcpClient: { providerCatalog: catalog() }, codexProcessState: {}, recovery: {}, initializeRequest: {},
      restartCodexClient: async () => { starts++ }
    }
    expect(await restart.call(agent, "removed-enterprise")).toBeNull()
    expect(starts).toBe(0)
    const error = Object.assign(new Error("provider unavailable"), { provider: "custom-enterprise" })
    await expect(resume.call({ codexClient: { threadResume: async () => { throw error } } }, { threadId: "legacy" })).rejects.toBe(error)
  })
})

test("runtime selection preserves shared alwith and qualifies a legacy logical provider", async () => {
  const sessionRoute = method("  async sessionRoute(request) {", "  getCollaborationMode(", { isRecord3: (v: unknown) => !!v && typeof v === "object", appendFileSync() {} }).sessionRoute
  const routing = catalog()
  const client: any = { providerCatalog: routing, codexClient: { threadRead: async () => ({ thread: { model: "DS4.1", modelProvider: "custom-enterprise" } }) } }
  expect(await sessionRoute.call(client, { sessionId: "old" })).toEqual({ gatewayId: "custom-enterprise", modelProvider: "alwith", model: "custom-enterprise/DS4.1" })
  const selected = await sessionRoute.call(client, { _meta: { alwith: { model: "gateway:custom-enterprise:DS4.1" } } })
  expect(selected).toEqual({ gatewayId: "custom-enterprise", modelProvider: "alwith", model: "custom-enterprise/DS4.1" })
  client.codexClient.threadRead = async () => ({ thread: { model: "custom-enterprise/DS4.1", modelProvider: "custom-enterprise" } })
  expect((await sessionRoute.call(client, { sessionId: "old" })).model).toBe("custom-enterprise/DS4.1")
})

test("a legacy vendor provider is recovered from its routed model instead of staying unconfigured", async () => {
  const sessionRoute = method("  async sessionRoute(request) {", "  getCollaborationMode(", { isRecord3: (v: unknown) => !!v && typeof v === "object", appendFileSync() {} }).sessionRoute
  const routing = catalog()
  routing.gateways.set("qwen", {
    ...routing.gateway("custom-enterprise"), id: "qwen", name: "Qwen", runtimeId: "alwith",
    models: [{ id: "deepseek-v4.1-flash-1017", name: "DeepSeek 4.1 Flash" }]
  })
  const client: any = {
    providerCatalog: routing,
    codexClient: { threadRead: async () => ({ thread: { model: "qwen/deepseek-v4.1-flash-1017", modelProvider: "qwen" } }) },
    getResumeModelProvider: async () => "alwith"
  }
  expect(await sessionRoute.call(client, { sessionId: "legacy-qwen" })).toEqual({
    gatewayId: "qwen", model: "qwen/deepseek-v4.1-flash-1017", modelProvider: "alwith"
  })
})

test("a legacy custom provider with a bare model is qualified through its live gateway", async () => {
  const sessionRoute = method("  async sessionRoute(request) {", "  getCollaborationMode(", { isRecord3: (v: unknown) => !!v && typeof v === "object", appendFileSync() {} }).sessionRoute
  const routing = catalog()
  routing.gateways.set("qwen", {
    ...routing.gateway("custom-enterprise"), id: "qwen", name: "Qwen", runtimeId: "alwith",
    models: [{ id: "qwen3.8-flash", name: "Qwen 3.8 Flash" }]
  })
  const client: any = {
    providerCatalog: routing,
    codexClient: { threadRead: async () => ({ thread: { model: "qwen3.8-flash", modelProvider: "custom-637573746f6d5f3161393039323735373832653462316461663630326663373538616331666466" } }) }
  }
  expect(await sessionRoute.call(client, { sessionId: "legacy-custom" })).toEqual({
    gatewayId: "qwen", model: "qwen/qwen3.8-flash", modelProvider: "alwith"
  })
})

test("a shared-router thread recovers a unique bare gateway model", async () => {
  const routing = catalog()
  routing.gateways.set("deepseek", {
    ...routing.gateway("custom-enterprise"), id: "deepseek", name: "DeepSeek", runtimeId: "alwith",
    models: [{ id: "deepseek-flash", name: "DeepSeek Flash" }]
  })
  const client: any = {
    providerCatalog: routing,
    codexClient: { threadRead: async () => ({ thread: { model: "deepseek-flash", modelProvider: "alwith" } }) }
  }
  expect(await sessionRoute.call(client, { sessionId: "legacy-deepseek" })).toEqual({
    gatewayId: "deepseek", model: "deepseek/deepseek-flash", modelProvider: "alwith"
  })
})

test("a native thread never recovers a bare slug from a third-party gateway", async () => {
  const routing = catalog()
  routing.gateways.set("deepseek", {
    ...routing.gateway("custom-enterprise"), id: "deepseek", name: "DeepSeek", runtimeId: "alwith",
    models: [{ id: "gpt-5", name: "Same name" }]
  })
  const client: any = {
    providerCatalog: routing,
    codexClient: { threadRead: async () => ({ thread: { model: "gpt-5", modelProvider: routing.nativeModelProvider() } }) }
  }
  expect(await sessionRoute.call(client, { sessionId: "native-same-name" })).toMatchObject({
    gatewayId: null,
    modelProvider: routing.nativeModelProvider()
  })
})

test("a shared-router thread never guesses between duplicate bare gateway models", async () => {
  const routing = catalog()
  for (const id of ["deepseek", "backup-deepseek"]) {
    routing.gateways.set(id, {
      ...routing.gateway("custom-enterprise"), id, name: id, runtimeId: "alwith",
      models: [{ id: "deepseek-flash", name: "DeepSeek Flash" }]
    })
  }
  const client: any = {
    providerCatalog: routing,
    codexClient: { threadRead: async () => ({ thread: { model: "deepseek-flash", modelProvider: "alwith" } }) }
  }
  expect(await sessionRoute.call(client, { sessionId: "ambiguous-deepseek" })).toEqual({
    gatewayId: null, modelProvider: "alwith"
  })
})

test("the model-route guards read the routing catalog through the ACP client, never a bare field", () => {
  // `providerCatalog` lives on CodexAcpClient. CodexAcpServer reaches it as
  // `this.codexAcpClient.providerCatalog`; a bare `this.providerCatalog` there is undefined and
  // took every model switch and every prompt down with
  // `undefined is not an object (evaluating 'this.providerCatalog.upstreamModel')`.
  // Optional chaining is fine — `this.providerCatalog?.hasGateway?.(x)` cannot throw — so the guard
  // is on member access, not on the field name.
  const server = declarations("class CodexAcpServer {", "\nclass ")
  expect(server).not.toContain("this.providerCatalog.")
  expect(server).toContain("this.codexAcpClient.providerCatalog")
  // The two call sites the route invariant depends on.
  expect(server).toContain("this.codexAcpClient.providerCatalog.upstreamModel(model.id)")
  expect(server).toContain("this.codexAcpClient.providerCatalog.upstreamModel(modelId.model)")
  // The unpatched bundle must satisfy the same shape, so the guard cannot be satisfied by the
  // patch alone: it has to hold for what the patch is applied to.
  const originalServer = original.slice(original.indexOf("class CodexAcpServer {"), original.indexOf("\nclass ", original.indexOf("class CodexAcpServer {") + 10))
  expect(originalServer).not.toContain("this.providerCatalog.")
})
