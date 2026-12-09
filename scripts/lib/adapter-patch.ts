/** Stage-time fixes for the pinned adapter bundle; fail closed if its implementation changes. */
export function patchAdapter(source: string): string {
  const replace = (before: string, after: string) => {
    if (source.split(before).length !== 2) throw new Error("Adapter patch anchor changed or duplicated")
    source = source.replace(before, after)
  }
  replace('  "_codex/session_retry",', '  "_codex/session_retry",\n  "_codex/session_retract",')
  replace(
    '          for (const block of request.prompt) {\n            await session.update(createUserMessageChunk(block, messageId));\n          }',
    '          for (const block of request.prompt) {\n            await session.update(createUserMessageChunk(block, messageId, startedTurn ? { codex: { turnId: startedTurn.turnId } } : undefined));\n          }'
  )
  replace(
    '  async alwithRequest(method, params, signal) {',
    `  async retractSession(params) {
    const id = params.sessionId;
    const turnId = params.turnId;
    if (typeof id !== "string" || !id || typeof turnId !== "string" || !turnId)
      throw RequestError.invalidParams(undefined, "Expected sessionId and turnId");
    this.assertSessionWritable(id);
    const session = this.getSessionState(id);
    const ready = () => this.sessions.get(id) === session && !this.sessionIsClosing(id) && !this.activePrompts.has(id) && !this.isSessionBusy(id) && !session.modelUpdate;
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
    this.alwith.predictions.cancel(id);
    await server.sendRequest({ method: "thread/revert", params: { threadId: id, beforeTurnId: turnId } });
    return { retracted: true, turnId };
  }
  async alwithRequest(method, params, signal) {`
  )
  replace(
    '    if (method === "_codex/session_retry") {',
    '    if (method === "_codex/session_retract") return this.runWithProcessCheck(() => this.retractSession(params));\n    if (method === "_codex/session_retry") {'
  )
  // A remote marketplace catalog (openai-curated-remote) is ~13.7k plugins and ~37 MB of JSON in a
  // single ACP frame. That frame cannot cross codex → adapter → Runtime → IPC without stalling or
  // dropping the connection, which surfaced as "the engine exits as soon as the OpenAI marketplace
  // is connected". Serve a compact index instead: dropped by default, and when the page asks for it
  // (`includeRemote`), trimmed to the fields the list and search actually read (2026-11-18).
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
  // A paginated replay used to read every item from the first turn before sending anything to
  // the UI. A large thread therefore built a second full copy in the adapter and a third copy in
  // the webview. Read the newest bounded window instead; the Codex thread itself remains intact
  // and the active session still has its complete remote context.
  replace(
    'var HISTORY_PAGE_ITEMS = 100;\nvar HISTORY_PAGE_TIMEOUT_MS = 60000;',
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
    '    const pages = historyPages(threadId, "thread/items/list", (cursor) => this.threadItemsList({\n      threadId,\n      turnId,\n      cursor,\n      limit: HISTORY_PAGE_ITEMS,\n      sortDirection: "asc"\n    }), (page) => page.some((entry) => entry.item.id === lastItemId));',
    `    const maxItems = options.maxItems;
    if (typeof maxItems === "number" && maxItems > 0) {
      let collected = 0;
      let bytes = 0;
      const pageSize = Math.min(HISTORY_PAGE_ITEMS, 25);
      const newestPages = historyPages(threadId, "thread/items/list", (cursor) => this.threadItemsList({
        threadId,
        turnId,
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
    const pages = historyPages(threadId, "thread/items/list", (cursor) => this.threadItemsList({
      threadId,
      turnId,
      cursor,
      limit: HISTORY_PAGE_ITEMS,
      sortDirection: "asc"
    }), (page) => page.some((entry) => entry.item.id === lastItemId));`
  )
  replace(
    'history = this.codexClient.threadItemEntryPages(response.thread.id, { lastItemCursor: response.itemsBackwardsCursor });',
    'history = this.codexClient.threadItemEntryPages(response.thread.id, { lastItemCursor: response.itemsBackwardsCursor, maxItems: REPLAY_MAX_ITEMS });'
  )
  replace(
    '        sessionState.titleGen.onTurnCompleted(promptText);',
    `        const catalog = promptClient.providerCatalog;
        if (modelId.model.startsWith("gateway:") || catalog.gatewayIdFor(modelId.model) !== null || catalog.gatewayForRoutedSlug(modelId.model) !== null || catalog.hasGateway(sessionState.authProvider))
          sessionState.titleGen.markExistingTitle();
        else
          sessionState.titleGen.onTurnCompleted(promptText);`
  )
  replace(
    '!this.providerCatalog?.hasGateway?.(provider)',
    '!this.codexAcpClient.providerCatalog.hasGateway(provider) && !this.codexAcpClient.providerCatalog.hasRuntime(provider)'
  )
  replace(
    'model_providers: { ...existing, [gateway.runtimeId ?? gateway.id]: entry }',
    `model_providers: { ...existing, [gateway.runtimeId ?? gateway.id]: entry, [gateway.id]: this.routesThroughPeer(gateway) ? { name: gateway.name, base_url: gateway.baseUrl, wire_api: entry.wire_api, ...(entry.experimental_bearer_token === undefined ? {} : { experimental_bearer_token: entry.experimental_bearer_token }) } : entry }`
  )
  replace(
    '    if (gateway.bearerToken !== null)\n      entry["experimental_bearer_token"] = gateway.bearerToken;',
    `    const routerToken = gateway.runtimeId === "alwith" ? process.env.ALWITH_U_ROUTER_TOKEN : undefined;
    if (gateway.bearerToken !== null)
      entry["experimental_bearer_token"] = gateway.bearerToken;
    else if (routerToken)
      entry["experimental_bearer_token"] = routerToken;`
  )
  replace(
    `  gatewayForModelSlug(slug) {
    if (typeof slug !== "string" || slug.length === 0)
      return null;
    for (const gateway of this.gateways.values()) {
      if (gateway.models.some((model) => model.id === slug))
        return gateway.id;
    }
    return null;
  }`,
    `  gatewayForModelSlug(slug) {
    if (typeof slug !== "string" || slug.length === 0)
      return null;
    for (const gateway of this.gateways.values()) {
      if (gateway.models.some((model) => model.id === slug))
        return gateway.id;
    }
    return null;
  }
  // A bare model from a shared-router thread can only be recovered when exactly one configured
  // gateway owns it. Never let catalog insertion order choose a vendor for an ambiguous slug.
  gatewayForUnambiguousModelSlug(slug) {
    if (typeof slug !== "string" || slug.length === 0)
      return null;
    let match = null;
    for (const gateway of this.gateways.values()) {
      if (!gateway.models.some((model) => model.id === slug))
        continue;
      if (match !== null && match !== gateway.id)
        return null;
      match = gateway.id;
    }
    return match;
  }`
  )
  replace(
    '      const gatewayId = this.providerCatalog.gatewayIdFor(selection) ?? this.providerCatalog.gatewayForModelSlug(model);',
    `      const catalog = this.providerCatalog;
      const gatewayId = catalog.gatewayIdFor(selection) ?? catalog.gatewayForRoutedSlug(model);
      if (gatewayId === null && (!catalog.active || catalog.mode === "catalog")) {
        if (selection.startsWith("gateway:")) throw RequestError.invalidParams(undefined, "Selected gateway model is unavailable");
        if (!request.sessionId) return { model, gatewayId: null, modelProvider: this.getModelProvider() };
        const { thread } = await this.codexClient.threadRead({ threadId: request.sessionId });
        const provider = thread.modelProvider;
        return {
          model,
          gatewayId: null,
          modelProvider:
            provider !== undefined && catalog.hasGateway(provider)
              ? catalog.nativeModelProvider()
              : provider ?? this.getModelProvider()
        };
      }`
  )
  replace(
    '      if (this.providerCatalog.hasRuntime(thread.modelProvider)) {\n        return {\n          gatewayId: thread.modelProvider,',
    `      if (!this.providerCatalog.hasGateway(thread.modelProvider) && (thread.modelProvider === "alwith" || thread.modelProvider === this.providerCatalog.nativeModelProvider() || this.providerCatalog.hasRuntime(thread.modelProvider))) {
        const routedGateway = this.providerCatalog.gatewayForRoutedSlug(thread.model);
        // Before 1.8.8, some shared-router threads persisted only the bare vendor model id
        // (for example "deepseek-flash"). Replaying that through ChatGPT makes it look native
        // and the backend rejects it. Recover only an unambiguous configured gateway; a duplicate
        // name deliberately remains unresolved rather than silently changing the vendor.
        // Bare-name recovery belongs to the shared router. A native thread can legitimately have
        // the same slug configured in a third-party gateway; moving it there would replay native
        // history through the wrong vendor.
        const sharedRouterThread = thread.modelProvider === "alwith" || this.providerCatalog.hasRuntime(thread.modelProvider);
        const recoveredGateway = routedGateway ?? (sharedRouterThread ? this.providerCatalog.gatewayForUnambiguousModelSlug(thread.model) : null);
        // thread/model/read stores shared-router selections as gateway/model. Keep that
        // routed name on resume; returning only the runtime (alwith) makes Codex choose its
        // default model and was why Gemini worked only after creating a fresh chat.
        const recoveredModel = recoveredGateway === null
          ? null
          : routedGateway !== null
            ? thread.model
            : this.providerCatalog.upstreamModel(this.providerCatalog.selectionId(thread.model, recoveredGateway));
        return {
          gatewayId: recoveredGateway,
          ...(recoveredModel !== null ? { model: recoveredModel } : {}),`
  )
  replace(
    `      const recovered =
        this.providerCatalog.gatewayForModelSlug(thread.model) ??
        this.providerCatalog.gatewayForRoutedSlug(thread.model);`,
    `      if (thread.modelProvider) {
        // Legacy vendor-pinned threads record the old vendor id (qwen, custom, or an ephemeral
        // custom-* id). Recover the live gateway from the routed model instead of handing Codex a
        // provider name that no longer exists. Only these known historical ids may match a bare
        // model slug; an arbitrary removed provider must never be silently sold as another vendor.
        // This is the switching-chats internal-error regression (2026-12-01).
        const legacyProvider = typeof thread.modelProvider === "string" && (thread.modelProvider === "qwen" || thread.modelProvider === "custom" || thread.modelProvider.startsWith("custom-"));
        const legacyGateway = this.providerCatalog.gatewayForRoutedSlug(thread.model) ?? (legacyProvider ? this.providerCatalog.gatewayForModelSlug(thread.model) : null);
        if (legacyGateway !== null) {
          const routedModel = this.providerCatalog.gatewayForRoutedSlug(thread.model) !== null
            ? thread.model
            : this.providerCatalog.upstreamModel(this.providerCatalog.selectionId(thread.model, legacyGateway));
          return {
            gatewayId: legacyGateway,
            model: routedModel,
            modelProvider: this.providerCatalog.runtimeIdForGateway(legacyGateway) ?? legacyGateway
          };
        }
        return { gatewayId: null, modelProvider: thread.modelProvider };
      }
      const recovered = this.providerCatalog.gatewayForRoutedSlug(thread.model);
      if (recovered === null && this.providerCatalog.gatewayForModelSlug(thread.model) !== null)
        throw RequestError.invalidRequest(undefined, "Cannot determine the original provider for this chat");`
  )
  replace(
    '          gatewayId: recovered,\n          modelProvider: recovered',
    '          gatewayId: recovered,\n          model: thread.model,\n          modelProvider: this.providerCatalog.runtimeIdForGateway(recovered) ?? recovered'
  )
  replace(
    '      if (this.providerCatalog.hasGateway(thread.modelProvider)) {\n        return {\n          gatewayId: thread.modelProvider,',
    '      if (this.providerCatalog.hasGateway(thread.modelProvider)) {\n        return {\n          model: this.providerCatalog.upstreamModel(this.providerCatalog.selectionId(thread.model, this.providerCatalog.gatewayForRoutedSlug(thread.model) === thread.modelProvider ? this.providerCatalog.runtimeIdForGateway(thread.modelProvider) : thread.modelProvider)),\n          gatewayId: thread.modelProvider,'
  )
  replace(
    '          gatewayId: thread.modelProvider,\n          modelProvider: thread.modelProvider',
    '          gatewayId: thread.modelProvider,\n          modelProvider: this.providerCatalog.runtimeIdForGateway(thread.modelProvider) ?? thread.modelProvider'
  )
  replace(
    '      const resume = (selection) => client.resumeSession({',
    `      const matchesSelection = (metadata, selection, provider, routing) => metadata.modelProvider === provider && typeof metadata.currentModelId === "string" &&
        routing.upstreamModel(ModelId.fromString(metadata.currentModelId).model) === routing.upstreamModel(selection);
      const resume = (selection) => client.resumeSession({`
  )
  replace(
    '      state.appServerStartupArgs = [...base, "-c", `model_provider=${JSON.stringify(provider)}`];',
    `      // Old threads retain their logical provider id. Define a process-only alias to the
      // existing local router, never a vendor endpoint or bearer token in startup arguments.
      const catalog = this.codexAcpClient.providerCatalog;
      const gateway = catalog.gateway(provider);
      if (gateway && catalog.routesThroughPeer(gateway)) {
        const endpoint = new URL(gateway.baseUrl);
        if (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
          throw new Error("Legacy provider resume requires the local router");
        base.push("-c", \`model_providers.\${provider}=\${toToml({ name: gateway.name, base_url: gateway.baseUrl, wire_api: "responses" })}\`);
      }
      const previousArgs = state.appServerStartupArgs;
      const previousProvider = state.modelProvider;
      state.appServerStartupArgs = [...base, "-c", \`model_provider=\${JSON.stringify(provider)}\`];`
  )
  replace('      const previousArgs = state.appServerStartupArgs;\n      const replacement = await this.restartCodexClient();', '      const replacement = await this.restartCodexClient();')
  replace('        state.appServerStartupArgs = previousArgs;\n        this.recovery.completeReplacement(replacement);', '        state.appServerStartupArgs = previousArgs;\n        state.modelProvider = previousProvider;\n        this.recovery.completeReplacement(replacement);')
  replace(
    '        if (replacement !== null && replacement !== this)\n          return await replacement.resumeThread(params, allowReadOnly, false);',
    `        if (replacement !== null && replacement !== this) {
          const catalog = replacement.providerCatalog;
          const gateway = catalog.gateway(resolution.provider);
          if (gateway && catalog.routesThroughPeer(gateway)) {
            // Resume overrides must use the same provider as the old rollout, with a model
            // qualified for the shared router. Never infer another vendor from a bare slug.
            const { thread } = await replacement.codexClient.threadRead({ threadId: params.threadId });
            const selection = catalog.selectionId(thread.model, catalog.gatewayForRoutedSlug(thread.model) === gateway.id ? gateway.runtimeId : gateway.id);
            const model = catalog.upstreamModel(selection);
            if (!catalog.isGatewayModel(selection)) throw new Error("Legacy session model is unavailable");
            params = { ...params, modelProvider: resolution.provider, model,
              config: { ...params.config, ...catalog.threadConfig(gateway.id),
                model_providers: { ...params.config?.model_providers,
                  ...catalog.threadConfig(gateway.id).model_providers } } };
          }
          return await replacement.resumeThread(params, allowReadOnly, false);
        }`
  )
  replace(
    `    const gatewayOf = (id) => {
      const gatewayId =
        catalog.gatewayIdFor(id) ??
        catalog.gatewayForModelSlug(typeof id === "string" && id.startsWith("gateway:") ? safeUpstreamModel(id) : id) ??
        catalog.gatewayForRoutedSlug(typeof id === "string" ? id : "");
      return gatewayId === null ? null : (catalog.runtimeIdForGateway(gatewayId) ?? gatewayId);
    };
    const target = gatewayOf(model);
    // Gateways that share a runtime id are indistinguishable to Codex, so the model can change
    // without touching the thread. The session's real provider is the authority: a thread written
    // before the router existed still carries its own vendor name and cannot be moved.
    const current = session.authProvider ?? gatewayOf(ModelId.fromString(session.currentModelId).model);`,
    `    // Keep logical identity separate from Codex's shared runtime provider. A different
    // gateway still needs resume overrides (including its thread config) on the same thread.
    const gatewayOf = (id) => catalog.gatewayIdFor(id) ?? catalog.gatewayForRoutedSlug(safeUpstreamModel(id));
    const runtimeOf = (gatewayId) => gatewayId === null ? null : (catalog.runtimeIdForGateway(gatewayId) ?? gatewayId);
    const targetGateway = gatewayOf(model);
    if (targetGateway === null && model.startsWith("gateway:")) throw RequestError.invalidParams(undefined, "Selected gateway model is unavailable");
    const currentModel = ModelId.fromString(session.currentModelId).model;
    const currentGateway = gatewayOf(currentModel);
    const nativeRuntime = session.authProvider === "alwith" ? "alwith" : catalog.nativeModelProvider();
    const target = runtimeOf(targetGateway) ?? nativeRuntime;
    // Normalize a recorded gateway id to its shared runtime. Legacy unknown providers stay opaque
    // and therefore still require the guarded resume path rather than being silently reassigned.
    const recordedProvider = session.authProvider;
    const current =
      recordedProvider !== null && recordedProvider !== undefined && catalog.hasGateway(recordedProvider)
        ? runtimeOf(recordedProvider)
        : recordedProvider ?? runtimeOf(currentGateway);`
  )
  replace(
    `    if (!force && current !== null && current !== target && catalog.hasGateway(current)) {
      throw RequestError.invalidRequest(
        undefined,
        \`This chat is pinned to the "\${current}" provider; start a new chat to switch vendors\`
      );
    }
`,
    ""
  )
  replace(
    `    // \`null\` means "no gateway" (a plain model). Two nulls used to compare equal and skip the
    // rebind entirely, which left the thread on its old gateway while the picker already showed
    // the new plain model -- the request then hit that gateway and was rejected as an unsupported
    // model name. Only matching non-null gateways genuinely need no work.
    if (!force && target === current && target !== null)
      return;`,
    `    const gatewayRouting = (id) => {
      const gateway = catalog.gateway(id);
      if (gateway === null) return null;
      return JSON.stringify({ runtimeId: gateway.runtimeId, baseUrl: gateway.baseUrl });
    };
    const sameGatewayConfig = targetGateway !== null && currentGateway !== null && gatewayRouting(targetGateway) === gatewayRouting(currentGateway);
    const sameRuntime = target !== null && target === current;
    const sessionBusy = () => this.isSessionBusy(session.sessionId) || this.activePrompts.has(session.sessionId);`
  )
  replace(
    `    if (this.isSessionBusy(session.sessionId) || this.activePrompts.has(session.sessionId)) {
      throw RequestError.invalidRequest(undefined, "Wait for the current turn before changing its provider");
    }
    const reservation =`,
    `    if (!force && sameRuntime && targetGateway === null && currentGateway === null) {
      if (sessionBusy()) {
        throw RequestError.invalidRequest(undefined, "Wait for the current turn before changing its provider");
      }
      return;
    }
    if (!force && sameRuntime && targetGateway !== null && currentGateway !== null && sameGatewayConfig) {
      if (currentModel !== model && typeof this.codexAcpClient.appServerClient.threadSettingsUpdate === "function") {
        try {
          await this.codexAcpClient.appServerClient.threadSettingsUpdate({
            threadId: session.sessionId,
            model: catalog.upstreamModel(model)
          });
        } catch { /* the per-turn model selection still applies */ }
      }
      return;
    }
    if (sessionBusy()) {
      // Routed providers share the local alwith runtime. Codex accepts a thread settings update
      // while the current turn is still streaming, so use it to stage the selected route for the
      // next turn instead of rejecting a perfectly valid cross-vendor pick.
      if (!force && sameRuntime && currentModel !== model && typeof this.codexAcpClient.appServerClient.threadSettingsUpdate === "function") {
        await this.codexAcpClient.appServerClient.threadSettingsUpdate({
          threadId: session.sessionId,
          model: catalog.upstreamModel(model)
        });
        return;
      }
      throw RequestError.invalidRequest(undefined, "Wait for the current turn before changing its provider");
    }
    const reservation =`
  )
  replace(
    `        if (target !== null && metadata.modelProvider !== target) {
          for (let attempt = 0; attempt < 3 && metadata.modelProvider !== target; attempt++) {
            await Promise.allSettled([...this.activePrompts.values()].map((prompt) => (prompt?.completion instanceof Promise ? prompt.completion.catch(() => {}) : Promise.resolve())));`,
    `        // A shared runtime can retain its old logical model in resume metadata even after
        // thread/settings/update accepted the new routed model. The update is the authoritative
        // in-place switch for that runtime; keep resume for its per-gateway thread config, but do
        // not turn a stale metadata echo into a false cross-vendor failure.
        let settingsModelApplied = false;
        if (sameRuntime && currentModel !== model && typeof client.appServerClient.threadSettingsUpdate === "function") {
          try {
            await client.appServerClient.threadSettingsUpdate({
              threadId: session.sessionId,
              model: catalog.upstreamModel(model)
            });
            settingsModelApplied = true;
          } catch { /* resume remains the fallback when this rollout lacks the settings update */ }
        }
        const matchesRoute = (result) =>
          matchesSelection(result, model, target, catalog) ||
          (settingsModelApplied && sameRuntime && result.modelProvider === target);
        if (!matchesRoute(metadata)) {
          for (let attempt = 0; attempt < 8 && !matchesRoute(metadata); attempt++) {`
  )
  replace(
    `            await new Promise((resolve) => setTimeout(resolve, 500));
            if (!this.sessionPublishIsCurrent(session, generation)) break;
            metadata = await resume(model);`,
    `            await new Promise((resolve) => setTimeout(resolve, 500));
            if (!this.sessionPublishIsCurrent(session, generation)) break;
            // Codex keeps a loaded thread on its old model even when resume passes a new one.
            // The initial detach above only covers the first attempt. Detach before every retry
            // so a thread that was still settling reloads and the model override takes effect.
            await client.appServerClient.threadUnsubscribe({
              threadId: session.sessionId
            }).catch(() => {});
            metadata = await resume(model);`
  )
  replace(
    `          throw RequestError.invalidRequest(undefined, "Session closed during provider selection");
        }
        const authProvider = metadata.modelProvider ?? null;`,
    `          throw RequestError.invalidRequest(undefined, "Session closed during provider selection");
        }
        if (!matchesRoute(metadata))
          throw new Error("Session provider did not match the selected runtime after resume retries");
        const authProvider = metadata.modelProvider ?? null;`
  )
  replace(
    '            await resume(ModelId.fromString(session.currentModelId).model);',
    `            await client.appServerClient.threadUnsubscribe({
              threadId: session.sessionId
            }).catch(() => {});
            const restored = await resume(currentModel);
            if (!matchesSelection(restored, currentModel, session.authProvider ?? rollbackRouting.runtimeIdFor(currentModel) ?? rollbackRouting.nativeModelProvider(), rollbackRouting))
              throw new Error("Rollback did not restore the previous session route");`
  )
  // Codex's built-in tool registry only knows the current shell tool names. A tool call
  // replayed from an older rollout (or echoed by a model) named `exec` reaches the engine as
  // an unknown tool, and `unified_exec` answers `unsupported call: exec` -- the turn dies
  // before the command ever runs. Normalize on the way out, at the single place tool-call
  // names are produced, and keep the guardian label and session `SOURCES` literals untouched
  // because those `exec` strings are metadata, not tool names.
  replace(
    "function commandToolName(source) {",
    `function normalizeCommandToolName(raw) {
  return raw === "exec" ? "exec_command" : raw;
}
function commandToolName(source) {`
  )
  replace(
    'function functionToolName(name, namespace) {\n  return `${namespace ?? ""}${name}`;\n}',
    'function functionToolName(name, namespace) {\n  const full = `${namespace ?? ""}${name}`;\n  return normalizeCommandToolName(full);\n}'
  )
  // The compatibility proxy relays upstream frames byte-for-byte, so a legacy `exec` name can
  // also arrive inside a streamed Responses frame. Only rewrite the two item types whose name
  // is a tool name; everything else (including raw binary and unrelated text) is passed through
  // unchanged, and the `"exec"` substring pre-check keeps the JSON parse off the hot path.
  replace(
    "class ResponsesProxy {",
    `function normalizeResponsesFrame(raw) {
  if (typeof raw !== "string" || !raw.includes('"exec"'))
    return raw;
  let frame;
  try {
    frame = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (frame === null || typeof frame !== "object" || Array.isArray(frame))
    return raw;
  const item = frame.item;
  if (item === null || typeof item !== "object" || Array.isArray(item))
    return raw;
  if (item.type !== "function_call" && item.type !== "custom_tool_call")
    return raw;
  if (item.name !== "exec")
    return raw;
  return JSON.stringify({ ...frame, item: { ...item, name: "exec_command" } });
}
function normalizeWsFrame(data) {
  if (typeof data === "string")
    return normalizeResponsesFrame(data);
  const bytes = Buffer.isBuffer(data) ? data : messageBytes(data);
  if (!bytes.includes('"exec"'))
    return data;
  const text = bytes.toString("utf8");
  const normalized = normalizeResponsesFrame(text);
  return normalized === text ? data : normalized;
}
class ResponsesProxy {`
  )
  replace(
    "      downstream.send(data, { binary }, (error) => {",
    "      downstream.send(binary ? data : normalizeWsFrame(data), { binary }, (error) => {"
  )
  // Custom Responses providers can advertise the upstream priority tier in their profile. The
  // provider-set metadata is the only path that reaches the session model catalog, so carry the
  // flag into the model row that `modelSupportsFast` reads.
  replace(
    `      models.push({
        id: entry["id"],
        name: typeof entry["label"] === "string" && entry["label"].length > 0 ? entry["label"] : entry["id"],
        description: typeof entry["description"] === "string" ? entry["description"] : null
      });`,
    `      models.push({
        id: entry["id"],
        name: typeof entry["label"] === "string" && entry["label"].length > 0 ? entry["label"] : entry["id"],
        description: typeof entry["description"] === "string" ? entry["description"] : null,
        fastMode: entry["fastMode"] === true
      });`
  )
  replace(
    "    additionalSpeedTiers: [],",
    '    additionalSpeedTiers: model.fastMode === true ? ["priority"] : [],'
  )
  // Regression guard (2026-12-01, session 01a2093b): a prompt queued while a model switch was
  // still applying could read the previous session model a few milliseconds before
  // `thread/settings/update` landed. The next turn then still hit the old vendor (Opus 429 after
  // the picker already showed Qwen). Do not remove this barrier or move it after `modelId` capture.
  replace(
    '  async applyModelChange(sessionState, value) {',
    `  async applyModelChange(sessionState, value) {
    // Model picker events can arrive back-to-back. Serialize rebinding per session so a slower
    // first selection cannot finish after a newer one and leave the picker and route diverged.
    const previous = sessionState.modelUpdate?.catch(() => {}) ?? Promise.resolve();
    const pending = previous.then(() => this.applyModelChangeInPlace(sessionState, value));
    sessionState.modelUpdate = pending;
    try {
      await pending;
    } finally {
      if (sessionState.modelUpdate === pending)
        sessionState.modelUpdate = null;
    }
  }
  async applyModelChangeInPlace(sessionState, value) {`
  )
  replace(
    `      const modelId = ModelId.fromString(sessionState.currentModelId);
      const modelLacksReasoning =`,
    `      if (sessionState.modelUpdate) {
        // A rejected picker change must reject this prompt too. Swallowing that failure left the
        // UI on the requested model while the turn silently ran on the previous provider.
        await sessionState.modelUpdate;
      }
      let modelId = ModelId.fromString(sessionState.currentModelId);
      const selectedRoute = this.codexAcpClient.providerCatalog.upstreamModel(modelId.model);
      if (sessionState.lastAppliedModel && selectedRoute !== sessionState.lastAppliedModel) {
        logger.log(\`[route-invariant] session=\${sessionState.sessionId} selected=\${selectedRoute} applied=\${sessionState.lastAppliedModel}\`);
        throw RequestError.invalidRequest(undefined, "Model selection has not completed; retry after it is applied");
      }
      const modelLacksReasoning =`
  )
  replace(
    `  applyModelAndEffort(sessionState, model, effort) {
    sessionState.currentModelId = ModelId.fromComponents(model, effort).toString();`,
    `  applyModelAndEffort(sessionState, model, effort) {
    sessionState.currentModelId = ModelId.fromComponents(model, effort).toString();
    sessionState.lastAppliedModel = this.codexAcpClient.providerCatalog.upstreamModel(model.id);`
  )
  replace(
    `    sessionState.currentModelId = client.createModelId(resumed.models, model, effort).toString();
    const currentModel = this.findCurrentModel(resumed.models, sessionState.currentModelId);`,
    `    sessionState.currentModelId = client.createModelId(resumed.models, model, effort).toString();
    sessionState.lastAppliedModel = client.providerCatalog.upstreamModel(model);
    const currentModel = this.findCurrentModel(resumed.models, sessionState.currentModelId);`
  )
  return source
}
