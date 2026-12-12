/**
 * Local fixes that must survive the Claude-enabled adapter bundle.
 *
 * The pinned vendor bundle is the only staged adapter: it contains the adapter-owned Claude
 * subscription flow and all locally maintained fixes. These patches fail closed if an upstream
 * update moves an anchor, so a release can never silently stage an unpatched ACP bundle.
 */
export function patchVendorAdapter(source: string): string {
  const replace = (before: string, after: string) => {
    if (source.split(before).length !== 2) throw new Error("Vendor adapter patch anchor changed or duplicated")
    source = source.replace(before, after)
  }

  replace(
    '  "_codex/session_retry"\n];',
    '  "_codex/session_retry",\n  "_codex/session_rename",\n  "_codex/session_retract"\n];'
  )

  // ACP 0.7.105 projects history as empty message primers plus content chunks. The pinned
  // desktop export helper only consumes complete message updates. Join them on export, before
  // the page-size check, without changing the frames used by browse or live replay.
  replace(
    `async function readSessionHistoryItems(codex, render, params, signal) {
  const { read, pageAt } = await itemPageReader(codex, render, params, signal);
  return read.fitting(params.limit ?? 50, pageAt);
}`,
    `function archiveHistoryUpdates(updates) {
  const messages = new Map;
  const archive = [];
  for (const update of updates) {
    const type = update.sessionUpdate;
    if (type !== "user_message" && type !== "agent_message" && type !== "user_message_chunk" && type !== "agent_message_chunk") {
      archive.push(update);
      continue;
    }
    const chunk = type.endsWith("_chunk");
    const kind = chunk ? type.slice(0, -6) : type;
    const key = JSON.stringify([kind, update.messageId]);
    let message = messages.get(key);
    if (message === undefined) {
      message = { ...update, sessionUpdate: kind, content: [] };
      messages.set(key, message);
      archive.push(message);
    }
    if (chunk && update.content != null)
      message.content.push(update.content);
    else if (!chunk && Array.isArray(update.content))
      message.content = update.content.slice();
  }
  return archive;
}
async function readSessionHistoryItems(codex, render, params, signal) {
  const { read, pageAt } = await itemPageReader(codex, render, params, signal);
  return read.fitting(params.limit ?? 50, read.mode !== "export" ? pageAt : async (limit) => {
    const page = await pageAt(limit);
    return { ...page, items: page.items.map((item) => ({ ...item, updates: archiveHistoryUpdates(item.updates) })) };
  });
}`
  )

  // The ALWith transcript already turns asynchronous question metadata into inline answer cards.
  // Do not enqueue another ACP form for the same question. Blocking user-input forms still use
  // CodexElicitationHandler and are not affected by this desktop-specific compatibility patch.
  replace(
    `        if (threadId === this.sessionId && item.type === "agentMessage" && item.delivery === "async" && (item.questions?.length ?? 0) > 0) {
          this.ask(item);
        }`,
    `        // ALWith presents this question via the agent message, not a duplicate form.`
  )
  // The inline card correlates replayed answers by questionItemId on a user message, while the
  // upstream adapter represents answers to its own forms as tool results. Preserve the existing
  // desktop shape and never show the transport envelope as a user message.
  replace(
    `  replayedUserMessageUpdates(item, capabilities) {
    const answer = this.protocolVersion === 2 ? asyncQuestionReplyHistory(item) : null;
    return answer === null ? this.createUserMessageUpdates(item) : [new AcpToolCallRenderer(capabilities).render(answer)];
  }`,
    `  replayedUserMessageUpdates(item, capabilities) {
    const answer = this.protocolVersion === 2 ? asyncQuestionReplyHistory(item) : null;
    if (answer === null) return this.createUserMessageUpdates(item);
    const replies = answer.opaqueResult;
    return [createUserMessageChunk({
      type: "text",
      text: displayReplies(replies),
      _meta: { codex: { questionReplyParts: replies.map(({ questionItemId, question, answer }) => ({ questionItemId, question, text: answer })) } }
    }, item.clientId ?? item.id)];
  }`
  )

  // The 0.7.103 vendor handles `_codex/session_rename`, but omitted the legacy capability flag
  // consumed by the desktop's session chrome. That made a working rename route look unavailable:
  // the header pencil was disabled and the session-card action was not rendered at all.
  replace(
    '            account: true,\n            rateLimitReset: true,',
    '            account: true,\n            rename: true,\n            rateLimitReset: true,'
  )

  replace(
    "  async alwithRequest(method, params, signal, requestId) {",
    `  async retractSession(params) {
    const id = params.sessionId;
    const turnId = params.turnId;
    if (typeof id !== "string" || !id || typeof turnId !== "string" || !turnId)
      throw RequestError.invalidParams(undefined, "Expected sessionId and turnId");
    const session = this.getSessionState(id);
    const ready = () => this.sessions.get(id) === session && !this.sessionIsClosing(id) && !this.activePrompts.has(id) && !this.isSessionBusy(id);
    if (!ready()) throw RequestError.invalidRequest(undefined, "Session is busy");
    const server = this.codexAcpClient.appServerClient;
    const turns = await server.threadTurnsList({ threadId: id, limit: 200, sortDirection: "desc", itemsView: "summary" });
    if (!ready() || !turns.data.some((turn) => turn.id === turnId))
      throw RequestError.invalidRequest(undefined, "The selected turn is no longer available");
    let cursor = null;
    let users = 0;
    const seen = new Set();
    do {
      const page = await server.threadItemsList({ threadId: id, turnId, cursor, limit: 100, sortDirection: "asc" });
      users += page.data.filter((entry) => entry.item.type === "userMessage").length;
      if (!ready()) throw RequestError.invalidRequest(undefined, "Session is busy");
      cursor = page.nextCursor;
      if (cursor !== null && seen.has(cursor)) throw RequestError.invalidRequest(undefined, "History cursor repeated");
      seen.add(cursor);
    } while (cursor !== null);
    if (users < 1 || !ready()) throw RequestError.invalidRequest(undefined, "The message is no longer retractable");
    const current = await server.threadTurnsList({ threadId: id, limit: 200, sortDirection: "desc", itemsView: "summary" });
    if (!ready() || !current.data.some((turn) => turn.id === turnId))
      throw RequestError.invalidRequest(undefined, "The selected turn changed");
    await server.sendRequest({ method: "thread/revert", params: { threadId: id, beforeTurnId: turnId } });
    return { retracted: true, turnId };
  }
  async alwithRequest(method, params, signal, requestId) {`
  )

  replace(
    '    if (method === "_codex/session_retry") {',
    `    if (method === "_codex/session_rename") {
      const id = params["sessionId"];
      const name = params["name"];
      if (typeof id !== "string" || !id || typeof name !== "string" || !name.trim())
        throw RequestError.invalidParams(undefined, "Expected sessionId and name");
      await this.codexAcpClient.renameSession(id, name.trim());
      return { title: name.trim() };
    }
    if (method === "_codex/session_retract") return this.runWithProcessCheck(() => this.retractSession(params));
    if (method === "_codex/session_retry") {`
  )

  replace(
    '    const target = CATALOG_METHODS[method];\n    if (!target)\n      throw RequestError.methodNotFound(method);\n    const response = await this.codex.request(target, method === "_codex/account_read" ? { refreshToken: false } : params);',
    `    const target = CATALOG_METHODS[method];
    if (!target)
      throw RequestError.methodNotFound(method);
    let response = await this.codex.request(target, method === "_codex/account_read" ? { refreshToken: false } : params);
    if (method === "_codex/plugin_list" && response !== null && typeof response === "object" && Array.isArray(response.marketplaces)) {
      const includeRemote = params !== null && typeof params === "object" && params.includeRemote === true;
      const compact = (plugin) => ({
        id: plugin.id,
        remotePluginId: plugin.remotePluginId ?? null,
        name: plugin.name,
        installed: plugin.installed === true,
        enabled: plugin.enabled === true,
        installPolicy: plugin.installPolicy,
        availability: plugin.availability,
        interface: plugin.interface === null || plugin.interface === undefined
          ? null
          : {
              displayName: plugin.interface.displayName ?? null,
              shortDescription: plugin.interface.shortDescription ?? null,
              developerName: plugin.interface.developerName ?? null
            }
      });
      const kept = [];
      let skipped = 0;
      let skippedName = null;
      for (const marketplace of response.marketplaces) {
        if (marketplace.path === null) {
          if (!includeRemote) {
            skipped += 1;
            skippedName = skippedName ?? marketplace.name;
            continue;
          }
          kept.push({ ...marketplace, plugins: (marketplace.plugins ?? []).map(compact) });
          continue;
        }
        kept.push(marketplace);
      }
      response = { ...response, marketplaces: kept };
      if (skipped > 0) {
        response.marketplaceLoadErrors = [
          ...(response.marketplaceLoadErrors ?? []),
          { marketplacePath: skippedName ?? "remote", message: "ONLINE_MARKETPLACE_UNLOADED" }
        ];
      }
    }`
  )

  replace(
    "var HISTORY_PAGE_ITEMS = 100;\nvar HISTORY_PAGE_TIMEOUT_MS = 60000;",
    `var HISTORY_PAGE_ITEMS = 100;
var HISTORY_PAGE_TIMEOUT_MS = 60000;
var REPLAY_MAX_ITEMS = 2000;
var REPLAY_MAX_BYTES = 16 * 1024 * 1024;
function replayEntrySize(value) {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce((total, item) => total + replayEntrySize(item), 0);
  if (value !== null && typeof value === "object") return Object.values(value).reduce((total, item) => total + replayEntrySize(item), 0);
  return 0;
}`
  )

  replace(
    "  async* threadItemEntryPages(threadId, options = {}) {\n    const turnId = options.turnId ?? null;",
    `  async* threadItemEntryPages(threadId, options = {}) {
    const maxItems = options.maxItems;
    if (typeof maxItems === "number" && maxItems > 0) {
      let collected = 0;
      let bytes = 0;
      const pageSize = Math.min(HISTORY_PAGE_ITEMS, 25);
      const newestPages = historyPages(threadId, "thread/items/list", (cursor) => this.threadItemsList({
        threadId,
        turnId: options.turnId ?? null,
        cursor,
        limit: pageSize,
        sortDirection: "desc"
      }), (page) => {
        for (const entry of page) {
          collected += 1;
          bytes += replayEntrySize(entry);
          if ((collected >= maxItems || bytes >= REPLAY_MAX_BYTES) && entry.item.type === "userMessage") return true;
          if (collected >= maxItems * 2 || bytes >= REPLAY_MAX_BYTES * 2) return true;
        }
        return false;
      });
      const newest = [];
      for await (const page of newestPages)
        newest.push(...page);
      let selectedEnd = Math.min(maxItems, newest.length);
      let selectedBytes = 0;
      for (let index = 0; index < newest.length; index++) {
        selectedBytes += replayEntrySize(newest[index]);
        if (index > 0 && (index >= maxItems || selectedBytes >= REPLAY_MAX_BYTES) && newest[index].item.type === "userMessage") {
          selectedEnd = index + 1;
          break;
        }
      }
      const selected = newest.slice(0, selectedEnd).reverse();
      if (selected.length > 0)
        yield selected;
      return;
    }
    const turnId = options.turnId ?? null;`
  )

  replace(
    "history = this.codexClient.threadItemEntryPages(response.thread.id, { lastItemCursor: response.rollout.itemsBackwardsCursor });",
    "history = this.codexClient.threadItemEntryPages(response.thread.id, { lastItemCursor: response.rollout.itemsBackwardsCursor, maxItems: REPLAY_MAX_ITEMS });"
  )

  replace(
    "const history = this.codexClient.threadItemEntryPages(metadata.id, { allowUnmaterialized: true, observeLastPage });",
    "const history = this.codexClient.threadItemEntryPages(metadata.id, { allowUnmaterialized: true, observeLastPage, maxItems: REPLAY_MAX_ITEMS });"
  )

  // A gateway thread must not ask the engine's title model (a native GPT) through the gateway:
  // the vendor would receive an unknown model and the account would be charged for a request the
  // user never made. Keep the first user message as the fallback title instead.
  // Codex hides the ChatGPT account from every provider but the built-in `openai`, while this
  // app runs every gateway through one shared provider. The 0.7.39 adapter had a native account
  // fallback for exactly this; the newer bundle dropped it, so GPT login status stayed "signed out" even
  // though `~/.codex/auth.json` was valid. Ask a throwaway `model_provider="openai"` engine for
  // the account and usage, and fall back to reading the local auth file if that engine cannot
  // start. Cache the answer because settings and usage poll it.
  replace(
    "class AppServerClient {\n  signals = new WeakMap;",
    `var NATIVE_SNAPSHOT_TTL_MS = 60000;
var nativeAccountSnapshot;
async function readNativeProviderSnapshot() {
  const cached = nativeAccountSnapshot;
  if (cached !== undefined && Date.now() - cached.at < NATIVE_SNAPSHOT_TTL_MS)
    return cached.value;
  const command = process.env.CODEX_PATH;
  if (!command)
    return null;
  const { spawn } = await import("node:child_process");
  const value = await new Promise((resolve) => {
    let settled = false;
    let child;
    const account = { value: null };
    const finish = (result) => {
      if (settled)
        return;
      settled = true;
      try {
        child?.kill();
      } catch {}
      resolve(result);
    };
    try {
      child = spawn(command, ["-c", 'model_provider="openai"', "app-server"], {
        stdio: ["pipe", "pipe", "ignore"],
        env: process.env
      });
    } catch {
      finish(null);
      return;
    }
    let buffer = "";
    const send = (payload) => {
      try {
        child.stdin.write(JSON.stringify(payload) + "\\n");
      } catch {}
    };
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf("\\n")) !== -1) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.length === 0)
          continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.id === 2) {
          account.value = message.result ?? null;
          send({ jsonrpc: "2.0", id: 3, method: "account/rateLimits/read" });
        }
        if (message.id === 3)
          finish({ account: account.value, rateLimits: message.result ?? null });
      }
    });
    child.on("error", () => finish(null));
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "alwith-auth", version: "0.0.0", title: "auth" } } });
    setTimeout(() => send({ jsonrpc: "2.0", id: 2, method: "account/read", params: { refreshToken: false } }), 500);
    setTimeout(() => finish({ account: account.value, rateLimits: null }), 6000);
  });
  nativeAccountSnapshot = value?.account?.account ? { at: Date.now(), value } : undefined;
  return value;
}
async function readLocalChatGptAccount() {
  try {
    const home = process.env.CODEX_HOME?.trim() || (process.env.HOME ? process.env.HOME + "/.codex" : null);
    if (!home)
      return null;
    const { readFile } = await import("node:fs/promises");
    const json = JSON.parse(await readFile(home + "/auth.json", "utf8"));
    if (json?.auth_mode && json.auth_mode !== "chatgpt")
      return null;
    const tokens = json?.tokens;
    if (!tokens?.access_token)
      return null;
    let claims = {};
    try {
      const part = String(tokens.id_token ?? "").split(".")[1];
      if (part)
        claims = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    } catch {}
    const email = typeof claims.email === "string" ? claims.email : null;
    if (!email)
      return null;
    const planType = claims["https://api.openai.com/auth"]?.chatgpt_plan_type;
    return {
      account: {
        type: "chatgpt",
        email,
        planType: typeof planType === "string" && planType.length > 0 ? planType : "unknown",
        workspaceName: null
      },
      requiresOpenaiAuth: true,
      workspaceRouting: tokens.account_id ? {
        chatgptAccountId: tokens.account_id,
        backendOrigin: "https://chatgpt.com",
        accountRoutingOverride: "NO_CONSTRAINT"
      } : null
    };
  } catch {
    return null;
  }
}
async function withNativeAccountFallback(method, read) {
  const response = await read();
  if (method === "account/read") {
    if (response?.account)
      return response;
    const native = await readNativeProviderSnapshot();
    if (native?.account?.account)
      return native.account;
    return await readLocalChatGptAccount() ?? response;
  }
  if (method === "account/rateLimits/read") {
    const empty = response === null || response === undefined || Object.keys(response).length === 0 || !response.rateLimits;
    if (!empty)
      return response;
    const native = await readNativeProviderSnapshot();
    return native?.rateLimits ?? response;
  }
  return response;
}
class AppServerClient {
  signals = new WeakMap;`
  )

  replace(
    "  request(method, params) {\n    return this.current().connection.sendRequest(method, params);\n  }",
    `  request(method, params) {
    if (method === "account/read" || method === "account/rateLimits/read")
      return withNativeAccountFallback(method, () => this.current().connection.sendRequest(method, params));
    return this.current().connection.sendRequest(method, params);
  }`
  )

  replace(
    "  async getAccount() {\n    return this.codexClient.accountRead({ refreshToken: false });\n  }\n  async getRateLimits() {\n    return this.codexClient.accountRateLimitsRead();\n  }",
    `  async getAccount() {
    const response = await this.codexClient.accountRead({ refreshToken: false });
    if (response?.account)
      return response;
    const native = await readNativeProviderSnapshot();
    if (native?.account?.account)
      return native.account;
    return await readLocalChatGptAccount() ?? response;
  }
  async getRateLimits() {
    const limits = await this.codexClient.accountRateLimitsRead();
    const empty = limits === null || limits === undefined || Object.keys(limits).length === 0;
    if (!empty)
      return limits;
    const native = await readNativeProviderSnapshot();
    return native?.rateLimits ?? limits;
  }`
  )

  // The old shared-router sidebar listed sessions from every provider and source. The newer
  // native `session/list` filters by the current model provider and by a state-db-only view, so
  // chats written under another gateway vanished or the list stalled. Match the old catalog:
  // all providers, every Codex source, and the regular thread list.
  replace(
    "    const preferredProvider = this.getModelProvider();\n    const modelProviders = preferredProvider ? [preferredProvider] : [];",
    "    const modelProviders = [];"
  )
  replace(
    '    const sourceKinds = [\n      "cli",\n      "vscode",\n      "appServer",\n      "unknown"\n    ];',
    '    const sourceKinds = [\n      "cli",\n      "vscode",\n      "exec",\n      "appServer",\n      "unknown"\n    ];'
  )
  replace(
    '      cursor: request.cursor ?? null,\n      sortKey: "recency_at",\n      modelProviders,\n      sourceKinds,\n      useStateDbOnly: true',
    '      cursor: request.cursor ?? null,\n      sortKey: "recency_at",\n      modelProviders,\n      sourceKinds'
  )

  // A native snapshot cached before login/logout would keep the old status for up to a minute.
  // Drop it at both boundaries so the next account read asks the throwaway openai engine again.
  replace(
    "  async authenticate(_params, requestId, signal) {",
    "  async authenticate(_params, requestId, signal) {\n    nativeAccountSnapshot = undefined;"
  )
  replace("  async logout(_params) {", "  async logout(_params) {\n    nativeAccountSnapshot = undefined;")

  // Runtime redacts any known provider id that appears in an outbound config option, replacing
  // the middle of `gateway:<provider>:<model>` with `[REDACTED]`. The UI needs the real selection
  // id, so the adapter publishes an opaque, reversible form. Decode that form again when the
  // reader sends a model selection back; the adapter's routing table only accepts canonical ids.
  replace(
    "function gatewayModelId(connectionId, modelId) {\n  return `gateway:${encodeURIComponent(connectionId)}:${encodeURIComponent(modelId)}`;\n}",
    `function gatewayModelId(connectionId, modelId) {
  return \`gateway:\${encodeURIComponent(connectionId)}:\${encodeURIComponent(modelId)}\`;
}
function encodeGatewayConfigValue(value) {
  if (typeof value !== "string" || !value.startsWith("gateway:"))
    return value;
  const rest = value.slice("gateway:".length);
  const separator = rest.indexOf(":");
  if (separator <= 0)
    return value;
  const gateway = decodeURIComponent(rest.slice(0, separator));
  const model = rest.slice(separator + 1);
  return \`gateway:~\${Buffer.from(gateway, "utf8").toString("base64url")}~\${model}\`;
}
function decodeGatewayConfigValue(value) {
  if (typeof value !== "string")
    return value;
  const match = /^gateway:~([A-Za-z0-9_-]+)~(.+)$/.exec(value);
  if (!match)
    return value;
  try {
    const gateway = Buffer.from(match[1], "base64url").toString("utf8");
    return gateway === "" ? value : \`gateway:\${encodeURIComponent(gateway)}:\${match[2]}\`;
  } catch {
    return value;
  }
}
function encodeModelConfigOption(option) {
  const encodeChoice = (choice) => ({ ...choice, value: encodeGatewayConfigValue(choice.value) });
  const choices = Array.isArray(option.options) ? option.options : [];
  const grouped = choices.length > 0 && choices[0] !== null && typeof choices[0] === "object" && Object.hasOwn(choices[0], "group");
  const result = {
    ...option,
    currentValue: encodeGatewayConfigValue(option.currentValue),
    options: grouped
      ? choices.map((group) => ({ ...group, options: (group.options ?? []).map(encodeChoice) }))
      : choices.map(encodeChoice)
  };
  const air = result._meta?.jetbrains?.air;
  if (air !== undefined && typeof air.recommendedValue === "string")
    air.recommendedValue = encodeGatewayConfigValue(air.recommendedValue);
  return result;
}`
  )

  replace(
    '  return {\n    id: MODEL_CONFIG_ID,\n    name: "Model",\n    description: "Model Codex uses for the session",\n    category: "model",\n    type: "select",\n    currentValue: currentBaseModelId,\n    options: groups.length === 0 ? options : [',
    `  return encodeModelConfigOption({
    id: MODEL_CONFIG_ID,
    name: "Model",
    description: "Model Codex uses for the session",
    category: "model",
    type: "select",
    currentValue: currentBaseModelId,
    options: groups.length === 0 ? options : [`
  )

  replace(
    "    ...recommendation ? { _meta: withAirMeta(undefined, AIR_RECOMMENDED_CONFIG_VALUE_KEY, recommendation) } : {}\n  };\n}\nfunction createReasoningEffortConfigOption",
    "    ...recommendation ? { _meta: withAirMeta(undefined, AIR_RECOMMENDED_CONFIG_VALUE_KEY, recommendation) } : {}\n  });\n}\nfunction createReasoningEffortConfigOption"
  )

  replace(
    "  async publishTitleForUserMessage(sessionState, prompt) {\n    if (isAsyncQuestionReplyPrompt(prompt))",
    `  async publishTitleForUserMessage(sessionState, prompt) {
    if (this.codexAcpClient.providerCatalog.hasGateway(sessionState.authProvider)) {
      sessionState.titleGen?.markExistingTitle();
      return;
    }
    if (isAsyncQuestionReplyPrompt(prompt))`
  )

  // A welcome/new-task draft has no session config yet. The UI carries its selected model in
  // `_meta.alwith.model` when it creates that first thread, but the vendor adapter only looked
  // at `configOptions`, silently starting every fresh chat on the configured default instead.
  // Keep an explicit config option authoritative, and route the model hint through the exact
  // same validated catalog path as a later picker change.
  replace(
    "  async sessionRoute(request) {\n    const requested = request.configOptions?.find((entry) => entry.configId === MODEL_CONFIG_ID)?.value;",
    `  async sessionRoute(request) {
    const hinted = request._meta?.alwith?.model;
    const requested = request.configOptions?.find((entry) => entry.configId === MODEL_CONFIG_ID)?.value ?? (typeof hinted === "string" ? hinted : undefined);`
  )

  // For an explicit picker selection, the target gateway is authoritative. The stock adapter
  // preferred the persisted thread provider even when it was `openai`, so a ChatGPT-created
  // thread could display a selected Gemini model while the next turn still authenticated against
  // ChatGPT. Only an ordinary reopen (no requested selection) is allowed to keep the historical
  // provider binding.
  const runtimeRouting = source.includes("runtimeIdForGateway")
  if (!runtimeRouting && !source.includes('const modelProvider = typeof selection === "string"')) {
    replace(
      "        modelProvider: persisted?.modelProvider ?? gatewayId ?? await this.getResumeModelProvider()",
      `        modelProvider: typeof selection === "string"
          ? gatewayId ?? await this.getResumeModelProvider()
          : persisted?.modelProvider ?? gatewayId ?? await this.getResumeModelProvider()`
    )
  }

  // A same-provider model switch used to only update the adapter's local config. The Codex
  // thread keeps the model selected when it was resumed, so GPT→GPT and Antigravity→Antigravity
  // appeared to switch in the picker but prompts still ran on the old model. Force the existing
  // safe rebind path whenever the requested model changes; it waits for idle and verifies the
  // resumed thread before publishing the config update.
  // 0.7.103 owns the same-provider model switch through `thread/settings/update` already, but the
  // prompt still has to carry the newly selected routed model. Keep one implementation that reads
  // the runtime id the same way in both bundles.
  replace(
    "    if (params.configId === MODEL_CONFIG_ID) {\n      const value = this.stringConfigValue(params);\n      if (sessionState.availableModels.some((model) => model.id === value))\n        await this.rebindSessionProvider(sessionState, value);\n    }",
    `    if (params.configId === MODEL_CONFIG_ID) {
      const value = this.stringConfigValue(params);
      if (sessionState.availableModels.some((model) => model.id === value)) {
        const catalog = this.codexAcpClient.providerCatalog;
        const target = typeof catalog.runtimeIdFor === "function" ? catalog.runtimeIdFor(value) : null;
        const current = typeof catalog.hasRuntime === "function" && catalog.hasRuntime(sessionState.authProvider)
          ? sessionState.authProvider
          : typeof catalog.hasGateway === "function" && catalog.hasGateway(sessionState.authProvider)
            ? catalog.runtimeIdForGateway(sessionState.authProvider)
            : sessionState.authProvider;
        if (target !== null && target === current) {
          // Every gateway shares one runtime provider. Rebinding that runtime would unload and
          // resume the thread, and a refused resume closes the chat ("会话已终止"). Persist the
          // model on the thread instead; the next turn already carries it.
          if (typeof this.codexAcpClient.appServerClient.threadSettingsUpdate === "function") {
            try {
              await this.codexAcpClient.appServerClient.threadSettingsUpdate({
                threadId: sessionState.sessionId,
                model: value
              });
            } catch { /* the per-turn model selection still applies */ }
          }
        } else if (target !== null) {
          await this.rebindSessionProvider(sessionState, value, true);
        } else {
          await this.rebindSessionProvider(sessionState, value);
        }
      }
    }`
  )

  return source
}
