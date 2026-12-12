import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { Readable, Writable } from "node:stream"

import * as acp from "@agentclientprotocol/sdk/unstable"

import type { AntigravityUsage } from "../src/features/antigravity/usage"
import { isLoopbackToolName, stripMcpPrefix } from "./lib/antigravity-tool-names"
import { AntigravityToolQueue, toolPermissionChoice } from "./lib/antigravity-tool-queue"
import { type AccountIdentity, AntigravityUsageReader } from "./lib/antigravity-usage"

type Agent = { context: acp.ClientContext; ready: acp.InitializeResponse; usage: AntigravityUsageReader }
type ToolDefinition = Record<string, unknown>
type Turn = { requestId: string; abort: AbortController; hasText: boolean; openingText: string }
type Message =
  | { type: "initialize" | "logout" }
  | { type: "login"; methodId: string }
  | { type: "profile"; readId: string }
  | { type: "usage"; readId: string }
  | { type: "models"; readId: string }
  | {
      type: "turn"
      requestId: string
      model: string
      effort: string | null
      prompt: acp.ContentBlock[]
      /** Responses tool declarations forwarded by the shared Router. */
      tools?: ToolDefinition[]
      /** The newest user turn only; reused sessions send this instead of the whole history. */
      deltaPrompt?: acp.ContentBlock[]
      /** Full Codex history user-turn count; detects turns added on another provider. */
      historyUserCount?: number
      /** Results from Codex for a suspended MCP call; resumes the existing ACP prompt. */
      toolResults?: Array<{ callId: string; output: string }>
      /** Real project directory for an Agent turn. Absent keeps the legacy text-only temp dir. */
      cwd?: string
      /** Stable key to reuse one ACP session across turns. Absent keeps one-shot sessions. */
      sessionKey?: string
    }
  | { type: "cancel"; requestId: string }
  | { type: "permission_answer"; requestId: string; permissionId: string; optionId: string | null }

type PermissionWaiter = { resolve: (optionId: string | null) => void }

const binaryIndex = process.argv.indexOf("--binary")
const binary = binaryIndex >= 0 ? process.argv[binaryIndex + 1] : undefined
const binaryArgs = binaryIndex >= 0 ? process.argv.slice(binaryIndex + 2) : []
if (binary === undefined || binary === "") throw new Error("Antigravity ACP binary was not supplied")
/**
 * `agy_acp_server` gates third-party models (Claude 5.5, GPT-OSS) on `clientInfo.name`: only
 * Zed/JetBrains/Android Studio/Xcode get the full catalog. An absent or unrecognised name gets
 * Gemini only, and selecting Claude then fails with the misleading "not available for the current
 * authentication method" even on an entitled account. This app renders the same model/effort
 * selectors as those clients, so identify as one of the accepted ACP clients at initialize time.
 * The `client({ name })` below is only a local handler label and is not sent to the agent.
 */
const ACP_CLIENT_INFO = { name: "zed", version: "1.0.0" } as const

const turns = new Map<string, Turn>()
const sessions = new Map<string, Turn>()
let loopbackMcp: LoopbackMcp
/** Stable caller key -> ACP session id, so a conversation survives across turns. */
const sessionKeys = new Map<string, string>()
/** Stable caller key -> the working directory its ACP session was opened in. */
const sessionDirs = new Map<string, string>()
/** ACP session id -> how many user turns of the Codex history it has already seen. */
const sessionUserCounts = new Map<string, number>()
/** Config options returned by session/new, kept so a reused session can still switch model/effort. */
const sessionOptions = new Map<string, acp.SessionConfigOption[]>()
/**
 * permissionId -> pending permission decision.
 *
 * ACP asks for permission once per tool call, so one turn raises this request many times, and a
 * single turn-scoped waiter cannot represent that: answering the first request used to delete the
 * channel, so every later tool call was auto-cancelled and the agent stopped producing any text.
 * Each request now gets its own id, and the turn keeps a set of the ids it still owes an answer
 * for so a finished turn can release them all.
 */
const permissions = new Map<string, PermissionWaiter>()
/** turn requestId -> permissionIds still waiting for a user decision. */
const turnPermissions = new Map<string, Set<string>>()
let child: ChildProcessWithoutNullStreams | null = null
/** Short-lived ACP used only while a quota read is in flight. */
let starting: Promise<Agent> | null = null
let observedAccount: AccountIdentity | null = null
const regionError = "User location is not supported for the API use."
const ineligibleRegionError = "not currently available in your location"

function send(event: unknown): void {
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

function reportError(error: unknown, requestId?: string): void {
  const raw = error instanceof Error ? error.message : String(error)
  // The harness reports its region refusal as a nested executor error. Preserve a stable marker
  // so the Responses layer and the UI can name the real cause instead of "stream disconnected".
  const message =
    raw.includes(regionError) || raw.includes(ineligibleRegionError) ? `antigravity_region_unsupported: ${raw}` : raw
  send({ type: "error", requestId, message: message.slice(0, 1000) })
}

type PendingMcpCall = {
  callId: string
  turn: Turn
  resolve: (result: unknown) => void
  response: ServerResponse
  timer: ReturnType<typeof setInterval>
  published: PublishedTool
  argumentsJson: string
}
type PublishedTool = { name: string; namespace: string | null; custom: boolean }
type McpTenant = {
  token: string
  tools: ToolDefinition[]
  published: Map<string, PublishedTool>
  turn: Turn
  /** Reused sessions keep one MCP endpoint for their whole life; one-shot turns delete it. */
  persistent: boolean
}

/**
 * A loopback Streamable HTTP MCP server. Gemini is only allowed to see these declarations; the
 * actual call stays suspended until Codex returns function_call_output through the shared Router.
 * Keeping this in the Bun bridge prevents a second frontend/native tool executor from appearing.
 */
class LoopbackMcp {
  private server: HttpServer | null = null
  private port = 0
  private tenants = new Map<string, McpTenant>()
  /** Stable session key -> the MCP token its ACP session was created with. */
  private sessionTokens = new Map<string, string>()
  private calls = new AntigravityToolQueue<Turn, PendingMcpCall>(
    (call) =>
      send({
        type: "tool_call",
        requestId: call.turn.requestId,
        toolCall: {
          callId: call.callId,
          name: call.published.name,
          arguments: call.argumentsJson,
          namespace: call.published.namespace,
          custom: call.published.custom,
          kind: "function",
          status: "pending"
        }
      }),
    (call) => {
      clearInterval(call.timer)
      call.resolve({ content: [{ type: "text", text: "Codex turn ended before the tool completed" }], isError: true })
    }
  )

  async start(): Promise<void> {
    if (this.server !== null) return
    this.server = createServer((request, response) => void this.handle(request, response))
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject)
      this.server!.listen(0, "127.0.0.1", () => resolve())
    })
    this.port = (this.server.address() as { port: number }).port
  }

  config(turn: Turn, tools: ToolDefinition[], sessionKey?: string): acp.McpServer {
    const token = sessionKey === undefined ? crypto.randomUUID() : (this.sessionTokens.get(sessionKey) ?? crypto.randomUUID())
    const flattened = flattenTools(tools)
    const existing = this.tenants.get(token)
    if (existing !== undefined) {
      existing.turn = turn
      existing.tools = flattened.tools
      existing.published = flattened.published
    } else {
      this.tenants.set(token, {
        token,
        tools: flattened.tools,
        published: flattened.published,
        turn,
        persistent: sessionKey !== undefined
      })
    }
    if (sessionKey !== undefined) this.sessionTokens.set(sessionKey, token)
    turn.abort.signal.addEventListener("abort", () => this.release(turn), { once: true })
    return {
      type: "http",
      name: "codex-tools",
      url: `http://127.0.0.1:${this.port}/mcp/${token}`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }]
    }
  }

  /** A reused ACP session keeps its original MCP URL; only the active turn/tool list changes. */
  attach(sessionKey: string, turn: Turn, tools: ToolDefinition[]): void {
    const token = this.sessionTokens.get(sessionKey)
    const tenant = token === undefined ? undefined : this.tenants.get(token)
    if (tenant === undefined) return
    const flattened = flattenTools(tools)
    tenant.turn = turn
    tenant.tools = flattened.tools
    tenant.published = flattened.published
  }

  releaseSession(sessionKey: string): void {
    const token = this.sessionTokens.get(sessionKey)
    if (token === undefined) return
    this.tenants.delete(token)
    this.sessionTokens.delete(sessionKey)
  }

  hasPending(callId: string): boolean {
    return this.calls.has(callId)
  }

  resolve(callId: string, requestId: string, output: string): boolean {
    const pending = this.calls.take(callId)
    if (pending === undefined) return false
    // The ACP prompt is still owned by the first request, but every later event must target the
    // new Responses HTTP request that carries function_call_output. Move the same turn object;
    // never create a second Agent session or a second tool executor for a continuation.
    turns.delete(pending.turn.requestId)
    pending.turn.requestId = requestId
    turns.set(requestId, pending.turn)
    clearInterval(pending.timer)
    pending.resolve({ content: [{ type: "text", text: output }] })
    this.calls.pump()
    return true
  }

  release(turn: Turn): void {
    for (const [token, tenant] of this.tenants) {
      if (tenant.turn === turn && !tenant.persistent) this.tenants.delete(token)
    }
    this.calls.release(turn)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = request.url?.match(/^\/mcp\/([\w-]+)$/)?.[1]
    const tenant = token === undefined ? undefined : this.tenants.get(token)
    if (tenant === undefined || request.method !== "POST") {
      response.writeHead(request.method === "DELETE" ? 200 : 404).end()
      return
    }
    const authorization = request.headers.authorization
    if (authorization !== `Bearer ${tenant.token}`) {
      response.writeHead(401).end()
      return
    }
    let parsed: Record<string, any>
    try {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, any>
    } catch {
      response
        .writeHead(400)
        .end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }))
      return
    }
    const id = parsed.id
    if (id === undefined) {
      response.writeHead(202).end()
      return
    }
    const reply = (result: unknown): void => {
      const body = JSON.stringify({ jsonrpc: "2.0", id, result })
      response.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
      response.end(body)
    }
    if (parsed.method === "initialize") {
      reply({
        protocolVersion: parsed.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "codex-tools", version: "1.0.0" }
      })
      return
    }
    if (parsed.method === "ping") {
      reply({})
      return
    }
    if (parsed.method === "tools/list") {
      reply({ tools: tenant.tools })
      return
    }
    if (parsed.method !== "tools/call") {
      reply({})
      return
    }
    const name = String(parsed.params?.name ?? "")
    const published = tenant.published.get(name) ?? tenant.published.get(stripMcpPrefix(name))
    if (published === undefined) {
      reply({ content: [{ type: "text", text: "Tool was not published by Codex" }], isError: true })
      return
    }
    const args =
      parsed.params?.arguments !== null && typeof parsed.params?.arguments === "object" ? parsed.params.arguments : {}
    const turn = tenant.turn
    if (turn.abort.signal.aborted) {
      reply({ content: [{ type: "text", text: "No active Codex turn" }], isError: true })
      return
    }
    const callId = `call_${crypto.randomUUID()}`
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive"
    })
    response.flushHeaders()
    const waitingSince = Date.now()
    const timer = setInterval(() => {
      // The model is suspended while Codex runs the tool. This is only an orphan cleanup limit,
      // not a model-response timeout, and should not cut off a routine long-running tool.
      if (Date.now() - waitingSince >= 60 * 60 * 1000) {
        reportError(new Error("antigravity_tool_wait_deadline: Codex did not return the tool result before the bridge retention limit."), turn.requestId)
        turn.abort.abort()
        return
      }
      response.write(": keepalive\n\n")
    }, 10_000)
    const result = await new Promise<unknown>((resolve) => {
      const call: PendingMcpCall = {
        callId,
        turn,
        resolve,
        response,
        timer,
        published,
        argumentsJson: JSON.stringify(args)
      }
      this.calls.enqueue(call)
    })
    clearInterval(timer)
    response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`)
    response.end()
  }
}

function flattenTools(tools: ToolDefinition[]): { tools: ToolDefinition[]; published: Map<string, PublishedTool> } {
  const output: ToolDefinition[] = []
  const published = new Map<string, PublishedTool>()
  const visit = (tool: ToolDefinition, namespace?: string): void => {
    if (tool.type === "namespace" && Array.isArray(tool.tools)) {
      for (const nested of tool.tools as ToolDefinition[]) visit(nested, String(tool.name ?? namespace ?? ""))
      return
    }
    if (tool.type !== "function" && tool.type !== "custom") return
    const name = String(tool.name ?? "")
    if (!name) return
    const publishedName = namespace && !name.startsWith(`${namespace}__`) ? `${namespace}__${name}` : name
    published.set(publishedName, { name, namespace: namespace ?? null, custom: tool.type === "custom" })
    output.push({
      name: publishedName,
      description: String(tool.description ?? ""),
      inputSchema:
        tool.type === "custom"
          ? { type: "object", properties: { input: { type: "string" } }, required: ["input"] }
          : (tool.parameters ?? { type: "object", properties: {} })
    })
  }
  for (const tool of tools) visit(tool)
  return { tools: output, published }
}

loopbackMcp = new LoopbackMcp()

/** Extract only public identity fields from ACP metadata; never inspect token-shaped fields. */
function accountIdentity(value: unknown): AccountIdentity | null {
  const queue: unknown[] = [value]
  const seen = new Set<object>()
  let email: string | undefined
  let displayName: string | undefined
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === null || typeof current !== "object" || seen.has(current)) continue
    seen.add(current)
    for (const [key, nested] of Object.entries(current)) {
      const normalized = key.toLowerCase().replaceAll("_", "")
      if (typeof nested === "string" && nested.trim() !== "") {
        if (
          email === undefined &&
          (normalized === "email" || normalized === "emailaddress" || normalized === "useremail") &&
          nested.includes("@")
        )
          email = nested.trim()
        if (displayName === undefined && (normalized === "displayname" || normalized === "accountname"))
          displayName = nested.trim()
        // Google ACP's onboarding metadata can carry the account only inside a signed Google
        // AccountChooser URL (for example `...?Email=name%40gmail.com&continue=...`). The URL is
        // already public metadata returned by ACP, so parsing this one query parameter does not
        // touch the Keychain credential or decode a token.
        if (email === undefined) {
          try {
            const url = new URL(nested)
            const candidate = url.searchParams.get("Email") ?? url.searchParams.get("email")
            if (candidate !== null && candidate.includes("@")) email = candidate
          } catch {
            // Metadata strings that are not URLs are intentionally ignored here.
          }
        }
      }
      if (nested !== null && typeof nested === "object") queue.push(nested)
    }
  }
  return email === undefined && displayName === undefined ? null : { email, displayName }
}

/**
 * ACP's onboarding result currently prints its public Google AccountChooser URI to stderr. It
 * carries `Email=` but no credential. Capture that one public field for the signed-in account
 * label, then redact it before the process log reaches the app's diagnostics file.
 */
function observeAccountFromOfficialLog(text: string): string {
  const match = /[?&]Email=([^&\s'"}]+)/i.exec(text)
  if (match?.[1] !== undefined) {
    try {
      const email = decodeURIComponent(match[1])
      if (email.includes("@")) {
        observedAccount = { ...observedAccount, email }
        send({ type: "account_hint", account: observedAccount })
      }
    } catch {
      // The official log remains useful even if an unexpected percent escape cannot decode.
    }
  }
  return redactAccountDetail(text)
}

function redactAccountDetail(text: string): string {
  return text
    .replace(/([?&]Email=)[^&\s'"}]+/gi, "$1<redacted>")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "<redacted-email>")
}

function sendText(turn: Turn, text: string): void {
  if (text.trim() === "") return
  turn.hasText = true
  send({ type: "delta", requestId: turn.requestId, text })
}

function receiveText(turn: Turn, text: string): void {
  if (turn.hasText) {
    send({ type: "delta", requestId: turn.requestId, text })
    return
  }
  turn.openingText += text
  if (turn.openingText.length <= 256 && regionError.startsWith(turn.openingText.trim())) return
  sendText(turn, turn.openingText)
  turn.openingText = ""
}

function startAgent(): Promise<Agent> {
  if (starting !== null) return starting
  const processHandle = spawn(binary!, binaryArgs, {
    cwd: process.env.ANTIGRAVITY_WORKDIR ?? homedir(),
    env: {
      ...process.env,
      NO_PROXY: [process.env.NO_PROXY, "127.0.0.1", "localhost", "::1"].filter(Boolean).join(","),
      no_proxy: [process.env.no_proxy, "127.0.0.1", "localhost", "::1"].filter(Boolean).join(",")
    },
    stdio: ["pipe", "pipe", "pipe"]
  }) as ChildProcessWithoutNullStreams
  child = processHandle
  processHandle.stderr.on("data", (data: Buffer) =>
    process.stderr.write(observeAccountFromOfficialLog(data.toString()))
  )
  const stdout = Readable.toWeb(processHandle.stdout) as unknown as ReadableStream<Uint8Array>
  const stream = acp.ndJsonStream(Writable.toWeb(processHandle.stdin), stdout)
  const usage = new AntigravityUsageReader()
  const connection = acp
    .client({ name: "alwith-u-antigravity-bridge" })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      const turn = sessions.get(params.sessionId)
      const tool = params.toolCall as unknown as Record<string, unknown>
      const name = typeof tool.name === "string" ? tool.name : typeof tool.title === "string" ? tool.title : ""
      // Gemini may only invoke the loopback MCP tools published from Codex. Codex receives the
      // resulting function_call and remains the sole approval/execution authority; native ACP
      // file/terminal requests stay cancelled so they can never bypass the shared Router.
      if (turn !== undefined && isLoopbackToolName(name)) {
        const optionId = toolPermissionChoice(params.options ?? [])
        return Promise.resolve(
          optionId === null ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId } }
        )
      }
      // Legacy text-only turns have no Agent surface and no user to ask: keep cancelling them.
      // Only Agent turns register a permission channel the host can answer.
      if (turn === undefined || turn.abort.signal.aborted) {
        return Promise.resolve({ outcome: { outcome: "cancelled" } })
      }
      const turnId = turn.requestId
      if (!turnPermissions.has(turnId)) {
        return Promise.resolve({ outcome: { outcome: "cancelled" } })
      }
      // One id per request: a turn can ask again for the next tool call.
      const permissionId = `${turnId}:${String(params.toolCall.toolCallId ?? crypto.randomUUID())}:${permissions.size}`
      turnPermissions.get(turnId)!.add(permissionId)
      return new Promise<{ outcome: acp.RequestPermissionOutcome }>((resolve) => {
        permissions.set(permissionId, {
          resolve: (optionId) => {
            permissions.delete(permissionId)
            turnPermissions.get(turnId)?.delete(permissionId)
            resolve({ outcome: optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId } })
          }
        })
        send({
          type: "permission_request",
          requestId: turnId,
          permissionId,
          toolCall: {
            toolCallId: tool.toolCallId ?? null,
            kind: tool.kind ?? "other",
            name: tool.name ?? tool.title ?? null,
            title: tool.title ?? tool.name ?? null,
            status: tool.status ?? "pending"
          },
          options: (params.options ?? []).map((option) => ({
            optionId: option.optionId,
            name: option.name,
            kind: option.kind
          }))
        })
      })
    })
    .onNotification(acp.methods.client.session.update, ({ params }) => {
      const update = params.update
      if (update.sessionUpdate === "available_commands_update") {
        usage.commands(
          params.sessionId,
          update.availableCommands.some((command) => command.name === "usage")
        )
        return
      }
      // `/usage` runs in a short-lived ACP session that is intentionally not registered in the
      // chat `sessions` map. Capture its complete message/chunk output before the chat-only guard;
      // otherwise the official quota report is silently discarded and the UI always says that no
      // displayable window was returned.
      if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
        const usageText = update.content.text
        if (typeof usageText === "string" && usageText !== "") usage.text(params.sessionId, usageText)
      }
      const turn = sessions.get(params.sessionId)
      if (turn === undefined || turn.abort.signal.aborted) return
      // Agent turns forward tool activity so the host can render tool cards. Legacy callers ignore
      // unknown event types, making this inert when no Agent surface consumes it.
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        const tool = update as unknown as Record<string, unknown>
        send({
          type: "tool_call_update",
          requestId: turn.requestId,
          toolCall: {
            toolCallId: tool.toolCallId ?? tool.id ?? null,
            kind: tool.kind ?? "other",
            // Forward name and title separately: the chat card renders `name` as its label and
            // `title` as the description. Collapsing them into one field showed every tool as
            // the generic "Tool" label.
            name: tool.name ?? tool.title ?? null,
            title: tool.title ?? tool.name ?? null,
            // Forward the agent's real status. Hard-coding it ("tool_call" => in_progress,
            // every update => completed) marked a tool finished on its first progress tick and
            // hid genuine failures, so the card looked frozen while work was still running.
            status: tool.status ?? (update.sessionUpdate === "tool_call" ? "pending" : "in_progress"),
            rawInput: tool.rawInput ?? null,
            rawOutput: tool.rawOutput ?? null
          }
        })
        return
      }
      if (update.sessionUpdate !== "agent_message_chunk" || update.content.type !== "text") return
      const text = update.content.text
      if (typeof text !== "string" || text === "") return
      usage.text(params.sessionId, text)
      receiveText(turn, text)
    })
    .connect(stream)
  const ended = (error: Error): void => {
    if (child !== processHandle) return
    child = null
    starting = null
    for (const waiter of permissions.values()) waiter.resolve(null)
    permissions.clear()
    sessionKeys.clear()
    sessionOptions.clear()
    sessions.clear()
    connection.close(error)
    void usage.clear()
    send({ type: "exit" })
  }
  processHandle.once("error", ended)
  processHandle.once("close", (code) => ended(new Error(`Antigravity ACP exited (${code ?? "signal"})`)))
  const context = connection.agent
  const initialize: acp.InitializeRequest = {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: ACP_CLIENT_INFO.name, version: ACP_CLIENT_INFO.version }
  }
  starting = context
    .request(acp.methods.agent.initialize, initialize)
    .then((ready) => ({ context, ready, usage }))
    .catch((error: unknown) => {
      ended(new Error("Antigravity initialization failed"))
      processHandle.kill()
      throw error
    })
  return starting
}

function closeSession(agent: Agent, sessionId: string): void {
  const capabilities = agent.ready.agentCapabilities?.sessionCapabilities
  if (capabilities?.close !== undefined)
    void agent.context.request(acp.methods.agent.session.close, { sessionId }).catch(() => {})
  if (capabilities?.delete !== undefined)
    void agent.context.request(acp.methods.agent.session.delete, { sessionId }).catch(() => {})
}

async function selectOption(
  context: acp.ClientContext,
  sessionId: string,
  options: acp.SessionConfigOption[],
  category: string,
  value: string,
  signal: AbortSignal
): Promise<acp.SessionConfigOption[]> {
  const option = options.find((entry) => entry.type === "select" && entry.category === category)
  if (!option || option.type !== "select") {
    if (category !== "model") return options
    throw new Error("Antigravity did not publish its model choices. Check your Google sign-in in Settings → Models.")
  }
  if (option.currentValue === value) return options
  const choices = option.options.flatMap((entry) => ("options" in entry ? entry.options : [entry]))
  // The agent may accept model ids it did not advertise (its third-party catalog is gated by
  // clientInfo/version). Let the agent validate model ids; keep the local check for effort/mode,
  // where an unknown value is always a client bug.
  if (!choices.some((entry) => entry.value === value) && category !== "model") {
    throw new Error(`Antigravity does not offer ${value} for ${category} on this account.`)
  }
  const result = await context.request(
    acp.methods.agent.session.setConfigOption,
    {
      sessionId,
      configId: "configId" in option && typeof option.configId === "string" ? option.configId : option.id,
      value
    },
    { cancellationSignal: signal }
  )
  return result.configOptions ?? options
}

async function runTurn(message: Extract<Message, { type: "turn" }>): Promise<void> {
  const {
    requestId,
    model,
    effort,
    prompt,
    deltaPrompt,
    cwd,
    sessionKey: rawSessionKey,
    tools = [],
    toolResults = [],
    historyUserCount = 0
  } = message
  // JSON `null` is not "absent": normalize before it becomes a Map key or a prompt.
  const sessionKey = typeof rawSessionKey === "string" && rawSessionKey !== "" ? rawSessionKey : undefined
  const delta = Array.isArray(deltaPrompt) ? deltaPrompt : undefined
  // Unification guard (2026-12-01): only the shared `alwith` Router may send the text-only `turn`.
  // The Router may now pass `sessionKey` so one Codex thread reuses one ACP session; `cwd` stays
  // absent and a stable temp directory is used. Do not turn this into a second model-call entry.
  const isAgent = typeof cwd === "string" && cwd.trim() !== ""
  const turn: Turn = { requestId, abort: new AbortController(), hasText: false, openingText: "" }
  // Register the permission channel before any prompt: the ACP agent may ask while the turn runs.
  if (isAgent) turnPermissions.set(requestId, new Set())
  const { signal } = turn.abort
  let directory: string | undefined
  let sessionId: string | undefined
  let agent: Agent | undefined
  let oneShot = true
  let resumedCount = 0
  if (toolResults.length === 0) turns.set(requestId, turn)
  try {
    agent = await startAgent()
    signal.throwIfAborted()
    await loopbackMcp.start()
    // A function_call_output is a continuation, not a new Gemini prompt. Resolve every matching
    // hanging MCP request first; a fresh session below is only correct for an actual user turn.
    if (toolResults.length > 0 && !toolResults.every((result) => loopbackMcp.hasPending(result.callId))) {
      // A continuation without all of its suspended MCP calls must never be replayed as a fresh
      // prompt: that could make Gemini issue a mutating tool a second time after a retry/restart.
      throw new Error(
        "The Gemini tool result no longer matches every pending call. Retry the user request instead of replaying the tool."
      )
    }
    resumedCount = toolResults.filter((result) => loopbackMcp.resolve(result.callId, requestId, result.output)).length
    if (resumedCount > 0) {
      // The outstanding ACP prompt owns completion and will emit its own done/error event.
      return
    }
    const { context } = agent
    let reused = sessionKey === undefined ? undefined : sessionKeys.get(sessionKey)
    // A conversation can gain turns on another provider while this Antigravity session is idle.
    // Reusing it would skip those turns; the history count is the generation marker. A normal
    // consecutive turn grows by exactly one; anything else (switch away/back, compaction) resets.
    if (reused !== undefined && toolResults.length === 0 && historyUserCount > 0) {
      const seen = sessionUserCounts.get(reused)
      if (seen !== undefined && historyUserCount !== seen + 1) {
        closeSession(agent, reused)
        loopbackMcp.releaseSession(sessionKey!)
        sessionKeys.delete(sessionKey!)
        sessionOptions.delete(reused)
        sessionUserCounts.delete(reused)
        reused = undefined
      }
    }
    let fresh = false
    let options: acp.SessionConfigOption[] = []
    if (reused !== undefined) {
      // A resumed session keeps its model/thought_level from the first turn; the host sends the
      // same ids and they are already selected, so re-applying them is unnecessary.
      sessionId = reused
      options = sessionOptions.get(reused) ?? []
      oneShot = false
    } else {
      // Router turns have no real project directory. A stable temp dir per session keeps the ACP
      // agent happy without creating a new directory on every turn.
      directory =
        isAgent
          ? cwd!
          : sessionKey === undefined
            ? await mkdtemp(join(tmpdir(), "alwith-gemini-chat-"))
            : (sessionDirs.get(sessionKey) ?? (await mkdtemp(join(tmpdir(), "alwith-gemini-chat-"))))
      if (sessionKey !== undefined && !sessionDirs.has(sessionKey)) sessionDirs.set(sessionKey, directory)
      const opened = await context.request(
        acp.methods.agent.session.new,
        { cwd: directory, mcpServers: tools.length === 0 ? [] : [loopbackMcp.config(turn, tools, sessionKey)] },
        { cancellationSignal: signal }
      )
      sessionId = opened.sessionId
      options = opened.configOptions ?? []
      sessionOptions.set(sessionId, options)
      sessionUserCounts.set(sessionId, historyUserCount)
      fresh = true
      if (sessionKey !== undefined) {
        sessionKeys.set(sessionKey, sessionId)
        oneShot = false
      }
    }
    signal.throwIfAborted()
    // A reused Agent session keeps its selected model until this call. Apply the requested model
    // and thought level through session/set_config_option on every turn; selectOption is a no-op
    // when the values already match.
    if (options.length > 0) {
      options = await selectOption(context, sessionId, options, "model", model, signal)
      if (effort !== null) await selectOption(context, sessionId, options, "thought_level", effort, signal)
      sessionOptions.set(sessionId, options)
      signal.throwIfAborted()
    } else if (fresh) {
      throw new Error("Antigravity did not publish model configuration for this session.")
    }
    sessions.set(sessionId, turn)
    if (reused !== undefined && sessionKey !== undefined) loopbackMcp.attach(sessionKey, turn, tools)
    const cancel = () => void context.notify(acp.methods.agent.session.cancel, { sessionId }).catch(() => {})
    signal.addEventListener("abort", cancel, { once: true })
    try {
      // Record the user-turn count before the prompt starts: a tool call returns early from this
      // turn, but the user message is already part of both histories.
      if (historyUserCount > 0) sessionUserCounts.set(sessionId, historyUserCount)
      const result = await context.request(
        acp.methods.agent.session.prompt,
        // A reused session already holds the earlier turns. Sending the full history again would
        // make Antigravity see every turn twice; only the newest user turn is new.
        { sessionId, prompt: reused !== undefined && delta !== undefined ? delta : prompt },
        { cancellationSignal: signal }
      )
      signal.throwIfAborted()
      if (turn.openingText.trim() === regionError) throw new Error(regionError)
      sendText(turn, turn.openingText)
      if (!turn.hasText) throw new Error(`Antigravity returned no chat text (${result.stopReason}).`)
      // A tool continuation retargets the same ACP turn to the new Responses request id.
      // Using the original id here strands the resumed request waiting forever for `done`.
      send({ type: "done", requestId: turn.requestId, stopReason: result.stopReason })
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  } catch (error) {
    // Antigravity answers this when a reused ACP session points at a resource the current agent
    // generation no longer has. Drop the session so the next send rebuilds from full history
    // instead of failing forever with the same entity id.
    if (sessionKey !== undefined && sessionId !== undefined && agent !== undefined && /Requested entity was not found/i.test(String(error))) {
      closeSession(agent, sessionId)
      loopbackMcp.releaseSession(sessionKey)
      sessionKeys.delete(sessionKey)
      sessionOptions.delete(sessionId)
      sessionUserCounts.delete(sessionId)
    }
    if (!signal.aborted) reportError(error, turn.requestId)
  } finally {
    if (resumedCount === 0) loopbackMcp.release(turn)
    if (resumedCount === 0) turns.delete(turn.requestId)
    // Release every permission this turn is still waiting on, so the ACP child never blocks on a
    // dialog nobody will answer.
    const owed = turnPermissions.get(requestId)
    if (owed !== undefined) {
      turnPermissions.delete(requestId)
      for (const permissionId of owed) permissions.get(permissionId)?.resolve(null)
    }
    if (sessionId !== undefined) {
      sessions.delete(sessionId)
      // Reused Agent sessions stay alive for the next turn; only one-shot text sessions close.
      if (oneShot && agent !== undefined) closeSession(agent, sessionId)
    }
    // Never delete the caller's real project directory — only our own temp dirs are disposable.
    if (directory !== undefined && oneShot) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

function accountTier(meta: Record<string, unknown> | null | undefined): unknown {
  return (meta?.antigravity as { tier?: unknown } | undefined)?.tier ?? null
}

type UsageResult = { tier?: unknown; account?: AccountIdentity | null; usage: AntigravityUsage }

function usageTransport(agent: Agent) {
  const { context } = agent
  return {
    open: async (cwd: string, signal: AbortSignal) => {
      const opened = await context.request(
        acp.methods.agent.session.new,
        { cwd, mcpServers: [] },
        { cancellationSignal: signal }
      )
      return { sessionId: opened.sessionId, tier: accountTier(opened._meta), account: accountIdentity(opened._meta) }
    },
    prompt: (sessionId: string, text: "/usage", signal: AbortSignal) =>
      context.request(
        acp.methods.agent.session.prompt,
        {
          sessionId,
          prompt: [{ type: "text", text }]
        },
        { cancellationSignal: signal }
      ),
    close: (sessionId: string) => closeSession(agent, sessionId)
  }
}

async function readUsage(readId: string): Promise<void> {
  try {
    const agent = await startAgent()
    const result: UsageResult = await agent.usage.read(usageTransport(agent), AbortSignal.timeout(60_000))
    send({ type: "usage", readId, ...result })
  } catch {
    send({ type: "usage", readId, usage: { status: "error" } })
  }
}

async function readProfile(readId: string): Promise<void> {
  let directory: string | undefined
  let sessionId: string | undefined
  try {
    const agent = await startAgent()
    directory = await mkdtemp(join(tmpdir(), "alwith-gemini-profile-"))
    const opened = await agent.context.request(
      acp.methods.agent.session.new,
      { cwd: directory, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(15_000) }
    )
    sessionId = opened.sessionId
    send({
      type: "profile",
      readId,
      account: accountIdentity(opened._meta) ?? observedAccount,
      tier: accountTier(opened._meta)
    })
  } catch {
    send({ type: "profile", readId, account: null })
  } finally {
    if (sessionId !== undefined && starting !== null) {
      void starting.then((agent) => closeSession(agent, sessionId!)).catch(() => {})
    }
    if (directory !== undefined) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Reads the model choices the signed-in account actually offers. The static catalog in settings
 * is a superset (models come and go with the account's plan), so the picker cannot tell on its
 * own that an id such as `claude-sonnet-5-5` is unavailable. Opening a session and reading its
 * `model` select is the only authoritative answer; it is read-only and closes immediately.
 */
async function readModels(readId: string): Promise<void> {
  let directory: string | undefined
  let sessionId: string | undefined
  try {
    const agent = await startAgent()
    directory = await mkdtemp(join(tmpdir(), "alwith-gemini-models-"))
    const opened = await agent.context.request(
      acp.methods.agent.session.new,
      { cwd: directory, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(15_000) }
    )
    sessionId = opened.sessionId
    const option = (opened.configOptions ?? []).find((entry) => entry.type === "select" && entry.category === "model")
    const choices =
      option?.type === "select" ? option.options.flatMap((entry) => ("options" in entry ? entry.options : [entry])) : []
    send({
      type: "models",
      readId,
      models: choices.map((choice) => ({ value: choice.value, label: choice.name })),
      current: option?.type === "select" ? option.currentValue : null
    })
  } catch (error) {
    send({ type: "models", readId, models: [], error: error instanceof Error ? error.message : String(error) })
  } finally {
    if (sessionId !== undefined && starting !== null) {
      void starting.then((agent) => closeSession(agent, sessionId!)).catch(() => {})
    }
    if (directory !== undefined) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

async function account(message: Exclude<Message, { type: "turn" | "cancel" | "permission_answer" }>): Promise<void> {
  if (message.type === "usage") return readUsage(message.readId)
  if (message.type === "profile") return readProfile(message.readId)
  if (message.type === "models") return readModels(message.readId)
  const { context, ready, usage } = await startAgent()
  if (message.type === "initialize") {
    send({ type: "ready", agentInfo: ready.agentInfo ?? null, authMethods: ready.authMethods ?? [] })
  } else if (message.type === "login") {
    const response = await context.request(acp.methods.agent.authenticate, { methodId: message.methodId })
    send({
      type: "logged_in",
      tier: accountTier(response?._meta),
      account: accountIdentity(response?._meta) ?? observedAccount
    })
  } else {
    await context.request(acp.methods.agent.logout, {})
    await usage.clear()
    observedAccount = null
    send({ type: "logged_out" })
  }
}

const lines = createInterface({ input: process.stdin })
let accountQueue = Promise.resolve()
lines.on("line", (line) => {
  try {
    const message = JSON.parse(line) as Message
    if (message.type === "turn") void runTurn(message)
    else if (message.type === "cancel") turns.get(message.requestId)?.abort.abort()
    else if (message.type === "permission_answer") {
      // Answered by permissionId: two dialogs from one turn must not resolve each other.
      permissions.get(message.permissionId)?.resolve(message.optionId)
    } else if (
      message.type === "initialize" ||
      message.type === "login" ||
      message.type === "logout" ||
      message.type === "usage" ||
      message.type === "profile" ||
      message.type === "models"
    ) {
      accountQueue = accountQueue.then(() => account(message)).catch((error: unknown) => reportError(error))
    }
  } catch (error) {
    reportError(error)
  }
})

function stop(): void {
  const agent = starting
  child?.kill()
  void Promise.resolve(agent)
    .then((ready) => ready?.usage.clear())
    .catch(() => {})
    .finally(() => process.exit(0))
}

lines.on("close", stop)
process.on("SIGTERM", stop)
